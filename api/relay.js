import http from 'node:http';
import https from 'node:https';
import crypto from 'node:crypto';

const MB_SECRET = Buffer.from('efa891974eecd3148df63aa611602defd101259ba521022c57ae0566bd8e', 'hex');
const MB_CERT = '03d4b741632d136bc23e2de4c6adcdb7712f1980b619c183221801730bbd0410';
const MB_UA = 'com.community.oneroom/50020119 (Linux; U; Android 13; en_US; 23078RKD5C; Build/TQ2A.230405.003; Cronet/135.0.7012.3)';

function buildProbeHeaders(method, path, body, token = null) {
  const ts = Date.now();
  const tsStr = String(ts);
  const rev = tsStr.split('').reverse().join('');
  const clientToken = `${tsStr},${crypto.createHash('md5').update(rev).digest('hex')}`;
  const bodyLen = body ? String(Buffer.byteLength(body, 'utf8')) : '';
  const bodyHash = body ? crypto.createHash('md5').update(body).digest('hex') : '';
  const canonical = `${method}\napplication/json\napplication/json\n${bodyLen}\n${ts}\n${bodyHash}\n${path}`;
  const sig = `${ts}|2|${crypto.createHmac('md5', MB_SECRET).update(canonical).digest('base64')}`;
  const stamp = `${Math.floor(ts / 1000)}${String(ts % 1000).padStart(3, '0')}000123`;
  const buildTag = `${stamp}.${crypto.createHash('md5').update(`${MB_CERT}oneroom${stamp}`).digest('hex')}`;
  const ci = JSON.stringify({
    package_name: 'com.community.oneroom', version_name: '4.0.01.0813.03', version_code: 50020119,
    os: 'android', os_version: '13', install_ch: 'ps', device_id: probeDevId,
    install_store: 'ps', gaid: '11111111-2222-4333-8444-555555555555', brand: 'Redmi', model: '23078RKD5C',
    system_language: 'en', net: 'NETWORK_WIFI', region: 'US', timezone: 'Europe/Paris', sp_code: '40401',
    'X-Play-Mode': '2', 'X-Client-Build': buildTag,
  });
  const h = {
    'User-Agent': MB_UA, Accept: 'application/json', 'Content-Type': 'application/json',
    'x-client-token': clientToken, 'x-tr-signature': sig, 'x-client-build': buildTag,
    'x-client-info': ci, 'x-client-status': '0', 'x-forwarded-for': '103.241.12.34',
  };
  if (token) h.Authorization = `Bearer ${token}`;
  return h;
}

let probeToken = null;
let probeTokenExp = 0;
let probeDevId = crypto.randomBytes(16).toString('hex');

async function ensureProbeToken(force = false) {
  if (!force && probeToken && probeTokenExp > Date.now()) return probeToken;
  probeToken = null;
  probeDevId = crypto.randomBytes(16).toString('hex');
  const loginPath = '/wefeed-mobile-bff/user-api/visitor-login';
  const batch = rawProxyList.splice(0, 18);
  try {
    const tok = await Promise.any(
      batch.map(async (proxy) => {
        const res = await httpsViaProxy(proxy, `https://api6.aoneroom.com${loginPath}`, 'POST', buildProbeHeaders('POST', loginPath, '{}'), '{}', 4000);
        if (res.status === 200) {
          const dec = JSON.parse(res.text);
          const t = dec?.data?.token || dec?.token;
          if (t) return t;
        }
        throw new Error('No token');
      }),
    );
    probeToken = tok;
    probeTokenExp = Date.now() + 2 * 3600 * 1000;
    return tok;
  } catch {
    return null;
  }
}

async function probeProxyFor200(proxy) {
  try {
    if (!probeToken) return false;
    const sp = '/wefeed-mobile-bff/subject-api/search/v2';
    const sb = JSON.stringify({ keyword: 'Avatar', page: 1, perPage: 1, subjectType: 0 });
    const t1 = Date.now();
    const res = await httpsViaProxy(proxy, `https://api6.aoneroom.com${sp}`, 'POST', buildProbeHeaders('POST', sp, sb, probeToken), sb, 3500);
    if (res.status === 401 || res.status === 441) {
      probeToken = null;
      probeTokenExp = 0;
      return false;
    }
    if (res.status === 200 && res.text.includes('"subjects"')) {
      proxy.latencyMs = Date.now() - t1;
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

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

const PROXY_SOURCES = [
  'https://raw.githubusercontent.com/iplocate/free-proxy-list/main/protocols/http.txt',
  'https://raw.githubusercontent.com/proxifly/free-proxy-list/main/proxies/protocols/http/data.txt',
  'https://raw.githubusercontent.com/Thordata/awesome-free-proxy-list/main/proxies/http.txt',
  'https://api.proxyscrape.com/v2/?request=displayproxies&protocol=http&timeout=10000&country=all&ssl=all&anonymity=all',
  'https://freeproxyapi.com/full?key=pk_6wuiZVOqE0aSCQGEOPQS7KVJFlJG0XIo&scheme=http',
];

const GEONODE_URL = 'https://proxylist.geonode.com/api/proxy-list?protocols=http&limit=300&page=1&sort_by=lastChecked&sort_type=desc';
const PROXIFLY_API_KEY = process.env.PROXIFLY_API_KEY || '6VtEcCbaThNBeVvqug5hpAcfYLjxUxppoLTBgadRYKdB';
let lastProxiflyCreditCall = 0;

let rawProxyList = [];
let connectPool = [];     // Proxies verified to CONNECT to aoneroom.com:443
let verifiedGood = [];    // Proxies proven to return 200 (not 403/406) on aoneroom.com
const badProxies = new Set();
let lastFetchAt = 0;
let isRefreshing = false;

function fetchText(url, timeoutMs = 8000) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { timeout: timeoutMs, headers: { 'User-Agent': 'PlayzyRelay/2.0' } }, (res) => {
      if (res.statusCode !== 200) {
        res.resume();
        return reject(new Error(`HTTP ${res.statusCode}`));
      }
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('error', reject);
      res.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    });
    req.on('timeout', () => req.destroy(new Error('Timeout')));
    req.on('error', reject);
  });
}

function parseProxyLine(line) {
  const s = line.trim().replace(/^https?:\/\//i, '');
  const m = s.match(/^(\d{1,3}(?:\.\d{1,3}){3}):(\d{2,5})$/);
  if (!m) return null;
  const port = Number(m[2]);
  if (port < 1 || port > 65535) return null;
  return { host: m[1], port, id: `${m[1]}:${port}` };
}

function shuffle(arr) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function testConnect(proxy, targetHost = 'api6.aoneroom.com', timeoutMs = 3500) {
  return new Promise((resolve) => {
    let settled = false;
    const done = (ok) => {
      if (settled) return;
      settled = true;
      resolve(ok);
    };
    const req = http.request({
      host: proxy.host,
      port: proxy.port,
      method: 'CONNECT',
      path: `${targetHost}:443`,
      timeout: timeoutMs,
      headers: { Host: `${targetHost}:443` },
    });
    req.on('connect', (res, socket) => {
      socket.destroy();
      done(res.statusCode === 200);
    });
    req.on('timeout', () => {
      req.destroy();
      done(false);
    });
    req.on('error', () => done(false));
    req.end();
  });
}

async function refreshProxies(forceFetch = false) {
  if (isRefreshing) return;
  isRefreshing = true;
  try {
    const now = Date.now();
    if (forceFetch || rawProxyList.length < 50 || now - lastFetchAt > 15 * 60 * 1000) {
      const seen = new Set();
      const merged = [];
      const [textResults, geoText] = await Promise.all([
        Promise.allSettled(PROXY_SOURCES.map((u) => fetchText(u, 8000))),
        fetchText(GEONODE_URL, 8000).catch(() => null),
      ]);
      for (const r of textResults) {
        if (r.status !== 'fulfilled') continue;
        for (const line of r.value.split(/\r?\n/)) {
          const p = parseProxyLine(line);
          if (p && !seen.has(p.id) && !badProxies.has(p.id)) {
            seen.add(p.id);
            merged.push(p);
          }
        }
      }
      if (geoText) {
        try {
          const geo = JSON.parse(geoText);
          for (const item of geo?.data || []) {
            const p = parseProxyLine(`${item?.ip}:${item?.port}`);
            if (p && !seen.has(p.id) && !badProxies.has(p.id)) {
              seen.add(p.id);
              merged.push(p);
            }
          }
        } catch {}
      }
      // Emergency fallback: use Proxifly.dev paid/free-credit API ONLY if verifiedGood < 2 and max once per 60m
      if (verifiedGood.length < 2 && PROXIFLY_API_KEY && now - lastProxiflyCreditCall > 60 * 60 * 1000) {
        lastProxiflyCreditCall = now;
        try {
          const pfText = await fetchText(
            `https://api.proxifly.dev/proxy?apiKey=${encodeURIComponent(PROXIFLY_API_KEY)}&protocol=http&quantity=20`,
            8000,
          );
          const pf = JSON.parse(pfText);
          const arr = Array.isArray(pf) ? pf : [pf];
          for (const item of arr) {
            const raw = item?.proxy || (item?.ip && item?.port ? `${item.ip}:${item.port}` : '');
            const p = parseProxyLine(String(raw));
            if (p && !seen.has(p.id) && !badProxies.has(p.id)) {
              seen.add(p.id);
              merged.unshift(p);
            }
          }
        } catch {}
      }
      if (merged.length > 0) {
        rawProxyList = shuffle(merged);
        lastFetchAt = now;
        if (badProxies.size > 4000) badProxies.clear();
      }
    }

    // Ensure probeToken once before batch probing so round 1 doesn't waste 45 probes
    await ensureProbeToken();
    // Probe batches in parallel to stock verifiedGood (>= 12 fast proven 200 OK proxies)
    const batchSize = 50;
    let rounds = 0;
    while (verifiedGood.length < 12 && rawProxyList.length > 0 && rounds < 8) {
      rounds++;
      const batch = rawProxyList.splice(0, batchSize);
      const checks = await Promise.all(
        batch.map(async (p) => {
          const ok = await probeProxyFor200(p);
          return ok ? p : null;
        }),
      );
      for (const ok of checks) {
        if (ok && !badProxies.has(ok.id) && !verifiedGood.some((x) => x.id === ok.id)) {
          verifiedGood.push(ok);
        }
      }
      verifiedGood.sort((a, b) => (a.latencyMs || 9999) - (b.latencyMs || 9999));
    }
  } finally {
    isRefreshing = false;
  }
}

function httpsViaProxy(proxy, targetUrl, method, headers, body, timeoutMs = 7000) {
  return new Promise((resolve, reject) => {
    const u = new URL(targetUrl);
    const reqHeaders = { ...headers };
    if (body !== undefined && method !== 'GET' && method !== 'HEAD') {
      reqHeaders['Content-Length'] = Buffer.byteLength(body, 'utf8');
    }

    let settled = false;
    const finish = (err, val) => {
      if (settled) return;
      settled = true;
      if (err) reject(err);
      else resolve(val);
    };

    const connectReq = http.request({
      host: proxy.host,
      port: proxy.port,
      method: 'CONNECT',
      path: `${u.hostname}:443`,
      timeout: 4000,
      headers: { Host: `${u.hostname}:443` },
    });

    connectReq.on('connect', (res, socket) => {
      if (res.statusCode !== 200) {
        socket.destroy();
        return finish(new Error(`Proxy CONNECT ${res.statusCode}`));
      }

      const req = https.request(
        {
          hostname: u.hostname,
          port: 443,
          path: u.pathname + u.search,
          method,
          headers: reqHeaders,
          socket,
          servername: u.hostname,
          agent: false,
          timeout: timeoutMs,
        },
        (upstream) => {
          const chunks = [];
          upstream.on('data', (c) => chunks.push(c));
          upstream.on('error', (e) => {
            socket.destroy();
            finish(e);
          });
          upstream.on('end', () => {
            socket.destroy();
            finish(null, {
              status: upstream.statusCode || 502,
              contentType: upstream.headers['content-type'] || 'application/json; charset=utf-8',
              text: Buffer.concat(chunks).toString('utf8'),
            });
          });
        },
      );

      req.on('timeout', () => {
        req.destroy(new Error('Upstream timeout'));
        socket.destroy();
      });
      req.on('error', (e) => {
        socket.destroy();
        finish(e);
      });

      if (body !== undefined && method !== 'GET' && method !== 'HEAD') {
        req.write(body);
      }
      req.end();
    });

    connectReq.on('timeout', () => {
      connectReq.destroy();
      finish(new Error('Proxy CONNECT timeout'));
    });
    connectReq.on('error', (e) => finish(e));
    connectReq.end();
  });
}

function httpsDirect(targetUrl, method, headers, body, timeoutMs = 8000) {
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
        timeout: timeoutMs,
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
    req.on('timeout', () => req.destroy(new Error('Upstream timeout')));
    req.on('error', reject);
    if (body !== undefined && method !== 'GET' && method !== 'HEAD') {
      req.write(body);
    }
    req.end();
  });
}

function evictProxy(id) {
  badProxies.add(id);
  verifiedGood = verifiedGood.filter((p) => p.id !== id);
  connectPool = connectPool.filter((p) => p.id !== id);
}

function promoteProxy(proxy, latencyMs) {
  if (typeof latencyMs === 'number') proxy.latencyMs = latencyMs;
  verifiedGood = [proxy, ...verifiedGood.filter((p) => p.id !== proxy.id)]
    .sort((a, b) => (a.latencyMs || 9999) - (b.latencyMs || 9999))
    .slice(0, 15);
}

export async function requestWithRotatingProxies(targetUrl, method, headers, body) {
  if (verifiedGood.length === 0 && connectPool.length < 6) {
    await refreshProxies(false);
  } else if (verifiedGood.length < 6) {
    refreshProxies(false).catch(() => {});
  }

  // 1. Fast path: race top 4 fastest proven-good proxies in parallel
  const fastBatch = [...verifiedGood].slice(0, 4);
  if (fastBatch.length > 0) {
    try {
      return await Promise.any(
        fastBatch.map(async (proxy) => {
          const t0 = Date.now();
          const out = await httpsViaProxy(proxy, targetUrl, method, headers, body, 4500);
          if (out.status === 200) {
            promoteProxy(proxy, Date.now() - t0);
            return out;
          }
          if (out.status === 403 || out.status === 406 || out.status === 429 || out.status === 440) {
            evictProxy(proxy.id);
            throw new Error(`Blocked ${out.status}`);
          }
          return out;
        }),
      );
    } catch {
      // Fall through to second verifiedGood batch or refresh
    }
  }

  // 2. Parallel race: grab 12 fresh proxies from rawProxyList if verifiedGood failed
  const freshBatch = rawProxyList.splice(0, 12);
  if (freshBatch.length > 0) {
    try {
      const winner = await Promise.any(
        freshBatch.map(async (proxy) => {
          const t0 = Date.now();
          const out = await httpsViaProxy(proxy, targetUrl, method, headers, body, 5000);
          if (out.status === 200) {
            promoteProxy(proxy, Date.now() - t0);
            return out;
          }
          if (out.status === 403 || out.status === 406 || out.status === 429 || out.status === 440) {
            evictProxy(proxy.id);
            throw new Error(`Blocked ${out.status}`);
          }
          return out;
        }),
      );
      if (verifiedGood.length < 6) refreshProxies(false).catch(() => {});
      return winner;
    } catch {
      refreshProxies(rawProxyList.length < 50).catch(() => {});
    }
  }

  return httpsDirect(targetUrl, method, headers, body, 6000);
}

// Kick off initial proxy pool warm-up on startup & keep replenishing every 2 minutes
refreshProxies(true).catch(() => {});
setInterval(() => {
  if (verifiedGood.length < 8) refreshProxies(false).catch(() => {});
}, 2 * 60 * 1000).unref();

export default async function handler(req, res) {
  if (req.method === 'GET') {
    return res.status(200).json({
      ok: true,
      region: process.env.RENDER_REGION || process.env.VERCEL_REGION || 'unknown',
      verifiedGood: verifiedGood.length,
      connectPool: connectPool.length,
      rawRemaining: rawProxyList.length,
    });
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
    const out = await requestWithRotatingProxies(targetUrl, method, headers, body);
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
