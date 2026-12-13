// Runs `npm start` the way a fresh clone does: no key, no .env, no network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const script = fileURLToPath(new URL('../scoreboard.mjs', import.meta.url));
const env = { ...process.env };
delete env.STATPAD_API_KEY;
delete env.DISCORD_WEBHOOK_URL;
delete env.LEAGUE;

async function run(...args) {
  // A temporary directory as the working directory, so a developer's own .env isn't read.
  const cwd = mkdtempSync(join(tmpdir(), 'scoreboard-'));
  const { stdout } = await promisify(execFile)(process.execPath, [script, '--seconds', '0', ...args], { cwd, env });
  return stdout;
}

test('the NFL replay ends on the final score', async () => {
  const out = await run();
  assert.match(out, /NFL replay · Bills at Vikings, November 9, 2026 · seq 1273\nBUF   23  @  MIN    6   Final/);
  assert.match(out, /finished at seq 1273/);
});

test('the NBA replay ends on the final score', async () => {
  const out = await run('--league', 'nba');
  assert.match(out, /UTAH 120  @  LAL  119   Final/);
});

test('--until stops the replay at that seq', async () => {
  const out = await run('--until', '645');
  assert.match(out, /BUF   10  @  MIN    3/);
  assert.match(out, /finished at seq 64\d/);
  assert.doesNotMatch(out, /Final/);
});
