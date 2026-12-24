import http from 'node:http';
import relayHandler from './api/relay.js';
import {
  handleCatalog,
  handleSearch,
  handleSeasons,
  handleDownloads,
  handleProxyDownload,
} from './api/moviebox.js';

const PORT = Number(process.env.PORT || 3000);

function readRequestBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
    req.on('aborted', () => {
      const err = new Error('aborted');
      err.code = 'ECONNRESET';
      reject(err);
    });
  });
}

const server = http.createServer(async (req, res) => {
  res.on('error', () => {});
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Relay-Key');

  if (req.method === 'OPTIONS') {
    res.statusCode = 204;
    return res.end();
  }

  res.status = (code) => {
    if (!res.headersSent) res.statusCode = code;
    return res;
  };
  res.json = (obj) => {
    if (res.writableEnded || res.destroyed) return res;
    if (!res.headersSent) res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(JSON.stringify(obj));
    return res;
  };
  res.send = (body) => {
    if (res.writableEnded || res.destroyed) return res;
    res.end(body);
    return res;
  };

  try {
    const urlObj = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    const pathname = urlObj.pathname;

    if (pathname === '/api/proxy-download' && req.method === 'GET') {
      return handleProxyDownload(req, res, urlObj);
    }

    if (pathname === '/api/catalog' && req.method === 'GET') {
      const limit = Math.max(1, Math.min(100, Number(urlObj.searchParams.get('limit') || 100)));
      const items = await handleCatalog(limit);
      return res.status(200).json({ code: 0, message: 'ok', data: { items } });
    }

    if (pathname === '/api/seasons' && req.method === 'GET') {
      const sid = String(urlObj.searchParams.get('subjectId') || '').trim();
      if (!sid) return res.status(400).json({ code: 400, message: 'subjectId is required' });
      const data = await handleSeasons(sid);
      return res.status(200).json({ code: 0, message: 'ok', data });
    }

    if (pathname === '/api/download' && req.method === 'GET') {
      const sid = String(urlObj.searchParams.get('subjectId') || '').trim();
      const se = Number(urlObj.searchParams.get('se') || 0);
      const ep = Number(urlObj.searchParams.get('ep') || 0);
      if (!sid) return res.status(400).json({ code: 400, message: 'subjectId is required' });
      const data = await handleDownloads(sid, se, ep);
      return res.status(200).json({ code: 0, message: 'ok', data });
    }

    req.body = await readRequestBody(req);

    if (pathname === '/api/search' && req.method === 'POST') {
      let body = {};
      try { body = JSON.parse(req.body || '{}'); } catch {}
      const kw = String(body.keyword || '').trim();
      const page = Number(body.page || 1);
      const perPage = Number(body.perPage || 20);
      const items = kw ? await handleSearch(kw, page, perPage) : [];
      return res.status(200).json({ code: 0, message: 'ok', data: { items } });
    }

    if (pathname === '/api/suggest' && req.method === 'POST') {
      let body = {};
      try { body = JSON.parse(req.body || '{}'); } catch {}
      const kw = String(body.keyword || '').trim();
      const items = kw ? await handleSearch(kw, 1, 8) : [];
      return res.status(200).json({ code: 0, data: { items: items.map((i) => i.title).filter(Boolean) } });
    }

    await relayHandler(req, res);
  } catch (err) {
    if (err?.message === 'aborted' || err?.code === 'ECONNRESET' || req.destroyed || res.destroyed) return;
    console.error('Unhandled request error:', err);
    if (!res.headersSent && !res.writableEnded && !res.destroyed) {
      res.status(500).json({ error: 'Internal server error' });
    }
  }
});

server.on('clientError', (err, socket) => {
  if (err.code === 'ECONNRESET' || !socket.writable) return;
  socket.end('HTTP/1.1 400 Bad Request\r\n\r\n');
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`Playzy full API + relay listening on ${PORT}`);
});
