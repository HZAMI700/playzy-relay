import crypto from 'node:crypto';
import https from 'node:https';
import { requestWithRotatingProxies } from './relay.js';

const MB_SECRET = Buffer.from('efa891974eecd3148df63aa611602defd101259ba521022c57ae0566bd8e', 'hex');
const MB_CERT = '03d4b741632d136bc23e2de4c6adcdb7712f1980b619c183221801730bbd0410';
const MB_SALT = 'oneroom';
const MB_UA = 'com.community.oneroom/50020119 (Linux; U; Android 13; en_US; 23078RKD5C; Build/TQ2A.230405.003; Cronet/135.0.7012.3)';
const MB_HOSTS = ['https://api6.aoneroom.com', 'https://api5.aoneroom.com', 'https://api4.aoneroom.com'];

const ALLOWED_PROXY_HOSTS = [
  'hakunaymatata.com', 'aoneroom.com', 'seocloud.biz', 'inmoviebox.com',
  'strem.io', 'pixeldrain.com', 'pixeldrain.dev', 'workers.dev', 'r2.cloudflarestorage.com',
];

const SUBTITLE_MAP = [
  ['ar', 'ترجمة عربية', ['ar', 'ara', 'arabic', 'عرب', 'العربية']],
  ['es', 'Spanish', ['es', 'spa', 'spanish', 'español', 'espanol']],
  ['en', 'English', ['en', 'eng', 'english']],
  ['ru', 'Russian', ['ru', 'rus', 'russian', 'русский']],
  ['pt', 'Portuguese', ['pt', 'por', 'portuguese', 'português']],
  ['nl', 'Dutch', ['nl', 'nld', 'dut', 'dutch', 'nederlands']],
  ['fr', 'French', ['fr', 'fra', 'fre', 'french', 'français']],
];

const ADULT_RE = /(?:\b(?:porn|porno|pornography|xxx|hentai|ecchi|nsfw|erotic|erotica|softcore|hardcore|onlyfans|xvideos|xnxx|pornhub|milf|bdsm|fetish|nude|nudity|r18|nc-17|jav)\b|\b18\s*\+|سكس|إباحي|اباحي|جنسي|للكبار\s*فقط)/i;
const REGIONAL_SKIP_RE = /\[(?:hindi|tamil|telugu|malayalam|kannada|punjabi|bengali|marathi|cam)\]/i;

const memCache = new Map();
function cacheGet(k) {
  const e = memCache.get(k);
  if (e && e.exp > Date.now()) return e.val;
  if (e) memCache.delete(k);
  return null;
}
function cacheSet(k, val, ttlMs) {
  if (memCache.size > 500) memCache.clear();
  memCache.set(k, { val, exp: Date.now() + ttlMs });
}

let devId = crypto.randomBytes(16).toString('hex');
let gaid = crypto.randomUUID();
let spoofIp = `103.241.${Math.floor(Math.random() * 250) + 1}.${Math.floor(Math.random() * 250) + 1}`;
let cachedToken = null;
let tokenExp = 0;

function sortedQuery(urlStr) {
  const u = new URL(urlStr);
  const pairs = [];
  for (const [k, v] of u.searchParams.entries()) pairs.push([k, v]);
  pairs.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  return pairs.map(([k, v]) => `${k}=${v}`).join('&');
}

function mbHeaders(method, urlStr, body = null, token = null) {
  const ts = Date.now();
  const tsStr = String(ts);
  const rev = tsStr.split('').reverse().join('');
  const clientToken = `${tsStr},${crypto.createHash('md5').update(rev).digest('hex')}`;
  const u = new URL(urlStr);
  const sq = sortedQuery(urlStr);
  const canonicalUrl = sq ? `${u.pathname}?${sq}` : u.pathname;
  const bodyLen = body !== null ? String(Buffer.byteLength(body, 'utf8')) : '';
  const bodyHash = body !== null ? crypto.createHash('md5').update(Buffer.from(body, 'utf8').subarray(0, 102400)).digest('hex') : '';
  const canonical = `${method.toUpperCase()}\napplication/json\napplication/json\n${bodyLen}\n${ts}\n${bodyHash}\n${canonicalUrl}`;
  const sig = `${ts}|2|${crypto.createHmac('md5', MB_SECRET).update(canonical).digest('base64')}`;
  const rand = Math.floor(Math.random() * 1000);
  const stamp = `${Math.floor(ts / 1000)}${String(ts % 1000).padStart(3, '0')}000${rand}`;
  const buildTag = `${stamp}.${crypto.createHash('md5').update(`${MB_CERT}${MB_SALT}${stamp}`).digest('hex')}`;
  const ci = JSON.stringify({
    package_name: 'com.community.oneroom', version_name: '4.0.01.0813.03', version_code: 50020119,
    os: 'android', os_version: '13', install_ch: 'ps', device_id: devId, install_store: 'ps',
    gaid, brand: 'Redmi', model: '23078RKD5C', system_language: 'en', net: 'NETWORK_WIFI',
    region: 'US', timezone: 'Europe/Paris', sp_code: '40401', 'X-Play-Mode': '2', 'X-Client-Build': buildTag,
  });
  const h = {
    'User-Agent': MB_UA, Accept: 'application/json', 'Content-Type': 'application/json',
    'x-client-token': clientToken, 'x-tr-signature': sig, 'x-client-build': buildTag,
    'x-client-info': ci, 'x-client-status': '0', 'x-forwarded-for': spoofIp,
  };
  if (token) h.Authorization = `Bearer ${token}`;
  return h;
}

async function getToken(force = false) {
  if (!force && cachedToken && tokenExp > Date.now()) return cachedToken;
  if (force) {
    devId = crypto.randomBytes(16).toString('hex');
    gaid = crypto.randomUUID();
    spoofIp = `103.241.${Math.floor(Math.random() * 250) + 1}.${Math.floor(Math.random() * 250) + 1}`;
  }
  for (const host of MB_HOSTS.slice(0, 2)) {
    try {
      const url = `${host}/wefeed-mobile-bff/user-api/visitor-login`;
      const out = await requestWithRotatingProxies(url, 'POST', mbHeaders('POST', url, '{}'), '{}');
      if (out.status === 200) {
        const dec = JSON.parse(out.text);
        const tok = dec?.data?.token || dec?.token;
        if (tok) {
          cachedToken = tok;
          tokenExp = Date.now() + 2 * 3600 * 1000;
          return tok;
        }
      }
    } catch {}
  }
  return cachedToken;
}

async function mbRequest(method, pathAndQuery, body = null) {
  let tok = await getToken(false);
  const url = `${MB_HOSTS[0]}${pathAndQuery}`;
  try {
    let out = await requestWithRotatingProxies(url, method, mbHeaders(method, url, body, tok), body);
    if (out.status === 401 || out.status === 403 || out.status === 441) {
      tok = await getToken(true);
      out = await requestWithRotatingProxies(url, method, mbHeaders(method, url, body, tok), body);
    }
    if (out.status >= 200 && out.status < 300) {
      const dec = JSON.parse(out.text);
      if (dec && typeof dec === 'object') return dec;
    }
  } catch {}
  return {};
}

function isArabic(s) {
  const low = String(s || '').toLowerCase();
  return low.includes('arabic') || low.includes('عرب') || low.includes('مترجم') || low.includes('مدبلج');
}

function normalizeSub(rawName, rawCode) {
  const combined = `${rawCode || ''} ${rawName || ''}`.trim().toLowerCase();
  for (const [code, display, tokens] of SUBTITLE_MAP) {
    if ((rawCode || '').trim().toLowerCase() === code) return [code, display, true];
    for (const tok of tokens) if (combined.includes(tok)) return [code, display, true];
  }
  const clean = (rawName || rawCode || 'Other').trim();
  return [(rawCode || clean.slice(0, 3)).toLowerCase(), clean, false];
}

function collectCaption(cap, target) {
  const url = String(cap?.url || '').trim();
  if (!url || url.includes('aa348f2541d13ffe')) return;
  const size = Number(cap?.size || 0);
  if (size > 0 && size <= 50) return;
  const [code, display, isPriority] = normalizeSub(cap?.lanName || '', cap?.lan || '');
  const key = `${code}:${display}`;
  if (!target[key] || size > (target[key].size || 0)) {
    target[key] = {
      code,
      language: display,
      nativeName: code === 'ar' ? 'ترجمة عربية' : (cap?.lanName || display),
      priority: isPriority,
      size,
      url,
    };
  }
}

export async function handleCatalog(limit = 100) {
  const cached = cacheGet('catalog');
  if (cached) return cached.slice(0, limit);
  const pages = [
    '/wefeed-mobile-bff/tab-operating?page=1&tabId=0&version=',
    '/wefeed-mobile-bff/tab-operating?page=2&tabId=0&version=',
    '/wefeed-mobile-bff/tab-operating?page=1&tabId=2&version=',
    '/wefeed-mobile-bff/tab-operating?page=1&tabId=1&version=',
  ];
  const results = await Promise.all(pages.map((p) => mbRequest('GET', p)));
  const items = [];
  const seen = new Set();
  for (const res of results) {
    for (const g of res?.data?.items || res?.items || []) {
      const subs = [
        ...(g?.banner?.banners || []).map((b) => b?.subject).filter(Boolean),
        ...(g?.customData?.items || []).map((c) => c?.subject).filter(Boolean),
        ...(g?.subjects || []),
      ];
      for (const s of subs) {
        const stype = Number(s?.subjectType || 0);
        if (stype !== 1 && stype !== 2) continue;
        const title = String(s?.title || s?.name || '').trim();
        if (!title || ADULT_RE.test(title) || REGIONAL_SKIP_RE.test(title)) continue;
        const sid = String(s?.subjectId || s?.id || '');
        const cover = typeof s?.cover === 'object' ? (s?.cover?.url || '') : String(s?.cover || '');
        if (!sid || !cover || seen.has(sid)) continue;
        seen.add(sid);
        items.push({
          subjectId: sid, title, cover, subjectType: stype,
          mediaType: stype === 2 ? 'Series' : 'Movie',
          year: String(s?.releaseDate || s?.year || ''),
          genre: String(s?.genre || s?.genres || (stype === 2 ? 'Series' : 'Movie')),
          rating: String(s?.imdbRatingValue || s?.score || ''),
          isArabic: isArabic(title),
        });
        if (items.length >= 100) break;
      }
      if (items.length >= 100) break;
    }
  }
  if (items.length > 0) cacheSet('catalog', items, 15 * 60 * 1000);
  return items.slice(0, limit);
}

function fetchJsonSimple(url, timeoutMs = 4000) {
  return new Promise((resolve) => {
    const req = https.get(url, { timeout: timeoutMs, headers: { 'User-Agent': 'Mozilla/5.0' } }, (res) => {
      if (res.statusCode !== 200) { res.resume(); return resolve(null); }
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('error', () => resolve(null));
      res.on('end', () => {
        try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch { resolve(null); }
      });
    });
    req.on('timeout', () => { req.destroy(); resolve(null); });
    req.on('error', () => resolve(null));
  });
}

async function suggestCorrectedTitle(query) {
  const clean = query.trim();
  const [g1, g2, tmdb] = await Promise.all([
    fetchJsonSimple(`https://suggestqueries.google.com/complete/search?client=firefox&q=${encodeURIComponent(clean)}`),
    fetchJsonSimple(`https://suggestqueries.google.com/complete/search?client=firefox&q=${encodeURIComponent(`${clean} movie`)}`),
    fetchJsonSimple(`https://api.themoviedb.org/3/search/multi?api_key=498b29f7efdc400f8edc5cd67391a505&query=${encodeURIComponent(clean)}&include_adult=false`),
  ]);

  const candidates = [];
  const stripNoise = (s) => String(s || '')
    .replace(/\b(full\s+movie|movie|series|tv\s+show|tv\s+series|trailer|cast|download|watch\s+online|season\s+\d+|episode\s+\d+|20\d{2})\b/gi, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (Array.isArray(g2?.[1])) {
    for (const s of g2[1].slice(0, 3)) {
      const c = stripNoise(s);
      if (c && c.toLowerCase() !== clean.toLowerCase()) candidates.push(c);
    }
  }
  if (Array.isArray(g1?.[1])) {
    for (const s of g1[1].slice(0, 3)) {
      const c = stripNoise(s);
      if (c && c.toLowerCase() !== clean.toLowerCase()) candidates.push(c);
    }
  }
  if (Array.isArray(tmdb?.results)) {
    for (const r of tmdb.results.slice(0, 2)) {
      const t = String(r?.title || r?.name || '').trim();
      if (t && t.toLowerCase() !== clean.toLowerCase()) candidates.push(t);
    }
  }
  return candidates[0] || null;
}

async function runMbSearch(query, page = 1, perPage = 20) {
  const body = JSON.stringify({ keyword: query, page, perPage, subjectType: 0 });
  const res = await mbRequest('POST', '/wefeed-mobile-bff/subject-api/search/v2', body);
  const items = [];
  const seen = new Set();
  for (const cat of res?.data?.results || []) {
    for (const s of cat?.subjects || []) {
      const stype = Number(s?.subjectType || 0);
      if (stype !== 1 && stype !== 2) continue;
      const title = String(s?.title || s?.name || '').trim();
      if (!title || ADULT_RE.test(title)) continue;
      const sid = String(s?.subjectId || s?.id || '');
      if (!sid || seen.has(sid)) continue;
      seen.add(sid);
      const cover = typeof s?.cover === 'object' ? (s?.cover?.url || '') : String(s?.cover || '');
      items.push({
        subjectId: sid, title, cover, subjectType: stype,
        mediaType: stype === 2 ? 'Series' : 'Movie',
        year: String(s?.releaseDate || s?.year || ''),
        genre: String(s?.genre || s?.genres || (stype === 2 ? 'Series' : 'Movie')),
        rating: String(s?.imdbRatingValue || s?.score || ''),
        isArabic: isArabic(title),
      });
    }
  }
  return items;
}

export async function handleSearch(query, page = 1, perPage = 20) {
  if (!query || ADULT_RE.test(query)) return [];
  const cKey = `search:${query.toLowerCase()}:${page}:${perPage}`;
  const cached = cacheGet(cKey);
  if (cached) return cached;

  let items = await runMbSearch(query, page, perPage);

  // Smart typo correction: if user misspelled the movie/series name, auto-correct and re-search
  if (page === 1 && items.length < 2) {
    const corrected = await suggestCorrectedTitle(query);
    if (corrected && corrected.toLowerCase() !== query.toLowerCase()) {
      const fixedItems = await runMbSearch(corrected, 1, perPage);
      if (fixedItems.length > items.length) {
        items = fixedItems;
      }
    }
  }

  if (items.length > 0) cacheSet(cKey, items, 5 * 60 * 1000);
  return items;
}

export async function handleSeasons(subjectId) {
  const cKey = `seasons:${subjectId}`;
  const cached = cacheGet(cKey);
  if (cached) return cached;
  const res = await mbRequest('GET', `/wefeed-mobile-bff/subject-api/season-info?subjectId=${encodeURIComponent(subjectId)}`);
  const raw = res?.data?.seasons || [];
  const seasons = [];
  for (const s of raw) {
    const seNum = Number(s?.se || 1);
    let episodes = [];
    if (Array.isArray(s?.episodeNumbers) && s.episodeNumbers.length) {
      episodes = s.episodeNumbers.map(Number).filter(Boolean);
    } else if (typeof s?.allEp === 'string' && s.allEp) {
      episodes = s.allEp.split(',').map((x) => Number(x.trim())).filter(Boolean);
    } else if (Number(s?.maxEp || 0) > 0) {
      episodes = Array.from({ length: Number(s.maxEp) }, (_, i) => i + 1);
    }
    const resolutions = [...new Set((s?.resolutions || []).map((r) => Number(r?.resolution || 0)).filter(Boolean))].sort((a, b) => b - a);
    if (episodes.length) seasons.push({ season: seNum, episodes, episodeCount: episodes.length, resolutions });
  }
  seasons.sort((a, b) => a.season - b.season);
  const out = { subjectId, seasons };
  if (seasons.length > 0) cacheSet(cKey, out, 15 * 60 * 1000);
  return out;
}

export async function handleVersions(subjectId) {
  const cKey = `versions:${subjectId}`;
  const cached = cacheGet(cKey);
  if (cached) return cached;
  const res = await mbRequest('GET', `/wefeed-mobile-bff/subject-api/get?subjectId=${encodeURIComponent(subjectId)}`);
  const sub = res?.data?.subject || res?.data || {};
  const dubs = Array.isArray(sub?.dubs) ? sub.dubs : [];
  const versions = [];
  const seen = new Set();
  for (const d of dubs) {
    const sid = String(d?.subjectId || d?.id || '');
    const rawLabel = String(d?.lanName || d?.name || 'Original').trim() || 'Original';
    if (!sid || seen.has(sid)) continue;
    seen.add(sid);
    const ar = isArabic(rawLabel);
    const label = ar
      ? (/dub|مدبلج/i.test(rawLabel) ? 'دبلجة عربية' : 'ترجمة عربية')
      : rawLabel;
    versions.push({
      subjectId: sid,
      label,
      isCurrent: sid === String(subjectId),
      isArabic: ar,
    });
  }
  versions.sort((a, b) => (b.isArabic - a.isArabic) || (b.isCurrent - a.isCurrent) || a.label.localeCompare(b.label));
  if (versions.length > 0) cacheSet(cKey, versions, 30 * 60 * 1000);
  return versions;
}

export async function handleDownloads(subjectId, se = 0, ep = 0) {
  const cKey = `dl:${subjectId}:${se}:${ep}`;
  const cached = cacheGet(cKey);
  if (cached) return cached;

  const v2Path = `/wefeed-mobile-bff/subject-api/resource/v2?subjectId=${encodeURIComponent(subjectId)}&page=1&perPage=20&all=0&startPosition=1&endPosition=1&pagerMode=2&resolution=0&se=${se}&epFrom=${ep}&epTo=${ep}&isVip=true`;
  const v1Path = (se > 0 || ep > 0)
    ? `/wefeed-mobile-bff/subject-api/resource?subjectId=${encodeURIComponent(subjectId)}&se=${se}&ep=${ep}&page=1&perPage=20`
    : `/wefeed-mobile-bff/subject-api/resource?subjectId=${encodeURIComponent(subjectId)}&page=1&perPage=20`;

  // Run resource/v2, resource (v1), and versions (dubs/languages) ALL in parallel!
  const [v2, v1, versions] = await Promise.all([
    mbRequest('GET', v2Path),
    mbRequest('GET', v1Path),
    handleVersions(subjectId),
  ]);
  const items = [...(v2?.data?.list || []), ...(v1?.data?.list || [])];

  const downloads = [];
  const subMap = {};
  const seenUrls = new Set();
  const resIds = [];
  const needPos = new Map();

  for (const r of items) {
    const rSe = Number(r?.se || 0);
    const rEp = Number(r?.ep ?? r?.episode ?? 0);
    if ((se > 0 || ep > 0) && (rSe !== se || rEp !== ep)) continue;

    const resolution = Number(r?.resolution || 0);
    const quality = resolution > 0 ? `${resolution}p` : 'MP4';
    const size = r?.size ?? null;
    const format = String(r?.codecName || 'MP4').toUpperCase();
    const link = String(r?.resourceLink || r?.url || '').trim();
    const resId = String(r?.resourceId || r?.id || '');
    if (resId) resIds.push(resId);

    if ((!link || link.toLowerCase().includes('/notice.mp4')) && resId && !needPos.has(resId)) {
      needPos.set(resId, {
        resolution, quality, size, format,
        path: `/wefeed-mobile-bff/subject-api/resource-position/v2?subjectId=${encodeURIComponent(subjectId)}&resourceId=${encodeURIComponent(resId)}&failUrl=${encodeURIComponent(link)}&failCode=404&resourceNum=0&isVip=true`,
      });
    } else if (link && !link.toLowerCase().includes('/notice.mp4') && !seenUrls.has(link)) {
      seenUrls.add(link);
      downloads.push({ quality, resolution, size, format, server: 'Server 1', url: link });
    }
    for (const cap of r?.extCaptions || []) collectCaption(cap, subMap);
  }

  // Resolve all /notice.mp4 items + ext-captions (up to 2 resource IDs) in parallel
  const tasks = [];
  for (const [, meta] of [...needPos.entries()].slice(0, 6)) {
    tasks.push(
      mbRequest('GET', meta.path).then((resp) => {
        const cand = String(resp?.data?.list?.[0]?.resourceLink || resp?.data?.list?.[0]?.url || '').trim();
        if (cand && !cand.toLowerCase().includes('/notice.mp4') && !seenUrls.has(cand)) {
          seenUrls.add(cand);
          downloads.push({
            quality: meta.quality, resolution: meta.resolution,
            size: meta.size || resp?.data?.list?.[0]?.size || null,
            format: meta.format, server: 'Server 1', url: cand,
          });
        }
      }),
    );
  }
  const uniqResIds = [...new Set(resIds)];
  if (Object.keys(subMap).length === 0 && uniqResIds.length > 0) {
    for (const rid of uniqResIds.slice(0, 2)) {
      tasks.push(
        mbRequest('GET', `/wefeed-mobile-bff/subject-api/get-ext-captions?subjectId=${encodeURIComponent(subjectId)}&resourceId=${encodeURIComponent(rid)}`).then((resp) => {
          for (const cap of resp?.data?.extCaptions || []) collectCaption(cap, subMap);
        }),
      );
    }
  }
  if (tasks.length > 0) await Promise.all(tasks);

  downloads.sort((a, b) => (b.resolution - a.resolution) || (Number(b.size || 0) - Number(a.size || 0)));
  const prio = Object.fromEntries(SUBTITLE_MAP.map((e, i) => [e[0], i]));
  const subtitles = Object.values(subMap).sort((a, b) => ((prio[a.code] ?? 99) - (prio[b.code] ?? 99)) || a.language.localeCompare(b.language));

  const out = { subjectId, season: se, episode: ep, versions, downloads, subtitles };
  if (downloads.length > 0) cacheSet(cKey, out, 15 * 60 * 1000);
  return out;
}

export function handleProxyDownload(req, res, urlObj) {
  const targetUrl = String(urlObj.searchParams.get('url') || '').trim().replace(/ /g, '%20');
  const filenameParam = String(urlObj.searchParams.get('filename') || 'video.mp4');
  const kind = String(urlObj.searchParams.get('kind') || 'video');
  if (!/^https?:\/\//i.test(targetUrl)) return res.status(400).json({ code: 400, message: 'Invalid URL' });

  let parsed;
  try { parsed = new URL(targetUrl); } catch { return res.status(400).json({ code: 400, message: 'Invalid URL' }); }
  const host = parsed.hostname.toLowerCase();
  const allowed = ALLOWED_PROXY_HOSTS.some((h) => host === h || host.endsWith(`.${h}`));
  if (!allowed) return res.status(403).json({ code: 403, message: 'Host not allowed' });

  let cleanName = filenameParam.replace(/[\\/:*?"<>|\r\n]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120) || 'video';
  if (!/\.[a-z0-9]{2,4}$/i.test(cleanName)) cleanName += kind === 'subtitle' ? '.srt' : '.mp4';

  const isMbHost = host.endsWith('aoneroom.com') || host.endsWith('hakunaymatata.com') || host.endsWith('inmoviebox.com');
  const headers = {
    'User-Agent': isMbHost ? MB_UA : 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
    Accept: '*/*',
  };
  if (req.headers.range) headers.Range = req.headers.range;

  const upReq = https.get(targetUrl, { headers, timeout: 15000 }, (upRes) => {
    if (upRes.statusCode >= 300 && upRes.statusCode < 400 && upRes.headers.location) {
      upRes.resume();
      res.statusCode = 302;
      res.setHeader('Location', upRes.headers.location);
      return res.end();
    }
    res.statusCode = upRes.statusCode || 200;
    for (const h of ['content-type', 'content-length', 'content-range', 'accept-ranges']) {
      if (upRes.headers[h]) res.setHeader(h, upRes.headers[h]);
    }
    res.setHeader('Content-Disposition', `attachment; filename="${cleanName}"`);
    res.setHeader('Cache-Control', 'no-store');
    upRes.pipe(res);
  });
  upReq.on('error', () => {
    if (!res.headersSent) res.status(502).json({ code: 502, message: 'Upstream error' });
  });
  req.on('close', () => upReq.destroy());
}
