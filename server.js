import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';

const port = Number(process.env.SPANVERGE_PORT ?? 8078);
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('Choose a port between 1024 and 65535.');
const host = '127.0.0.1:' + port;
const assets = new Map();
for (const name of ['index.html', 'styles.css', 'app.js', 'import.js', 'analyze.js', 'clock-path.js', 'example.js']) {
  const body = await readFile(new URL('./public/' + name, import.meta.url));
  const type = name.endsWith('.html') ? 'text/html' : name.endsWith('.css') ? 'text/css' : 'text/javascript';
  assets.set('/' + name, { body, type: type + '; charset=utf-8' });
}
assets.set('/', assets.get('/index.html'));

createServer((request, response) => {
  response.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self'; style-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'");
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.setHeader('Referrer-Policy', 'no-referrer');
  response.setHeader('Cache-Control', 'no-store');
  if (request.headers.host !== host) return response.writeHead(421).end('Open http://' + host + '/');
  if (request.method !== 'GET' && request.method !== 'HEAD') return response.writeHead(405, { Allow: 'GET, HEAD' }).end();
  const asset = assets.get(request.url?.split('?')[0]);
  if (!asset) return response.writeHead(404).end('File not found');
  response.writeHead(200, { 'Content-Type': asset.type, 'Content-Length': asset.body.length });
  response.end(request.method === 'HEAD' ? undefined : asset.body);
}).listen(port, '127.0.0.1', () => console.log('Spanverge is available at http://' + host));
