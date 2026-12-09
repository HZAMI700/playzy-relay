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

export default async function handler(req, res) {
  if (req.method === 'GET') {
    return res.status(200).json({ ok: true, region: process.env.VERCEL_REGION || 'unknown' });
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
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 9000);
    const upstream = await fetch(targetUrl, {
      method,
      headers,
      body: method === 'GET' || method === 'HEAD' ? undefined : body,
      signal: controller.signal,
    });
    clearTimeout(timer);

    const text = await upstream.text();
    res.status(upstream.status);
    res.setHeader('Content-Type', upstream.headers.get('content-type') || 'application/json; charset=utf-8');
    return res.send(text);
  } catch (err) {
    return res.status(502).json({
      error: err?.message || 'Upstream fetch failed',
      cause: err?.cause?.code || err?.cause?.message || String(err?.cause || ''),
    });
  }
}
