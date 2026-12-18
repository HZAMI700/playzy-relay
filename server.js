import http from 'node:http';
import handler from './api/relay.js';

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

  try {
    req.body = await readRequestBody(req);

    res.status = (code) => {
      if (!res.headersSent) {
        res.statusCode = code;
      }
      return res;
    };
    res.json = (obj) => {
      if (res.writableEnded || res.destroyed) return res;
      if (!res.headersSent) {
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
      }
      res.end(JSON.stringify(obj));
      return res;
    };
    res.send = (body) => {
      if (res.writableEnded || res.destroyed) return res;
      res.end(body);
      return res;
    };

    await handler(req, res);
  } catch (err) {
    if (err?.message === 'aborted' || err?.code === 'ECONNRESET' || req.destroyed || res.destroyed) {
      return;
    }
    console.error('Unhandled request error:', err);
    if (!res.headersSent && !res.writableEnded && !res.destroyed) {
      res.statusCode = 500;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.end(JSON.stringify({ error: 'Internal server error' }));
    }
  }
});

server.on('clientError', (err, socket) => {
  if (err.code === 'ECONNRESET' || !socket.writable) return;
  socket.end('HTTP/1.1 400 Bad Request\r\n\r\n');
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`Playzy relay listening on ${PORT}`);
});
