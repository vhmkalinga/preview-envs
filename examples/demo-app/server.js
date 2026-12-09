// A small storefront that reads the seeded database, so each preview visibly
// shows its own isolated data.
import http from 'node:http';
import pg from 'pg';

const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 5 });
const pr = process.env.PREVIEW_PR;
const sha = (process.env.PREVIEW_SHA ?? '').slice(0, 7);
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

const server = http.createServer(async (req, res) => {
  try {
    if (req.url === '/healthz') {
      await pool.query('SELECT 1');
      res.writeHead(200).end('ok');
      return;
    }
    const { rows } = await pool.query(`
      SELECT p.name, p.price_cents, COALESCE(SUM(o.quantity), 0)::int AS sold
      FROM products p LEFT JOIN orders o ON o.product_id = p.id
      GROUP BY p.id ORDER BY p.id`);
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(`<!DOCTYPE html><html><head><meta charset="utf-8"><title>Demo store</title>
<style>body{font:15px system-ui;max-width:640px;margin:40px auto;padding:0 16px}
.banner{background:#fff8c5;border:1px solid #d4a72c;padding:8px 12px;border-radius:6px}
td,th{padding:6px 12px;text-align:left;border-bottom:1px solid #ddd}</style></head><body>
${pr ? `<p class="banner">Preview of PR #${esc(pr)} at <code>${esc(sha)}</code></p>` : ''}
<h1>Demo store</h1>
<table><tr><th>Product</th><th>Price</th><th>Sold</th></tr>
${rows.map((r) => `<tr><td>${esc(r.name)}</td><td>$${(r.price_cents / 100).toFixed(2)}</td><td>${r.sold}</td></tr>`).join('')}
</table></body></html>`);
  } catch (err) {
    console.error(err);
    res.writeHead(500).end('database unavailable');
  }
});

server.listen(Number(process.env.PORT ?? 3000), () => console.log('listening'));
process.on('SIGTERM', () => server.close(() => pool.end().then(() => process.exit(0))));
