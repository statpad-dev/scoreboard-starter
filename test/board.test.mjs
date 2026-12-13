// Checks how one game turns into a scoreboard row in each status.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { boardRows, discordText, leagueInfo, rowText, statusText } from '../src/board.mjs';

const nfl = leagueInfo('nfl');
const game = { game_type: 'regular', scheduled_at: '2026-12-14T01:20:00Z' };
const live = { period: 4, period_half: null, clock_seconds: 422, soccer: null };

const cases = [
  ['scheduled shows the start time in the board time zone', nfl, { ...game, status: 'scheduled' }, undefined, '8:20 PM EST'],
  ['time_tbd has no start time', nfl, { ...game, status: 'time_tbd' }, undefined, 'Time TBD'],
  ['in progress shows the period and clock', nfl, { ...game, status: 'inprogress' }, live, '4th quarter 7:02'],
  ['in progress before the first live state', nfl, { ...game, status: 'inprogress' }, undefined, 'In progress'],
  ['halftime', nfl, { ...game, status: 'halftime' }, live, 'Halftime'],
  ['final in regulation', nfl, { ...game, status: 'complete' }, live, 'Final'],
  ['final in overtime', nfl, { ...game, status: 'closed' }, { ...live, period: 5 }, 'Final/OT'],
  ['postponed', nfl, { ...game, status: 'postponed' }, undefined, 'Postponed'],
  ['soccer shows the match minute', leagueInfo('epl'), { ...game, status: 'inprogress' }, { period: 2, period_half: null, clock_seconds: null, soccer: { minute: 90, added_minute: 3 } }, "90+3'"],
];

for (const [name, league, g, l, expected] of cases) {
  test(name, () => {
    assert.equal(statusText(league, g, l, 'America/New_York'), expected);
  });
}

test('a row reads the score from the game and the clock from its live state', () => {
  const slate = {
    data: [{ ...game, id: 'g1', status: 'inprogress', away_team_alias: 'BUF', home_team_alias: 'GB', away_score: 13, home_score: 6 }],
    teams: [],
    live_states: [{ ...live, game_id: 'g1', away_score: 13, home_score: 6 }],
  };
  const [row] = boardRows('nfl', slate);
  assert.equal(rowText(row), 'BUF   13  @  GB     6   4th quarter 7:02');
});

test('an unknown league names the ones it knows', () => {
  assert.throws(() => leagueInfo('xfl'), /Unknown league "xfl"/);
});

test('a long slate fits in one Discord message', () => {
  const row = { away: 'UCONN', home: 'WAG', away_score: 101, home_score: 99, detail: '2nd half 0:31' };
  const text = discordText('NCAAB scoreboard', Array.from({ length: 200 }, () => row));
  assert.ok(text.length <= 2_000);
  assert.match(text, /and \d+ more\n```$/);
});
