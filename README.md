# Scoreboard starter

A live scoreboard for one league's games on one day, in Node. It runs first on a recorded game, with no account, no key and no network. One environment variable switches it to live data from [Statpad](https://statpad.dev/?ref=starter), read with one request per poll for the whole day's slate. It can keep one Discord message up to date and serve a local page, and the API key stays on the machine that runs it.

It grew out of the [Discord fantasy scoreboard](https://statpad.dev/blog/discord-fantasy-scoreboard/?ref=starter) post. That project scores a fantasy matchup from box scores; this one shows every game's score, which is what one request for the slate can carry.

```
NFL scoreboard · Sunday, December 13
ATL    6  @  CLE   24   4th quarter 13:32
TEN   10  @  DET   31   3rd quarter 4:17
CHI   26  @  MIA   20   3rd quarter 6:50
IND   24  @  PHI    0   4th quarter 15:00
LAC       @  LV         4:05 PM EST
BUF       @  GB         8:20 PM EST
```

That's live mode during the early NFL games on December 13, 2026, trimmed to six rows.

## Run it with no key

You need Node 20.12 or later.

```sh
git clone https://github.com/statpad-dev/scoreboard-starter
cd scoreboard-starter
npm ci
npm start          # replays Bills at Vikings, November 9, 2026, in 20 seconds
npm run nba        # replays Jazz at Lakers, December 10, 2026
npm test           # runs the tests, including the changed-play test below
```

The recordings in `data/` are real change logs from Statpad's stream, the same format as the files on [statpad.dev/docs/replay](https://statpad.dev/docs/replay?ref=starter). The replay turns them into exactly the response live mode reads, so the board code can't tell the two apart.

- `--seconds 5` plays the replay faster, and `--seconds 0` prints it at once.
- `--until 645` stops the replay at that seq.
- `--serve` also serves the board at http://127.0.0.1:8787 (`PORT` changes the port) and keeps serving the last board until you press Ctrl+C. `npm run serve` is the same.

## Run it live

Live mode needs a Statpad API key. Every account starts on the Free plan, with no card, at [app.statpad.dev](https://app.statpad.dev/sign-up?ref=starter). Copy `.env.example` to `.env`, which git ignores, and paste the key into it:

```sh
cp .env.example .env
npm start
```

With `STATPAD_API_KEY` set, the scoreboard reads today's games for `LEAGUE` (default `nfl`) with one call:

```js
const { data, response } = await statpad.games.listGames({
  path: { league },
  query: { date, tz: timeZone, limit: 500 },
  headers: etag ? { 'If-None-Match': etag } : undefined,
});
```

That response has every game on the date with its score, and the period and clock of every game in progress, so one request covers the whole slate however many games there are. It sends back the last `ETag`, and when nothing changed the API answers 304, which doesn't count against the monthly allowance. [src/live.mjs](src/live.mjs) has the loop:

- While a game is on, it polls every `POLL_SECONDS` (default 60, at least 15).
- Before the first game it sleeps until the next start time, waking at least every 15 minutes in case a start time moves.
- It stops when every game is over (final, postponed or cancelled), when the date has no games, on `quota_exhausted`, or 10 hours after the last game's start time, so a game stuck in progress can't keep it polling. A `time_tbd` game, which has no start time, gets until 10 hours after the end of its day.

Each poll prints what it cost: `Poll 3 counted. 3 counted this run, 2,164 left this period.`

| Variable | What it does |
| --- | --- |
| `STATPAD_API_KEY` | Switches to live mode. Leave it empty for the replay. |
| `LEAGUE` | Any league alias in [the coverage list](https://statpad.dev/docs/coverage?ref=starter), such as `nfl`, `nba`, `ncaab` or `epl`. `--league` overrides it. |
| `POLL_SECONDS` | Seconds between polls while a game is on. Default 60. |
| `SCOREBOARD_DATE` | The day to show, as `YYYY-MM-DD`. Default today. `--date` overrides it. |
| `SCOREBOARD_TZ` | The time zone of that day and of start times. Default `America/New_York`. |
| `DISCORD_WEBHOOK_URL` | Keeps one Discord message up to date. Optional. |
| `PORT` | The port for `--serve`. Default 8787. |

## How many requests a game night uses

The client is built with `maxRetries: 0`, so one poll is one HTTP request, and the loop itself waits and backs off when a request fails. Only a 200 counts against the monthly allowance. A 304, a 429 or a 5xx doesn't. Before the first game the scoreboard mostly sleeps: its first read counts, and so does a read after the schedule changed, but the rest are 304s. While games are on, the slate changes nearly every poll, so count one request per poll for every hour that at least one game is in progress:

| Slate | Hours with a game on | Every 60 s | Every 30 s | Every 15 s |
| --- | --- | --- | --- | --- |
| One NFL or NBA game | about 3 | 180 | 360 | 720 |
| NBA weeknight, first tip 7:00 PM to the last final near 1:00 AM ET | about 6 | 360 | 720 | 1,440 |
| NFL Sunday, 1:00 PM to about 11:30 PM ET, less the gap before the night game | about 9.5 | 570 | 1,140 | 2,280 |

The number doesn't change with the number of games on the date, the number of people looking at the page, or whether Discord is on. Plan limits are on [statpad.dev/pricing](https://statpad.dev/pricing/?ref=starter):

- **Free**, 2,500 requests a month: about four NFL Sundays at the default 60 seconds, or six NBA weeknights. That's enough to build and run it for a league's big nights, not to follow a league every night.
- **Developer**, $19 a month for 25,000: every NBA night of a month at 30 seconds (about 21,600), or NFL Thursday, Sunday and Monday every week at 15 seconds (about 16,000).

Both plans allow 1 request a second, far more than the scoreboard sends. These are estimates from the schedule, not measurements of a full night. A short run on December 13, 2026, during the early NFL games counted one request per poll, and a 304 left the allowance where it was.

## Where the key lives

- The key belongs on the machine that runs `scoreboard.mjs`: in `.env`, which `.gitignore` keeps out of git, or in your host's secret settings. Never put it in a web page, a mobile app, or a repository.
- `@statpad/sdk` sends it in the `Authorization` header. Never put a key in a URL, where browser history, proxies and server logs keep it. [test/live.test.mjs](test/live.test.mjs) checks that every request carries the key in the header and that no URL contains it.
- `--serve` shows how a page gets live scores without the key. The browser reads `/board.json` from this server, which holds only the rows on the board, and only this server talks to Statpad. Ten people on the page cost the same requests as one.
- The embed widgets use a different, publishable key. The scoreboard refuses one, because live mode needs a secret API key.
- The Discord webhook URL is a secret too, since anyone with it can post to the channel. It stays in `.env`, and the scoreboard never logs or saves it.

## Discord

Set `DISCORD_WEBHOOK_URL` to a webhook from your channel's settings, under Integrations, then Webhooks. The first update posts a message and saves its id in `.discord-message.json`. Every later update edits that message, so a restart keeps updating the same one instead of posting again. Delete the file to start a new message. The replay sends at most one edit every 2 seconds, and a slate too long for Discord's 2,000 characters ends with "and 12 more".

## The changed-play test

A scoreboard can show the wrong score long after the game had the right one. Two things cause it, and the recorded Bills at Vikings game has both. [test/changed-play.test.mjs](test/changed-play.test.mjs) replays it and checks the board at every seq.

**The same play arrives more than once.** Allen's 25-yard touchdown to Latu arrives at seq 638 worth 6 points, again at seq 640 with the pass corrected from deep middle to deep right, and again at seq 645 worth 7 with Bass's extra point. Each time it has the same play id and a higher version. Adding up scoring plays as they arrive gives Buffalo 22 points at seq 645 and 41 at the final. The game's score was 10-3 and ended 23-6.

**The score changes before the play that caused it.** The game's score goes to 19-6 at seq 1104, and Cook's touchdown run arrives at seq 1106. A board built from plays shows 13 for those seqs.

The scoreboard never adds up plays. Each board comes from one read of the slate, using each game's own `away_score` and `home_score`, so a changed call shows up as the new score on the next poll. It keeps nothing from the poll before except the ETag. So the tests also check:

- **A restart.** For every seq in both recordings, a board read fresh at that seq matches the board of a process that saw every change before it. In live mode, the first poll after a restart shows the same board the running process showed, and the Discord message is edited, not posted again.
- **A late or repeated change.** Applying every change again in reverse order leaves the final board as it was, because a change older than the version held is ignored.
- **A score taken off.** A constructed case, since neither recording has one: a read that says 20-6 followed by one that says 13-6 shows 13-6.

Statpad's stream applies the same rules for apps that follow plays live. [statpad.dev/reconnect-missed-plays](https://statpad.dev/reconnect-missed-plays/?ref=starter) explains them.

## What's here

- `scoreboard.mjs` picks the mode, draws the board and wires up Discord and the page.
- `src/board.mjs` turns one slate into rows and text. `src/live.mjs` is the poll loop and its schedule. `src/recording.mjs` replays a change log into a slate. `src/discord.mjs` keeps the message up to date, and `src/page.mjs` is the local page.
- `data/` holds the two recordings and the period names of each league.
- `test/` has the `node:test` tests. Live mode runs through the real SDK against a local stand-in for the API that serves the recording, so no test needs a key or the network. CI runs them on Node 20, 22 and 24, then runs the replay.

## Where to go next

- [A fantasy football scoreboard for your Discord channel](https://statpad.dev/blog/discord-fantasy-scoreboard/?ref=starter) is the project this one grew from. It scores a fantasy matchup from box scores, which costs two more requests on each pass for every game in the matchup that has started.
- [A live NFL scoreboard in SwiftUI](https://github.com/statpad-dev/swiftui-live-scoreboard) follows one game play by play and resumes by seq after the phone drops its connection.
- The [NFL](https://statpad.dev/nfl-api/?ref=starter) and [NBA](https://statpad.dev/nba-api/?ref=starter) pages show the responses for each league, and the [API docs](https://statpad.dev/docs?ref=starter) cover every endpoint.

Statpad isn't affiliated with any league or team. The recordings are of real games, and team names appear as text only.

## License

MIT. See [LICENSE](LICENSE).
