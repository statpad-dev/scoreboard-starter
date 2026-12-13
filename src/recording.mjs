// Replays a recorded game's change log into the same shape GET /v1/{league}/games returns, so the
// board code can't tell a recording from a live read. The recordings are real change logs from
// Statpad's stream: every change carries a seq, and a play or game that changes arrives again
// with the same id and a higher version.
import { readFileSync } from 'node:fs';

export const RECORDINGS = {
  nfl: { dir: 'nfl-bills-at-vikings', title: 'Bills at Vikings, November 9, 2026' },
  nba: { dir: 'nba-jazz-at-lakers', title: 'Jazz at Lakers, December 10, 2026' },
};

export function readRecording(league) {
  const recording = RECORDINGS[league];
  if (!recording) throw new Error(`There is no recording for ${league}. Recorded leagues: ${Object.keys(RECORDINGS).join(', ')}. Set STATPAD_API_KEY to follow any league live.`);
  const file = new URL(`../data/${recording.dir}/changes.ndjson`, import.meta.url);
  const changes = readFileSync(file, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
  return { ...recording, changes };
}

// Keeps the newest version of each game and live state. A change whose version isn't newer than
// the one held is ignored, so a late or repeated change can't move the board backwards.
export class Replica {
  seq = 0;
  #games = new Map();
  #lives = new Map();

  apply(change) {
    this.seq = Math.max(this.seq, change.seq);
    const held = change.entity_type === 'game' ? this.#games : change.entity_type === 'live_state' ? this.#lives : undefined;
    if (!held) return false;
    const current = held.get(change.entity_id);
    if (current && current.version >= change.version) return false;
    held.set(change.entity_id, { ...change.payload, version: change.version });
    return true;
  }

  slate() {
    return { data: [...this.#games.values()], teams: [], live_states: [...this.#lives.values()], next_cursor: null };
  }
}

// The slate after every change up to and including seq, read in one pass, the way a restarted
// process sees the game.
export function slateAt(changes, seq) {
  const replica = new Replica();
  for (const change of changes) if (change.seq <= seq) replica.apply(change);
  return replica.slate();
}
