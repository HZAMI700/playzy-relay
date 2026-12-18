import https from 'node:https';

const ALLOWED_HOSTS = new Set([
  'api6.aoneroom.com',
  'api5.aoneroom.com',
  'api4.aoneroom.com',
  'api4sg.aoneroom.com',
  'api3.aoneroom.com',
  'api.inmoviebox.com',
  'api.seocloud.biz',
]);

const RELAY_SECRET = 'plz_relay_8f3a9c2d1e7b4a60';

function httpsRequest(targetUrl, method, headers, body) {
  return new Promise((resolve, reject) => {
    const u = new URL(targetUrl);
    const reqHeaders = { ...headers };
    if (body !== undefined && method !== 'GET' && method !== 'HEAD') {
      reqHeaders['Content-Length'] = Buffer.byteLength(body, 'utf8');
    }
    const req = https.request(
      {
        hostname: u.hostname,
        port: 443,
        path: u.pathname + u.search,
        method,
        headers: reqHeaders,
        family: 4,
        timeout: 9000,
      },
      (upstream) => {
        const chunks = [];
        upstream.on('data', (c) => chunks.push(c));
        upstream.on('error', reject);
        upstream.on('end', () => {
          resolve({
            status: upstream.statusCode || 502,
            contentType: upstream.headers['content-type'] || 'application/json; charset=utf-8',
            text: Buffer.concat(chunks).toString('utf8'),
          });
        });
      },
    );
    req.on('timeout', () => {
      req.destroy(new Error('Upstream timeout'));
    });
    req.on('error', reject);
    if (body !== undefined && method !== 'GET' && method !== 'HEAD') {
      req.write(body);
    }
    req.end();
  });
}

export default async function handler(req, res) {
  if (req.method === 'GET') {
    return res.status(200).json({ ok: true, region: process.env.RENDER_REGION || process.env.VERCEL_REGION || 'unknown' });
  }
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const key = req.headers['x-relay-key'];
  if (key !== RELAY_SECRET) {
    return res.status(403).json({ error: 'Forbidden' });
  }

  let payload = req.body;
  if (typeof payload === 'string') {
    try {
      payload = JSON.parse(payload);
    } catch {
      return res.status(400).json({ error: 'Invalid JSON body' });
    }
  }
  if (!payload || typeof payload !== 'object') {
    return res.status(400).json({ error: 'Missing payload' });
  }

  const targetUrl = String(payload.url || '');
  const method = String(payload.method || 'GET').toUpperCase();
  const rawHeaders = Array.isArray(payload.headers) ? payload.headers : [];
  const body = payload.body !== undefined && payload.body !== null ? String(payload.body) : undefined;

  let parsed;
  try {
    parsed = new URL(targetUrl);
  } catch {
    return res.status(400).json({ error: 'Invalid target URL' });
  }

  if (parsed.protocol !== 'https:' || !ALLOWED_HOSTS.has(parsed.hostname.toLowerCase())) {
    return res.status(403).json({ error: 'Target host not allowed' });
  }

  const headers = {};
  for (const h of rawHeaders) {
    if (typeof h !== 'string') continue;
    const idx = h.indexOf(':');
    if (idx <= 0) continue;
    const k = h.slice(0, idx).trim();
    const v = h.slice(idx + 1).trim();
    const kl = k.toLowerCase();
    if (kl === 'host' || kl === 'connection' || kl === 'content-length') continue;
    headers[k] = v;
  }

  try {
    const out = await httpsRequest(targetUrl, method, headers, body);
    res.status(out.status);
    res.setHeader('Content-Type', out.contentType);
    return res.send(out.text);
  } catch (err) {
    return res.status(502).json({
      error: err?.message || 'Upstream fetch failed',
      code: err?.code || null,
    });
  }
}
