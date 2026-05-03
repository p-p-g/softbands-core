// Tiny HTTP proxy that forwards JSON-RPC calls from anvil → Alchemy.
// Anvil's HTTP client has an unknown incompatibility with Alchemy's TLS endpoint
// (curl works, anvil times out). This proxy lets anvil talk over plain HTTP locally
// while we forward to Alchemy via Node's fetch.
//
// Usage:
//   node scripts/alchemyProxy.js
//   anvil --fork-url http://127.0.0.1:9999 ...

const http = require('http');

const ALCHEMY = process.env.ALCHEMY_URL ||
  'https://arb-mainnet.g.alchemy.com/v2/_1Vc89VgWt8zgRoT8TV8X';
const PORT = Number(process.env.PROXY_PORT || 9999);

http.createServer(async (req, res) => {
  if (req.method !== 'POST') {
    res.writeHead(405); res.end(); return;
  }
  let body = '';
  req.on('data', (c) => { body += c; });
  req.on('end', async () => {
    try {
      const r = await fetch(ALCHEMY, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body,
      });
      const text = await r.text();
      res.writeHead(r.status, { 'Content-Type': 'application/json' });
      res.end(text);
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32000, message: err.message } }));
    }
  });
}).listen(PORT, () => {
  console.log(`Alchemy proxy listening on http://127.0.0.1:${PORT}`);
  console.log(`Forwarding to: ${ALCHEMY}`);
});
