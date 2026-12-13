// Keeps one Discord message up to date through a channel webhook. The first update posts the
// message and saves its id in .discord-message.json, and every later update, including after a
// restart, edits that same message. The webhook URL is a secret, so it's never logged or saved.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';

export function createDiscord(webhookUrl, { stateFile = '.discord-message.json', fetch = globalThis.fetch, log = console.log } = {}) {
  let url;
  try {
    url = new URL(webhookUrl);
  } catch {
    throw new Error("DISCORD_WEBHOOK_URL isn't a valid URL. Copy it again from the channel's Integrations settings.");
  }
  // Webhook URLs are /api/webhooks/<id>/<token>. The saved message belongs to the webhook id.
  const webhookId = url.pathname.split('/').at(-2);
  const saved = () => {
    if (!existsSync(stateFile)) return undefined;
    const state = JSON.parse(readFileSync(stateFile, 'utf8'));
    return state.webhook_id === webhookId ? state.message_id : undefined;
  };
  let last = '';

  async function send(content, messageId, attempt = 1) {
    const target = new URL(url);
    if (messageId) target.pathname += `/messages/${messageId}`;
    else target.searchParams.set('wait', 'true');
    const res = await fetch(target, {
      method: messageId ? 'PATCH' : 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content, allowed_mentions: { parse: [] } }),
      signal: AbortSignal.timeout(15_000),
    });
    // Discord is optional, so a rate limit gets three tries and at most a minute's wait before the
    // update is dropped and the scoreboard moves on. The next board change sends again.
    if (res.status === 429) {
      const { retry_after } = await res.json().catch(() => ({}));
      const seconds = Number(retry_after) || 1;
      if (attempt >= 3 || seconds > 60) throw new Error(`Discord is rate limiting this webhook for ${seconds} s, so this update was skipped.`);
      log(`Discord asked the scoreboard to wait ${seconds} s.`);
      await sleep(seconds * 1_000);
      return send(content, messageId, attempt + 1);
    }
    // The saved message was deleted, so post a new one.
    if (res.status === 404 && messageId) return send(content, undefined);
    if (!res.ok) throw new Error(`Discord answered ${res.status}: ${(await res.text()).slice(0, 200)}`);
    const message = await res.json();
    if (message.id !== messageId) {
      writeFileSync(stateFile, `${JSON.stringify({ webhook_id: webhookId, message_id: message.id })}\n`);
      log(`Posted Discord message ${message.id}.`);
    }
    return message.id;
  }

  return {
    // Sends content unless it's what the message already shows.
    async update(content) {
      if (content === last) return;
      await send(content, saved());
      last = content;
    },
  };
}
