// Live mode: one GET /v1/{league}/games request per poll for the day's slate, through @statpad/sdk.
// The response carries every game on the date with its score and live state, so the request
// count doesn't grow with the number of games or with the number of people watching.
import { setTimeout as sleep } from 'node:timers/promises';
import { StatpadError } from '@statpad/sdk';
import { OVER } from './board.mjs';

const MINUTE = 60_000;
const PLAYING = new Set(['inprogress', 'halftime', 'delayed', 'suspended']);

// The RateLimit header, such as `"allowance";r=2168;t=2061457`: requests left this period and
// seconds until it renews.
export function parseAllowance(header) {
  const remaining = /;r=(\d+)/.exec(header ?? '')?.[1];
  const resets = /;t=(\d+)/.exec(header ?? '')?.[1];
  return remaining === undefined ? undefined : { remaining: Number(remaining), resetSeconds: resets === undefined ? undefined : Number(resets) };
}

// Today's date in the time zone the schedule is read in, as YYYY-MM-DD.
export function todayIn(timeZone, now = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}

// How long after a game's start time the scoreboard keeps following it. A game still listed in
// progress after that is suspended or stale, and polling it would only spend the allowance. A
// time_tbd game's scheduled_at is the start of its US Eastern day, so it gets a day more.
export const FOLLOW_HOURS = 10;

// Decides when to poll next. While a game is on it polls every pollMs. Before the first game it
// sleeps until the next start, waking at least every 15 minutes in case a start time moves. It
// stops when every game is over, when the date has no games, or FOLLOW_HOURS after the last start
// time, whatever the games' statuses say then.
export function nextPoll(games, { now, pollMs }) {
  if (games.length === 0) return { done: true, reason: 'there are no games on this date' };
  if (games.every((game) => OVER.has(game.status))) return { done: true, reason: 'every game is over' };
  const until = (game) => Date.parse(game.scheduled_at) + (game.status === 'time_tbd' ? 24 + FOLLOW_HOURS : FOLLOW_HOURS) * 60 * MINUTE;
  if (now > Math.max(...games.map(until))) {
    return { done: true, reason: `it is ${FOLLOW_HOURS} hours after the last start time` };
  }
  const due = (game) => game.status === 'scheduled' && Date.parse(game.scheduled_at) <= now;
  if (games.some((game) => PLAYING.has(game.status) || due(game))) return { done: false, waitMs: pollMs };
  const starts = games
    .filter((game) => game.status === 'scheduled' || game.status === 'created')
    .map((game) => Date.parse(game.scheduled_at) - now)
    .filter((ms) => ms > 0);
  const untilStart = starts.length > 0 ? Math.min(...starts) : 15 * MINUTE;
  return { done: false, waitMs: Math.max(pollMs, Math.min(untilStart, 15 * MINUTE)) };
}

// Polls the slate until nextPoll says it's done. onSlate gets the slate after every poll; a 304
// passes the slate it already had, because nothing changed. It returns the number of polls and how
// many of them counted against the monthly allowance. Build statpad with maxRetries: 0, so each
// poll is exactly one HTTP request and this loop does the retrying and backing off.
export async function followSlate({ statpad, league, date, timeZone, pollMs, onSlate, log, now = Date.now, wait = sleep }) {
  let etag;
  let slate;
  let polls = 0;
  let counted = 0;
  let failures = 0;
  while (true) {
    let response;
    try {
      polls++;
      const result = await statpad.games.listGames({
        path: { league },
        query: { date, tz: timeZone, limit: 500 },
        headers: etag ? { 'If-None-Match': etag } : undefined,
        signal: AbortSignal.timeout(30_000),
      });
      response = result.response;
      if (response.status !== 304) {
        slate = result.data;
        etag = response.headers.get('ETag') ?? undefined;
        counted++;
        if (slate.next_cursor) log('There are more than 500 games on this date, so the board shows the first 500.');
      }
      failures = 0;
    } catch (error) {
      if (error instanceof StatpadError) {
        if (error.code === 'quota_exhausted') {
          log(`The account has used this period's allowance, so the scoreboard stopped. It renews at ${error.resetsAt}.`);
          return { polls, counted, reason: 'quota_exhausted' };
        }
        if (error.status >= 400 && error.status < 500 && error.code !== 'rate_limited') throw error;
      }
      failures++;
      if (slate && nextPoll(slate.data, { now: now(), pollMs }).done) return { polls, counted, reason: 'the last good read says the slate is over' };
      if (!slate && failures >= 10) throw error;
      const backoff = Math.min(5 * MINUTE, pollMs * 2 ** failures);
      const delay = error.code === 'rate_limited' ? Math.max(backoff, (error.retryAfter ?? 1) * 1_000) : backoff;
      log(`This poll failed, so the scoreboard will try again in ${Math.round(delay / 1_000)} s. ${error.message}`);
      await wait(delay);
      continue;
    }
    const next = nextPoll(slate.data, { now: now(), pollMs });
    await onSlate(slate, { polls, counted, notModified: response.status === 304, allowance: parseAllowance(response.headers.get('RateLimit')), next });
    if (next.done) return { polls, counted, reason: next.reason };
    await wait(next.waitMs);
  }
}
