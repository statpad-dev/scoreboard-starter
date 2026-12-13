// Turns one slate, the body of GET /v1/{league}/games, into the rows of a scoreboard and the
// text the terminal and Discord show. The board is built from that one read every time, and
// nothing is carried over from an earlier poll, so a restarted process shows the same board.
import { readFileSync } from 'node:fs';
import { periodLabel } from '@statpad/sdk';

const LEAGUES = new Map(JSON.parse(readFileSync(new URL('../data/leagues.json', import.meta.url), 'utf8')).map((league) => [league.alias, league]));

// The statuses after which a game gets no more scoreboard changes worth a request.
export const OVER = new Set(['complete', 'closed', 'cancelled', 'postponed']);

export function leagueInfo(alias) {
  const league = LEAGUES.get(alias);
  if (!league) throw new Error(`Unknown league "${alias}". Pick one of: ${[...LEAGUES.keys()].join(', ')}`);
  return league;
}

function clock(seconds) {
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

function startTime(game, timeZone) {
  if (game.status === 'time_tbd') return 'Time TBD';
  return new Intl.DateTimeFormat('en-US', { timeZone, hour: 'numeric', minute: '2-digit', timeZoneName: 'short' }).format(new Date(game.scheduled_at)).replace(/\u202f/g, ' ');
}

function liveStatus(league, game, live) {
  if (!live) return 'In progress';
  const period = periodLabel(league, game, live);
  if (league.sport === 'soccer') {
    const minute = live.soccer?.minute;
    if (minute == null) return period;
    return `${minute}${live.soccer.added_minute ? `+${live.soccer.added_minute}` : ''}'`;
  }
  if (live.clock_seconds == null) return period;
  return `${period} ${clock(live.clock_seconds)}`;
}

export function statusText(league, game, live, timeZone) {
  switch (game.status) {
    case 'scheduled':
    case 'created':
    case 'time_tbd':
      return startTime(game, timeZone);
    case 'inprogress':
      return liveStatus(league, game, live);
    case 'halftime':
      return 'Halftime';
    case 'delayed':
      return 'Delayed';
    case 'suspended':
      return 'Suspended';
    case 'complete':
    case 'closed':
      return live?.period > league.regulation_periods ? `Final/${periodLabel(league, game, live)}` : 'Final';
    case 'postponed':
      return 'Postponed';
    case 'cancelled':
      return 'Cancelled';
    default:
      return game.status;
  }
}

// One row per game, in the order the API lists them (by start time). The score is the game's
// own away_score and home_score, never a sum of plays, so a changed call can't leave it wrong.
export function boardRows(alias, slate, { timeZone = 'America/New_York' } = {}) {
  const league = leagueInfo(alias);
  const teams = new Map(slate.teams.map((team) => [team.id, team]));
  const lives = new Map(slate.live_states.map((live) => [live.game_id, live]));
  return slate.data.map((game) => ({
    id: game.id,
    status: game.status,
    away: game.away_team_alias ?? teams.get(game.away_team_id)?.alias ?? '?',
    home: game.home_team_alias ?? teams.get(game.home_team_id)?.alias ?? '?',
    away_score: game.away_score,
    home_score: game.home_score,
    detail: statusText(league, game, lives.get(game.id), timeZone),
  }));
}

export function rowText(row) {
  const score = (value) => (value == null ? '' : String(value)).padStart(3);
  return `${row.away.padEnd(5)}${score(row.away_score)}  @  ${row.home.padEnd(5)}${score(row.home_score)}   ${row.detail}`;
}

export function boardText(title, rows) {
  if (rows.length === 0) return `${title}\nNo games.`;
  return [title, ...rows.map(rowText)].join('\n');
}

// Discord caps a message at 2,000 characters, so a long slate ends with a count of the rest.
export function discordText(title, rows, limit = 2_000) {
  const lines = rows.map(rowText);
  const message = (shown) => {
    const rest = lines.length - shown;
    const body = [...lines.slice(0, shown), ...(rest > 0 ? [`and ${rest} more`] : [])];
    return `**${title}**\n\`\`\`\n${body.length ? body.join('\n') : 'No games.'}\n\`\`\``;
  };
  let shown = lines.length;
  while (shown > 0 && message(shown).length > limit) shown--;
  return message(shown);
}
