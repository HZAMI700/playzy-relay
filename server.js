import http from 'node:http';
import handler from './api/relay.js';

const PORT = Number(process.env.PORT || 3000);

const server = http.createServer(async (req, res) => {
  const chunks = [];
  for await (const chunk of req) {
    chunks.push(chunk);
  }
  const rawBody = Buffer.concat(chunks).toString('utf8');
  req.body = rawBody;

  res.status = (code) => {
    res.statusCode = code;
    return res;
  };
  res.json = (obj) => {
    if (!res.headersSent) {
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
    }
    res.end(JSON.stringify(obj));
    return res;
  };
  res.send = (body) => {
    res.end(body);
    return res;
  };

  await handler(req, res);
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`Playzy relay listening on ${PORT}`);
});
