// An optional local page that shows the board. The browser asks this server for /board.json, and
// only this server talks to Statpad, so the API key never reaches the browser and the number of
// people watching doesn't change the number of requests.
import { createServer } from 'node:http';

const PAGE = `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Scoreboard</title>
<style>
  body { font: 16px/1.4 system-ui, sans-serif; margin: 2rem auto; max-width: 36rem; padding: 0 1rem; color: #111; }
  h1 { font-size: 1.1rem; }
  table { border-collapse: collapse; width: 100%; font-variant-numeric: tabular-nums; }
  td { padding: 0.45rem 0.5rem; border-top: 1px solid #ddd; }
  td.score { text-align: right; font-weight: 600; width: 3rem; }
  td.detail { color: #555; text-align: right; }
  p { color: #555; font-size: 0.85rem; }
</style>
<h1 id="title">Scoreboard</h1>
<table><tbody id="rows"></tbody></table>
<p id="updated"></p>
<script>
  const cell = (text, className) => Object.assign(document.createElement('td'), { textContent: text ?? '', className: className ?? '' });
  async function refresh() {
    try {
      const board = await (await fetch('/board.json', { cache: 'no-store' })).json();
      document.getElementById('title').textContent = board.title;
      document.getElementById('rows').replaceChildren(...board.rows.map((row) => {
        const tr = document.createElement('tr');
        tr.append(cell(row.away), cell(row.away_score, 'score'), cell('at'), cell(row.home), cell(row.home_score, 'score'), cell(row.detail, 'detail'));
        return tr;
      }));
      document.getElementById('updated').textContent = board.updated_at ? 'Updated ' + new Date(board.updated_at).toLocaleTimeString() : '';
    } catch {}
  }
  refresh();
  setInterval(refresh, 2000);
</script>
</html>
`;

export function servePage({ port, host = '127.0.0.1', board }) {
  const server = createServer((req, res) => {
    const path = new URL(req.url, 'http://localhost').pathname;
    if (path === '/board.json') {
      res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      return res.end(JSON.stringify(board()));
    }
    if (path === '/') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(PAGE);
    }
    res.writeHead(404).end();
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => resolve(server));
  });
}
