// The changed-play test. It replays the recorded games' real change logs and checks that the
// board shows the right score at every point: after a restart, when the same play arrives again
// with a changed call, and when the score changes before the play that caused it arrives.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { boardRows, rowText } from '../src/board.mjs';
import { Replica, readRecording, slateAt } from '../src/recording.mjs';

const nfl = readRecording('nfl').changes;
const nba = readRecording('nba').changes;
const board = (league, slate) => boardRows(league, slate).map(rowText).join('\n');
const scoreAt = (changes, seq) => {
  const [game] = slateAt(changes, seq).data;
  return `${game.away_score}-${game.home_score}`;
};

for (const [league, changes, every] of [['nfl', nfl, 1], ['nba', nba, 5]]) {
  test(`${league}: a restart at any seq shows the same board as a process that never stopped`, () => {
    const running = new Replica();
    for (const [i, change] of changes.entries()) {
      running.apply(change);
      if (i % every !== 0 && i !== changes.length - 1) continue;
      assert.equal(board(league, slateAt(changes, change.seq)), board(league, running.slate()), `seq ${change.seq}`);
    }
  });

  test(`${league}: a late or repeated change can't move the board backwards`, () => {
    const replica = new Replica();
    for (const change of changes) replica.apply(change);
    const final = board(league, replica.slate());
    for (const change of changes.toReversed()) replica.apply(change);
    assert.equal(board(league, replica.slate()), final);
  });
}

test('nfl: the final board is the recorded final', () => {
  assert.equal(board('nfl', slateAt(nfl, Infinity)), 'BUF   23  @  MIN    6   Final');
});

test('nba: the final board is the recorded final', () => {
  assert.equal(board('nba', slateAt(nba, Infinity)), 'UTAH 120  @  LAL  119   Final');
});

// Buffalo's points from the scoring plays seen up to seq, added up two ways: once for every time a
// play arrives, and once per play id, keeping the newest version.
const BUF = '01a1d60f-67be-7bdf-ac2f-bcdeeac1da68';
function playPoints(seq) {
  let everyArrival = 0;
  const byId = new Map();
  for (const change of nfl) {
    if (change.seq > seq) break;
    const play = change.payload;
    if (change.entity_type !== 'play' || play.team_id !== BUF || !play.is_scoring) continue;
    everyArrival += play.points;
    byId.set(change.entity_id, play.points);
  }
  return { everyArrival, byId: [...byId.values()].reduce((sum, points) => sum + points, 0) };
}

test('nfl: the touchdown that arrives three times counts once', () => {
  // Allen's 25-yard touchdown to Latu arrives at seq 638 worth 6, again at 640 with the pass
  // corrected from deep middle to deep right, and at 645 worth 7 with Bass's extra point.
  const versions = nfl.filter((c) => c.entity_type === 'play' && /K\.Latu for 25 yards, TOUCHDOWN/.test(c.payload.description));
  assert.deepEqual(versions.map((c) => [c.seq, c.version, c.payload.points]), [[638, 1, 6], [640, 2, 6], [645, 3, 7]]);
  assert.equal(scoreAt(nfl, 645), '10-3');
  assert.deepEqual(playPoints(645), { everyArrival: 22, byId: 10 });
  assert.equal(scoreAt(nfl, Infinity), '23-6');
  assert.deepEqual(playPoints(Infinity), { everyArrival: 41, byId: 23 });
});

test("nfl: the score changes before the play that caused it arrives", () => {
  // The game's score goes to 19-6 at seq 1104, and Cook's touchdown run is seq 1106. A board built
  // from plays would show 13 for those two seqs; the board reads the game's score.
  assert.equal(scoreAt(nfl, 1104), '19-6');
  assert.equal(playPoints(1105).byId, 13);
  assert.equal(scoreAt(nfl, 1106), '19-6');
  assert.equal(scoreAt(nfl, 1111), '20-6');
});
