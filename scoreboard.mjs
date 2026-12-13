// A live scoreboard for one league's games on one day. With no STATPAD_API_KEY it replays a
// recorded game from data/, with no account and no network. With a key it reads the day's games
// from Statpad, one request per poll. Either way it can keep one Discord message up to date and
// serve a local page.
import { existsSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import { Statpad, StatpadError } from '@statpad/sdk';
import { boardRows, boardText, discordText, leagueInfo } from './src/board.mjs';
import { createDiscord } from './src/discord.mjs';
import { followSlate, todayIn } from './src/live.mjs';
import { servePage } from './src/page.mjs';
import { Replica, readRecording } from './src/recording.mjs';

if (existsSync('.env')) process.loadEnvFile();

const { values: args } = parseArgs({
  options: {
    league: { type: 'string' },
    seconds: { type: 'string', default: '20' },
    until: { type: 'string' },
    date: { type: 'string' },
    serve: { type: 'boolean', default: false },
  },
});
const env = process.env;
const league = (args.league ?? env.LEAGUE ?? 'nfl').trim().toLowerCase();
const name = league.toUpperCase();
const timeZone = env.SCOREBOARD_TZ || 'America/New_York';
const key = env.STATPAD_API_KEY?.trim();
const tty = process.stdout.isTTY;
const log = (line) => console.log(line);
let discord;
let message = '';

// Sends the board to Discord, if it's set up. A failed update is logged, not fatal.
async function toDiscord(content) {
  message = content;
  await discord?.update(content).catch((error) => log(`The Discord update failed: ${error.message}`));
}

let board = { title: '', rows: [], updated_at: null };
let printed = '';

// A terminal redraws the board in place. A log, such as CI's, gets the board each time a score or
// status changes, but not every tick of the clock.
function show(title, rows, footer) {
  board = { title, rows, updated_at: new Date().toISOString() };
  const text = boardText(title, rows);
  if (tty) {
    process.stdout.write(`\x1b[2J\x1b[H${text}\n${footer ? `\n${footer}\n` : ''}`);
    return;
  }
  const scores = rows.map((row) => `${row.away_score}-${row.home_score}-${row.status}`).join();
  if (scores !== printed) log(`${text}\n`);
  printed = scores;
  if (footer) log(footer);
}

async function replay() {
  const recording = readRecording(league);
  const until = args.until ? Number(args.until) : Infinity;
  const seconds = Number(args.seconds);
  const replica = new Replica();
  const frames = [];
  let last = '';
  for (const change of recording.changes) {
    if (change.seq > until) break;
    if (!replica.apply(change)) continue;
    const rows = boardRows(league, replica.slate(), { timeZone });
    const text = boardText('', rows);
    if (text !== last) frames.push({ seq: change.seq, rows });
    last = text;
  }
  let sentAt = 0;
  for (const [i, frame] of frames.entries()) {
    const final = i === frames.length - 1;
    const title = `${name} replay · ${recording.title} · seq ${frame.seq}`;
    show(title, frame.rows);
    // Discord takes about one edit a second from a webhook, so the replay sends at most one every 2 s.
    if (discord && (final || Date.now() - sentAt >= 2_000)) {
      await toDiscord(discordText(title, frame.rows));
      sentAt = Date.now();
    }
    if (!final && seconds > 0) await sleep((seconds * 1_000) / frames.length);
  }
  log(`The replay of ${recording.title} finished at seq ${frames.at(-1)?.seq ?? 0}. Set STATPAD_API_KEY to follow today's games live.`);
}

async function live() {
  if (key.startsWith('statpad_pk_')) throw new Error('STATPAD_API_KEY is a publishable embed key. Live mode needs a secret API key from the Keys page at app.statpad.dev.');
  const pollSeconds = Number(env.POLL_SECONDS || 60);
  if (!(pollSeconds >= 15)) throw new Error('POLL_SECONDS must be 15 or more.');
  const date = args.date ?? env.SCOREBOARD_DATE ?? todayIn(timeZone);
  const day = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', weekday: 'long', month: 'long', day: 'numeric' }).format(new Date(`${date}T12:00:00Z`));
  const title = `${name} scoreboard · ${day}`;
  const statpad = new Statpad({ apiKey: key, maxRetries: 0 });
  const result = await followSlate({
    statpad,
    league,
    date,
    timeZone,
    pollMs: pollSeconds * 1_000,
    log,
    async onSlate(slate, { polls, counted, notModified, allowance, next }) {
      const rows = boardRows(league, slate, { timeZone });
      const left = allowance ? `, ${allowance.remaining.toLocaleString('en-US')} left this period` : '';
      const then = next.done ? `Stopping: ${next.reason}.` : `Next poll in ${Math.round(next.waitMs / 1_000)} s.`;
      show(title, rows, `Poll ${polls} ${notModified ? 'was a 304, not counted' : 'counted'}. ${counted} counted this run${left}. ${then}`);
      await toDiscord(discordText(title, rows));
    },
  });
  log(`Stopped after ${result.polls} polls, ${result.counted} of them counted against the monthly allowance.`);
}

try {
  leagueInfo(league);
  if (env.DISCORD_WEBHOOK_URL?.trim()) discord = createDiscord(env.DISCORD_WEBHOOK_URL.trim(), { log });
  if (args.serve) {
    const port = Number(env.PORT || 8787);
    await servePage({ port, board: () => board });
    log(`Serving the board at http://127.0.0.1:${port}`);
  }
  await (key ? live() : replay());
  // If the last update was skipped, one more try, so the message doesn't stop short of the final board.
  if (message) await toDiscord(message);
  if (args.serve) log('Still serving the last board. Press Ctrl+C to stop.');
} catch (error) {
  if (error instanceof StatpadError && error.code === 'unauthorized') {
    console.error('Statpad rejected the API key. Check STATPAD_API_KEY against the Keys page at app.statpad.dev.');
  } else if (error instanceof StatpadError) {
    console.error(`Statpad answered ${error.status} ${error.code ?? ''}: ${error.detail ?? error.title}`);
  } else {
    console.error(error.message);
  }
  process.exit(1);
}
