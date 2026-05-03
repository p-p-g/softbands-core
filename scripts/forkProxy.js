// HTTP proxy that forwards JSON-RPC to upstream Arbitrum RPC, but
// rewrites "missing trie node" errors on eth_getStorageAt to return 0x0.
// Most uninitialized slots are legitimately 0; this lets anvil work with
// non-archive RPCs that prune empty-slot proofs.
//
// Usage:
//   node scripts/forkProxy.js
//   anvil --fork-url http://127.0.0.1:9999 ...

const http = require('http');

const UPSTREAM = process.env.UPSTREAM_RPC ||
  'https://arbitrum-one-rpc.publicnode.com';
const PORT = Number(process.env.PROXY_PORT || 9999);

const ZERO = '0x' + '0'.repeat(64);

http.createServer((req, res) => {
  if (req.method !== 'POST') {
    res.writeHead(405); res.end(); return;
  }
  let body = '';
  req.on('data', (c) => { body += c; });
  req.on('end', async () => {
    try {
      const r = await fetch(UPSTREAM, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body,
      });
      const text = await r.text();
      let parsed;
      try { parsed = JSON.parse(text); } catch { parsed = null; }

      // Heuristic: rewrite missing-trie-node errors on read methods to "0x0"
      const repair = (obj) => {
        if (!obj || !obj.error) return obj;
        const msg = String(obj.error.message || '');
        if (!msg.includes('missing trie node')) return obj;
        // Replace error with zero-storage / zero-data result
        return { jsonrpc: '2.0', id: obj.id, result: ZERO };
      };

      const repairCall = (obj) => {
        if (!obj || !obj.error) return obj;
        const msg = String(obj.error.message || '');
        if (!msg.includes('missing trie node')) return obj;
        // For eth_call we return 0x (empty) — caller should handle
        return { jsonrpc: '2.0', id: obj.id, result: '0x' };
      };

      const reqs = (() => {
        try { return JSON.parse(body); } catch { return null; }
      })();

      let outBody = text;
      if (Array.isArray(parsed) && Array.isArray(reqs)) {
        const out = parsed.map((r, i) => {
          const m = reqs[i]?.method;
          if (m === 'eth_getStorageAt' || m === 'eth_getProof') return repair(r);
          if (m === 'eth_call') return repairCall(r);
          return r;
        });
        outBody = JSON.stringify(out);
      } else if (parsed && reqs && !Array.isArray(reqs)) {
        const m = reqs.method;
        if (m === 'eth_getStorageAt' || m === 'eth_getProof') outBody = JSON.stringify(repair(parsed));
        else if (m === 'eth_call') outBody = JSON.stringify(repairCall(parsed));
      }

      res.writeHead(r.status, { 'Content-Type': 'application/json' });
      res.end(outBody);
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32000, message: err.message } }));
    }
  });
}).listen(PORT, () => {
  console.log(`Fork proxy listening on http://127.0.0.1:${PORT}`);
  console.log(`Upstream: ${UPSTREAM}`);
});
