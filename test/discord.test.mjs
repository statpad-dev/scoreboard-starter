// Runs the Discord updater against a local stand-in for a channel webhook.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDiscord } from '../src/discord.mjs';

const TOKEN = 'webhook-token-not-a-real-one';

async function webhook({ deleted = false, slowDown = 0, retryAfter = 0.01 } = {}) {
  const requests = [];
  let next = 1000;
  let limited = slowDown;
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    requests.push({ method: req.method, url: req.url, content: body && JSON.parse(body).content });
    if (limited-- > 0) return res.writeHead(429, { 'Content-Type': 'application/json' }).end(JSON.stringify({ retry_after: retryAfter }));
    if (req.method === 'PATCH' && deleted) return res.writeHead(404).end('{"message":"Unknown Message"}');
    const id = req.method === 'POST' ? String(next++) : req.url.split('/messages/')[1];
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ id }));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { url: `http://127.0.0.1:${server.address().port}/api/webhooks/123/${TOKEN}`, requests, close: () => server.close() };
}

const stateFile = () => join(mkdtempSync(join(tmpdir(), 'scoreboard-')), '.discord-message.json');

test('posts one message, then edits it, also after a restart', async () => {
  const hook = await webhook();
  const file = stateFile();
  const first = createDiscord(hook.url, { stateFile: file, log: () => {} });
  await first.update('BUF 10 @ MIN 3');
  await first.update('BUF 10 @ MIN 3');
  await first.update('BUF 13 @ MIN 6');
  const restarted = createDiscord(hook.url, { stateFile: file, log: () => {} });
  await restarted.update('BUF 23 @ MIN 6');
  hook.close();
  assert.deepEqual(hook.requests.map((r) => `${r.method} ${r.url.replace(TOKEN, 'TOKEN')}`), [
    'POST /api/webhooks/123/TOKEN?wait=true',
    'PATCH /api/webhooks/123/TOKEN/messages/1000',
    'PATCH /api/webhooks/123/TOKEN/messages/1000',
  ]);
  const saved = readFileSync(file, 'utf8');
  assert.deepEqual(JSON.parse(saved), { webhook_id: '123', message_id: '1000' });
  assert.ok(!saved.includes(TOKEN));
});

test('posts a new message when the saved one was deleted', async () => {
  const hook = await webhook({ deleted: true });
  const file = stateFile();
  const discord = createDiscord(hook.url, { stateFile: file, log: () => {} });
  await discord.update('one');
  await discord.update('two');
  hook.close();
  assert.deepEqual(hook.requests.map((r) => r.method), ['POST', 'PATCH', 'POST']);
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).message_id, '1001');
});

test('gives up on an update after three 429s and sends the next one', async () => {
  const hook = await webhook({ slowDown: 3 });
  const discord = createDiscord(hook.url, { stateFile: stateFile(), log: () => {} });
  await assert.rejects(discord.update('one'), /rate limiting/);
  await discord.update('two');
  hook.close();
  assert.deepEqual(hook.requests.map((r) => r.content), ['one', 'one', 'one', 'two']);
});

test("a malformed webhook URL doesn't end up in the error", () => {
  assert.throws(() => createDiscord(`https://discord.com:99999/api/webhooks/1/${TOKEN}`), (error) => !error.message.includes(TOKEN));
});

test('one update spends at most a minute on rate limits', async () => {
  const hook = await webhook({ slowDown: 5, retryAfter: 45 });
  let clock = 0;
  const waits = [];
  const discord = createDiscord(hook.url, { stateFile: stateFile(), log: () => {}, now: () => clock, wait: async (ms) => { waits.push(ms); clock += ms; } });
  await assert.rejects(discord.update('one'), /rate limiting/);
  hook.close();
  // It waits the first 45 s, then gives up, because a second 45 s would pass the minute.
  assert.deepEqual(waits, [45_000]);
  assert.equal(hook.requests.length, 2);
});

test('waits when Discord answers 429, then sends', async () => {
  const hook = await webhook({ slowDown: 1 });
  const discord = createDiscord(hook.url, { stateFile: stateFile(), log: () => {} });
  await discord.update('one');
  hook.close();
  assert.deepEqual(hook.requests.map((r) => r.method), ['POST', 'POST']);
});
