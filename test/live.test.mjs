// Runs live mode through @statpad/sdk against a local stand-in for api.statpad.dev that serves the
// recorded Bills at Vikings game, one seq per poll.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { Statpad } from '@statpad/sdk';
import { boardRows, rowText } from '../src/board.mjs';
import { followSlate, nextPoll, parseAllowance } from '../src/live.mjs';
import { readRecording, slateAt } from '../src/recording.mjs';

const { changes } = readRecording('nfl');
const KEY = 'test-key-not-a-real-one';

// Answers each GET /v1/nfl/games with the next slate in slates, with an ETag per body and a 304
// when If-None-Match matches it. It records every request it gets.
async function standIn(slates) {
  const requests = [];
  let i = 0;
  const server = createServer((req, res) => {
    requests.push({ url: req.url, authorization: req.headers.authorization, ifNoneMatch: req.headers['if-none-match'] });
    const next = slates[Math.min(i++, slates.length - 1)];
    if (next.problem) {
      res.writeHead(next.problem.status, { 'Content-Type': 'application/problem+json' });
      return res.end(JSON.stringify(next.problem));
    }
    const body = JSON.stringify(next);
    const etag = `W/"slate-${slates.indexOf(next)}"`;
    if (req.headers['if-none-match'] === etag) return res.writeHead(304, { ETag: etag }).end();
    res.writeHead(200, { 'Content-Type': 'application/json', ETag: etag, RateLimit: `"allowance";r=${2500 - requests.length};t=600` });
    res.end(body);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const statpad = new Statpad({ apiKey: KEY, baseUrl: `http://127.0.0.1:${server.address().port}`, maxRetries: 0 });
  return { statpad, requests, close: () => server.close() };
}

async function follow(statpad, options = {}) {
  const boards = [];
  const result = await followSlate({
    statpad,
    league: 'nfl',
    date: '2026-11-09',
    timeZone: 'America/New_York',
    pollMs: 60_000,
    log: () => {},
    wait: async () => {},
    now: () => Date.parse('2026-11-10T02:00:00Z'),
    onSlate: (slate, info) => boards.push({ board: boardRows('nfl', slate).map(rowText).join('\n'), ...info }),
    ...options,
  });
  return { result, boards };
}

test('each poll is one request, with the key in the Authorization header and never in the URL', async () => {
  const api = await standIn([slateAt(changes, 300), slateAt(changes, 645), slateAt(changes, 1104), slateAt(changes, Infinity)]);
  const { result, boards } = await follow(api.statpad);
  api.close();
  assert.equal(result.reason, 'every game is over');
  assert.equal(api.requests.length, 4);
  assert.equal(result.polls, 4);
  for (const request of api.requests) {
    assert.equal(request.authorization, `Bearer ${KEY}`);
    assert.ok(!request.url.includes(KEY));
    assert.match(request.url, /^\/v1\/nfl\/games\?/);
    assert.equal(new URL(request.url, 'http://x').searchParams.get('date'), '2026-11-09');
  }
  assert.deepEqual(boards.map((b) => b.board.slice(0, 21)), ['BUF    3  @  MIN    0', 'BUF   10  @  MIN    3', 'BUF   19  @  MIN    6', 'BUF   23  @  MIN    6']);
});

test("a 304 doesn't count against the allowance and keeps the board", async () => {
  const slate = slateAt(changes, 645);
  const api = await standIn([slate, slate, slateAt(changes, Infinity)]);
  const { result, boards } = await follow(api.statpad);
  api.close();
  assert.equal(result.polls, 3);
  assert.equal(result.counted, 2);
  assert.deepEqual(boards.map((b) => b.notModified), [false, true, false]);
  assert.equal(boards[1].board, boards[0].board);
  assert.equal(api.requests[1].ifNoneMatch !== undefined, true);
});

test('after a restart the first poll shows the board the running process showed', async () => {
  const running = await standIn([slateAt(changes, 645), slateAt(changes, 1104), slateAt(changes, Infinity)]);
  const { boards: long } = await follow(running.statpad);
  running.close();
  // The process restarts between the polls at 645 and 1104. It keeps no state, so its first poll
  // reads the whole slate again.
  const restarted = await standIn([slateAt(changes, 1104), slateAt(changes, Infinity)]);
  const { boards: fresh } = await follow(restarted.statpad);
  restarted.close();
  assert.equal(fresh[0].board, long[1].board);
  assert.equal(fresh.at(-1).board, long.at(-1).board);
});

test('a score that goes down after a review shows the lower score', async () => {
  // A constructed case: the recorded games have no overturned score. The game read at seq 1111
  // says 20-6, and the next read says 13-6, as if the touchdown had been taken off.
  const scored = slateAt(changes, 1111);
  const overturned = structuredClone(scored);
  overturned.data[0].away_score = 13;
  overturned.data[0].version += 1;
  const api = await standIn([scored, overturned, slateAt(changes, Infinity)]);
  const { boards } = await follow(api.statpad);
  api.close();
  assert.match(boards[0].board, /^BUF   20  @  MIN    6/);
  assert.match(boards[1].board, /^BUF   13  @  MIN    6/);
});

test('it stops on quota_exhausted instead of polling again', async () => {
  const problem = { status: 429, code: 'quota_exhausted', title: 'Monthly request allowance used', resets_at: '2026-12-01T00:00:00Z' };
  const api = await standIn([slateAt(changes, 645), { problem }]);
  const { result } = await follow(api.statpad);
  api.close();
  assert.equal(result.reason, 'quota_exhausted');
  assert.equal(api.requests.length, 2);
});

test('a failing API stops once the last good read is past the follow window', async () => {
  const live = slateAt(changes, 645);
  const api = await standIn([live, { problem: { status: 503, code: 'unavailable', title: 'Unavailable' } }]);
  let clock = Date.parse('2026-11-10T02:00:00Z');
  const { result } = await follow(api.statpad, { now: () => clock, wait: async () => { clock += 6 * 60 * MIN; } });
  api.close();
  assert.equal(result.reason, 'the last good read says the slate is over');
  assert.equal(api.requests.length, result.polls);
});

test('repeated rate limits stop once the follow window is over', async () => {
  const limited = { problem: { status: 429, code: 'rate_limited', title: 'Too many requests' } };
  const api = await standIn([slateAt(changes, 645), limited]);
  let clock = Date.parse('2026-11-10T02:00:00Z');
  const { result } = await follow(api.statpad, { now: () => clock, wait: async () => { clock += 60 * MIN; } });
  api.close();
  assert.equal(result.reason, 'the last good read says the slate is over');
  assert.ok(api.requests.length < 15);
});

test('it stops on a rejected key', async () => {
  const api = await standIn([{ problem: { status: 401, code: 'unauthorized', title: 'Unauthorized' } }]);
  await assert.rejects(follow(api.statpad), { code: 'unauthorized' });
  api.close();
});

const MIN = 60_000;
const at = (iso) => Date.parse(iso);
const schedule = [
  ['no games: done', [], at('2026-12-13T17:00:00Z'), { done: true, reason: 'there are no games on this date' }],
  ['every game over: done', [{ status: 'complete' }, { status: 'postponed' }], at('2026-12-13T23:00:00Z'), { done: true, reason: 'every game is over' }],
  ['a game on: poll interval', [{ status: 'inprogress', scheduled_at: '2026-12-13T18:00:00Z' }, { status: 'scheduled', scheduled_at: '2026-12-14T01:20:00Z' }], at('2026-12-13T19:00:00Z'), { done: false, waitMs: MIN }],
  ['past the start but not started yet: poll interval', [{ status: 'scheduled', scheduled_at: '2026-12-13T18:00:00Z' }], at('2026-12-13T18:02:00Z'), { done: false, waitMs: MIN }],
  ['before the first game: sleep until it, at most 15 minutes', [{ status: 'scheduled', scheduled_at: '2026-12-13T18:00:00Z' }], at('2026-12-13T12:00:00Z'), { done: false, waitMs: 15 * MIN }],
  ['five minutes before the first game: sleep five minutes', [{ status: 'scheduled', scheduled_at: '2026-12-13T18:00:00Z' }], at('2026-12-13T17:55:00Z'), { done: false, waitMs: 5 * MIN }],
  ['a late game that runs past midnight: keep going', [{ status: 'complete', scheduled_at: '2026-12-13T18:00:00Z' }, { status: 'inprogress', scheduled_at: '2026-12-14T03:30:00Z' }], at('2026-12-14T08:00:00Z'), { done: false, waitMs: MIN }],
  ['a game scheduled after midnight Pacific: wait for it', [{ status: 'scheduled', scheduled_at: '2026-12-14T09:30:00Z' }], at('2026-12-14T09:01:00Z'), { done: false, waitMs: 15 * MIN }],
  ['still in progress 10 hours after the last start: done', [{ status: 'inprogress', scheduled_at: '2026-12-13T18:00:00Z' }], at('2026-12-14T04:01:00Z'), { done: true, reason: 'it is 10 hours after the last start time' }],
  ['a stuck game a week later: done', [{ status: 'halftime', scheduled_at: '2026-12-13T18:00:00Z' }], at('2026-12-20T18:00:00Z'), { done: true, reason: 'it is 10 hours after the last start time' }],
  ['a time_tbd game gets the whole day', [{ status: 'time_tbd', scheduled_at: '2026-12-13T05:00:00Z' }], at('2026-12-14T03:00:00Z'), { done: false, waitMs: 15 * MIN }],
];
for (const [name, games, now, expected] of schedule) {
  test(`nextPoll: ${name}`, () => {
    assert.deepEqual(nextPoll(games, { now, pollMs: MIN }), expected);
  });
}

test('parseAllowance reads what is left and when it renews', () => {
  assert.deepEqual(parseAllowance('"allowance";r=2168;t=2061457'), { remaining: 2168, resetSeconds: 2061457 });
  assert.equal(parseAllowance(null), undefined);
});
