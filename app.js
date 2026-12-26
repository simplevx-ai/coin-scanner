/* 코인 스캐너 — 바이낸스·바이비트·OKX·게이트 코인 무기한 선물 분석 앱 (공부용, 자동 주문 없음)
 * 화면: 📊 스캐너 · 📈 차트(매물대) · 🧭 선물 지표 · 🌡️ 시장 · 🧮 청산가 계산기
 * 시세: 4개 거래소 공개 API(키 없음) + 공포·탐욕 지수(alternative.me) + 시가총액·도미넌스(CoinGecko)
 * 계산 파일: scan.js(스캐너 점수) · levels.js(매물대·지지/저항) · nq.js(일봉 장세 5가지 확인)
 */
'use strict';

const APP_VERSION = '1.8.4';

/* ───────── 저장(IndexedDB 키-값) ───────── */
const KV = (() => {
  let dbp = null;
  const open = () => dbp || (dbp = new Promise((res, rej) => { const r = indexedDB.open('coinscan', 1); r.onupgradeneeded = () => r.result.createObjectStore('kv'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); }));
  const tx = async (mode, fn) => { const d = await open(); return new Promise((res, rej) => { const t = d.transaction('kv', mode); const q = fn(t.objectStore('kv')); t.oncomplete = () => res(q && q.result); t.onerror = () => rej(t.error); }); };
  return {
    get: async (k, def) => { const v = await tx('readonly', (s) => s.get(k)); return v === undefined ? def : v; },
    set: (k, v) => tx('readwrite', (s) => s.put(v, k)),
    // 오래된 봉 저장분 지우기(코인이 많아 쌓이지 않게)
    prune: (prefix, maxAge) => tx('readwrite', (s) => { const now = Date.now(), q = s.openCursor(); q.onsuccess = () => { const cur = q.result; if (!cur) return; const v = cur.value; if (typeof cur.key === 'string' && cur.key.startsWith(prefix) && (!v || !v.at || now - v.at > maxAge)) cur.delete(); cur.continue(); }; return null; }),
  };
})();

/* ───────── 도우미 ───────── */
const $ = (s, el = document) => el.querySelector(s);
const view = () => $('#view');
// 화면마다 표를 하나 받고, 다른 화면이 시작되면 그 표는 무효 → 늦게 끝난 화면은 그리지 않음
let viewGen = 0;
const takeView = () => { const g = ++viewGen; return () => g === viewGen; };
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pct = (x, d = 2) => (x == null || !Number.isFinite(x) ? '-' : `${x > 0 ? '+' : ''}${x.toFixed(d)}%`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function toast(msg) { const t = $('#toast'); t.textContent = msg; t.classList.add('on'); clearTimeout(toast.h); toast.h = setTimeout(() => t.classList.remove('on'), 2600); }
function setTitle(t, back) { $('#title').textContent = t; $('#backBtn').hidden = !back; }
// 코인 가격은 6만 달러부터 0.00001달러까지 → 크기에 맞춰 자릿수
const fmt = (p) => {
  if (p == null || !Number.isFinite(p)) return '-';
  const a = Math.abs(p);
  if (a >= 1000) return p.toFixed(1);
  if (a >= 10) return p.toFixed(2);
  if (a >= 1) return p.toFixed(3);
  if (a === 0) return '0';
  return p.toFixed(Math.min(12, 3 - Math.floor(Math.log10(a))));
};
const fmtQty = (q) => (!Number.isFinite(q) ? '-' : q >= 1000 ? Math.floor(q).toLocaleString('ko-KR') : q >= 1 ? q.toFixed(3) : q.toPrecision(4));
const money = (v) => (v == null || !Number.isFinite(v) ? '-' : v >= 1e12 ? (v / 1e12).toFixed(2) + '조 달러' : v >= 1e8 ? (v / 1e8).toFixed(v >= 1e10 ? 0 : 1) + '억 달러' : v >= 1e4 ? Math.round(v / 1e4).toLocaleString('ko-KR') + '만 달러' : Math.round(v) + '달러');
// 하루 안이면 시각만(24시간제), 그보다 멀면 날짜까지
const hm = (t) => (t - Date.now() < 86400e3 ? new Date(t).toLocaleTimeString('ko-KR', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }) : kTime(t));
const kTime = (t) => new Date(t).toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
async function pool(items, n, fn) { const out = []; let i = 0; await Promise.all(Array.from({ length: n }, async () => { while (i < items.length) { const k = i++; out[k] = await fn(items[k], k).catch((e) => ({ error: e.message })); } })); return out; }

/* ───────── 거래소 공개 시세(키 없음) ───────── */
const EX = { bn: '바이낸스', by: '바이비트', okx: 'OKX', gt: '게이트' };
const EXK = ['bn', 'by', 'okx', 'gt']; // 봉 데이터도 이 순서로(바이낸스 거래가 가장 많음)
async function getJ(url, name) {
  let r; try { r = await fetch(url); } catch { throw new Error(name + ' 시세를 받지 못했습니다(인터넷 확인)'); }
  if (r.status === 429) throw new Error(name + ': 요청이 너무 많아 잠시 막힘(429)');
  try { return await r.json(); } catch { throw new Error(name + ' 응답을 읽지 못했습니다'); }
}
const bnGet = async (p) => { const j = await getJ('https://fapi.binance.com' + p, '바이낸스'); if (j && j.code && j.msg) throw new Error('바이낸스: ' + j.msg); return j; };
const byGet = async (p) => { const j = await getJ('https://api.bybit.com' + p, '바이비트'); if (j.retCode !== 0) throw new Error('바이비트: ' + (j.retMsg || j.retCode)); return j.result; };
const okxGet = async (p) => { const j = await getJ('https://www.okx.com/api/v5' + p, 'OKX'); if (j.code !== '0') throw new Error('OKX: ' + (j.msg || j.code)); return j.data; };
const gtGet = async (p) => { const j = await getJ('https://api.gateio.ws/api/v4' + p, '게이트'); if (j && j.label && j.message) throw new Error('게이트: ' + j.message); return j; };
// OKX는 짧은 시간에 요청이 몰리면 막음(429) → 120ms 간격으로 줄 세우고, 막히면 잠깐 쉬었다 다시
let okxLast = 0;
async function okxQ(path) {
  for (let t = 0; t < 3; t++) {
    const wait = Math.max(0, okxLast + 120 - Date.now()); okxLast = Date.now() + wait; if (wait) await sleep(wait);
    try { return await okxGet(path); } catch (e) { if (!/Too Many|429/i.test(e.message) || t === 2) throw e; await sleep(800 * (t + 1)); }
  }
}

/* ───────── 알림 스크립트(가격 위치·선물 스캐너 앱과 같은 구글 Apps Script) ───────── */
async function relayOn() { const c = await KV.get('relay', {}); return !!(c.url && c.key); }
async function relay(action, extra) {
  const cfg = await KV.get('relay', {});
  if (!cfg.url || !cfg.key) throw new Error('청산가 화면 아래에서 알림 스크립트 주소와 앱 키를 먼저 넣어 주세요');
  let r; try { r = await fetch(cfg.url, { method: 'POST', body: JSON.stringify({ key: cfg.key, action, ...extra }) }); } catch { throw new Error('인터넷 연결이나 스크립트 주소를 확인하세요'); }
  let d; try { d = JSON.parse(await r.text()); } catch { throw new Error('스크립트 응답을 읽지 못했습니다(주소·배포 확인)'); }
  if (d.ok === false) throw new Error(d.error === 'denied' ? '앱 키가 스크립트의 APP_KEY와 다릅니다' : d.error || '오류');
  return d;
}

/* ───────── 코인 목록(4개 거래소, 하루 두 번 새로) ───────── */
// 스테이블코인과 금 연동 토큰(PAXG·XAUT)은 코인 스캐너에서 뺌
const STABLE = new Set(['USDC', 'FDUSD', 'TUSD', 'DAI', 'USDE', 'USD1', 'BUSD', 'PYUSD', 'RLUSD', 'USDP', 'USDD', 'EURI', 'EUR', 'USDS', 'PAXG', 'XAUT']);
// 바이낸스 코인 분류 → 스캐너 묶음
const GMAP = { 'Layer-1': 'l1', PoW: 'l1', Payment: 'l1', 'Layer-2': 'l2', Meme: 'meme', AI: 'ai', DeFi: 'defi', RWA: 'defi', Gaming: 'game', Metaverse: 'game', NFT: 'game', Infrastructure: 'infra', Storage: 'infra' };
const GNAME = { l1: '레이어1', l2: '레이어2', meme: '밈', ai: 'AI', defi: '디파이', game: '게임·NFT', infra: '인프라' };
const MAJOR = ['BTC', 'ETH', 'SOL', 'XRP', 'BNB', 'DOGE', 'ADA', 'TRX', 'LINK', 'AVAX', 'SUI', 'LTC', 'BCH', 'HYPE', 'TON', 'DOT'];
const KO = {
  BTC: '비트코인', ETH: '이더리움', SOL: '솔라나', XRP: '리플', BNB: 'BNB', DOGE: '도지코인', ADA: '에이다', TRX: '트론', LINK: '체인링크', AVAX: '아발란체', SUI: '수이', LTC: '라이트코인',
  BCH: '비트코인캐시', DOT: '폴카닷', TON: '톤코인', HYPE: '하이퍼리퀴드', PEPE: '페페', SHIB: '시바이누', XLM: '스텔라루멘', NEAR: '니어', APT: '앱토스', UNI: '유니스왑', AAVE: '에이브',
  ARB: '아비트럼', OP: '옵티미즘', ETC: '이더리움클래식', FIL: '파일코인', ATOM: '코스모스', ICP: '인터넷컴퓨터', WLD: '월드코인', TIA: '셀레스티아', SEI: '세이', INJ: '인젝티브', ENA: '에테나',
  ONDO: '온도', TAO: '비트텐서', FET: '페치AI', RENDER: '렌더', WIF: '도그위프햇', BONK: '봉크', FLOKI: '플로키', TRUMP: '오피셜트럼프', ZEC: '지캐시', XMR: '모네로', HBAR: '헤데라',
  ALGO: '알고랜드', VET: '비체인', SAND: '샌드박스', MANA: '디센트럴랜드', AXS: '엑시인피니티', IMX: '이뮤터블', LDO: '리도', CRV: '커브', PENDLE: '펜들', JUP: '주피터', PYTH: '피스',
  STX: '스택스', KAS: '카스파', POL: '폴리곤', ENS: '이더리움네임서비스', JTO: '지토', VIRTUAL: '버추얼', EIGEN: '아이겐레이어', STRK: '스타크넷', ZK: 'ZK싱크', MNT: '맨틀', XTZ: '테조스',
};
const coinName = (c, T) => KO[c] || ((T && T.t[c] && T.t[c].g) || []).map((g) => GNAME[g]).join('·');
// 작은 코인은 1000개 묶음 이름(1000PEPE, SHIB1000) → 코인 이름과 배수(가격은 1개 기준으로 맞춤)
function norm(raw) {
  let m = raw.match(/^(1M|1000+)([A-Z].*)$/); if (m) return { c: m[2], k: m[1] === '1M' ? 1e6 : +m[1] };
  m = raw.match(/^(.*[A-Z])(1000)$/); if (m) return { c: m[1], k: 1000 };
  return { c: raw, k: 1 };
}
async function universe() {
  const hit = await KV.get('uni', null);
  if (hit && Date.now() - hit.at < 12 * 3600e3 && Object.keys(hit.data).length > 50) return hit.data;
  const [b, y, o, g] = await Promise.allSettled([bnGet('/fapi/v1/exchangeInfo'), byGet('/v5/market/instruments-info?category=linear&limit=1000'), okxGet('/public/instruments?instType=SWAP'), gtGet('/futures/usdt/contracts')]);
  const U = {};
  const add = (raw, ex, sym, extra) => {
    if (!raw || !/^[A-Z0-9]+$/.test(raw)) return null;
    const n = norm(raw); if (STABLE.has(n.c)) return null;
    const u = U[n.c] || (U[n.c] = { g: [] }); if (u[ex]) return u;
    u[ex] = sym; u[ex + 'K'] = n.k; Object.assign(u, extra || {}); return u;
  };
  if (b.status === 'fulfilled' && b.value.symbols) b.value.symbols.filter((s) => s.contractType === 'PERPETUAL' && s.underlyingType === 'COIN' && s.quoteAsset === 'USDT' && s.status === 'TRADING').forEach((s) => { const u = add(s.baseAsset, 'bn', s.symbol); if (u) u.g = [...new Set((s.underlyingSubType || []).map((t) => GMAP[t]).filter(Boolean))]; });
  if (y.status === 'fulfilled') y.value.list.filter((s) => (!s.symbolType || s.symbolType === 'innovation') && s.status === 'Trading' && s.quoteCoin === 'USDT' && s.contractType === 'LinearPerpetual').forEach((s) => add(s.baseCoin, 'by', s.symbol));
  if (o.status === 'fulfilled') o.value.filter((s) => s.instCategory === '1' && s.settleCcy === 'USDT' && s.state === 'live' && /-USDT-SWAP$/.test(s.instId)).forEach((s) => add(s.instId.replace('-USDT-SWAP', ''), 'okx', s.instId));
  if (g.status === 'fulfilled' && Array.isArray(g.value)) g.value.filter((s) => !s.contract_type && s.status === 'trading' && !s.in_delisting && /_USDT$/.test(s.name)).forEach((s) => add(s.name.replace(/_USDT$/, ''), 'gt', s.name, { gtFi: +s.funding_interval || 28800 }));
  if (Object.keys(U).length < 50) throw new Error('거래소 코인 목록을 받지 못했습니다(인터넷 확인)');
  const full = [b, y, o, g].every((x) => x.status === 'fulfilled'); // 못 받은 거래소가 있으면 12시간이 아니라 10분 뒤 다시 받음
  KV.set('uni', { at: full ? Date.now() : Date.now() - 12 * 3600e3 + 10 * 60e3, data: U }).catch(() => {});
  return U;
}

/* ───────── 24시간 시세(1분마다 새로) ───────── */
async function tickers() {
  const hit = await KV.get('tk', null);
  if (hit && Date.now() - hit.at < 60e3) return hit.data;
  const U = await universe();
  const [b, y, o, g] = await Promise.allSettled([bnGet('/fapi/v1/ticker/24hr'), byGet('/v5/market/tickers?category=linear'), okxGet('/market/tickers?instType=SWAP'), gtGet('/futures/usdt/tickers')]);
  const idx = (ok, list, key) => { const m = {}; if (ok && Array.isArray(list)) list.forEach((x) => { m[x[key]] = x; }); return m; };
  const B = idx(b.status === 'fulfilled', b.value, 'symbol'), Y = idx(y.status === 'fulfilled', y.value && y.value.list, 'symbol');
  const O = idx(o.status === 'fulfilled', o.value, 'instId'), G = idx(g.status === 'fulfilled', g.value, 'contract');
  const out = {};
  for (const [c, u] of Object.entries(U)) {
    const r = {};
    if (u.bn && B[u.bn]) { const z = B[u.bn]; r.bn = { last: +z.lastPrice / u.bnK, chg: +z.priceChangePercent, vol: +z.quoteVolume, rg: +z.lowPrice ? (+z.highPrice / +z.lowPrice - 1) * 100 : null }; }
    if (u.by && Y[u.by]) { const w = Y[u.by], k = u.byK; r.by = { last: +w.lastPrice / k, chg: +w.price24hPcnt * 100, vol: +w.turnover24h, oiUsd: +w.openInterestValue, funding: w.fundingRate === '' ? null : +w.fundingRate, mark: +w.markPrice / k, index: +w.indexPrice / k, next: +w.nextFundingTime, fh: +w.fundingIntervalHour || null, rg: +w.lowPrice24h ? (+w.highPrice24h / +w.lowPrice24h - 1) * 100 : null }; }
    if (u.okx && O[u.okx]) { const x = O[u.okx], k = u.okxK; r.okx = { last: +x.last / k, chg: +x.open24h ? ((+x.last / +x.open24h) - 1) * 100 : 0, vol: +x.volCcy24h * +x.last, rg: +x.low24h ? (+x.high24h / +x.low24h - 1) * 100 : null }; }
    if (u.gt && G[u.gt]) { const x = G[u.gt], k = u.gtK; r.gt = { last: +x.last / k, chg: +x.change_percentage, vol: +x.volume_24h_quote, funding: x.funding_rate === '' ? null : +x.funding_rate, fh: (u.gtFi || 28800) / 3600, mark: +x.mark_price / k, index: +x.index_price / k, rg: +x.low_24h ? (+x.high_24h / +x.low_24h - 1) * 100 : null }; }
    let ex = EXK.filter((e) => r[e] && r[e].last > 0); if (!ex.length) continue;
    if (ex.length >= 2) {
      const ps = ex.map((e) => r[e].last).sort((p, q) => p - q), ref = r.bn && r.bn.last > 0 ? r.bn.last : ps[Math.floor(ps.length / 2)];
      ex = ex.filter((e) => { const ok = Math.abs(r[e].last / ref - 1) <= 0.25; if (!ok) delete r[e]; return ok; });
    }
    r.ex = ex; r.vol = ex.reduce((a, e) => a + (r[e].vol || 0), 0); r.px = r[ex[0]]; r.g = u.g;
    r.range = (ex.map((e) => r[e].rg).find((v) => v != null && Number.isFinite(v))) ?? null;
    out[c] = r;
  }
  if (!Object.keys(out).length) throw new Error('거래소 시세를 받지 못했습니다(인터넷 확인)'); // 빈 결과를 저장하면 1분 동안 빈 화면이 됨
  const data = { t: out, ok: { bn: !!Object.keys(B).length, by: !!Object.keys(Y).length, okx: !!Object.keys(O).length, gt: !!Object.keys(G).length }, at: Date.now() };
  KV.set('tk', { at: Date.now(), data }).catch(() => {});
  return data;
}
// 차트·선물 지표: 시세가 늦으면 빈 화면 대신 '받는 중'을 먼저 보여 줌
async function tickersWait(live) {
  const t = setTimeout(() => { if (live()) view().innerHTML = '<div class="card"><div class="muted">거래소 시세를 받는 중… (처음엔 10~20초)</div></div>'; }, 300);
  try { return await tickers(); } finally { clearTimeout(t); }
}
const byVol = (T) => Object.keys(T.t).sort((a, b) => T.t[b].vol - T.t[a].vol);
// 안정적으로 매매할 만한 코인만: 거래가 충분하고 하루 움직임이 지나치지 않은 것(검색·순위·스캐너 모두 이 기준)
const CALM = { vol: 5e7, chg: 15, range: 20, atr: 10 }; // atr: 일봉 ATR% — 10% 이상(초고변동)은 뺌
const calmWhy = (tk) => (!tk ? '시세 없음' : tk.vol < CALM.vol ? `거래 적음(24시간 ${money(tk.vol)})` : Math.abs(tk.px.chg) > CALM.chg ? `급등락(24시간 ${pct(tk.px.chg)})` : tk.range != null && tk.range > CALM.range ? `하루 고저 폭 ${tk.range.toFixed(0)}%` : '');
const isCalm = (tk) => !calmWhy(tk);
const calmList = (T) => byVol(T).filter((c) => isCalm(T.t[c]));

/* ───────── 봉(캔들) ───────── */
const TF = {
  '15m': { bn: '15m', by: '15', okx: '15m', gt: '15m', ms: 15 * 60e3, label: '15분봉', ttl: 2 * 60e3 },
  '30m': { bn: '30m', by: '30', okx: '30m', gt: '30m', ms: 30 * 60e3, label: '30분봉', ttl: 3 * 60e3 },
  '1H': { bn: '1h', by: '60', okx: '1H', gt: '1h', ms: 3600e3, label: '1시간봉', ttl: 5 * 60e3 },
  '4H': { bn: '4h', by: '240', okx: '4H', gt: '4h', ms: 4 * 3600e3, label: '4시간봉', ttl: 10 * 60e3 },
  '1D': { bn: '1d', by: 'D', okx: '1Dutc', gt: '1d', ms: 86400e3, label: '일봉', ttl: 30 * 60e3 },
};
// 바이비트 봉: 최신이 앞, 진행 중인 봉 포함 / 게이트 봉: 오래된 것부터, 초 단위, 진행 중인 봉 포함 → 끝난 봉만
const fromBybit = (rows, ms) => (rows || []).filter((k) => +k[0] + ms <= Date.now()).map((k) => ({ t: +k[0], o: +k[1], h: +k[2], l: +k[3], c: +k[4], v: +k[5] })).reverse();
const fromGate = (rows, ms) => (Array.isArray(rows) ? rows : []).filter((k) => +k.t * 1000 + ms <= Date.now()).map((k) => ({ t: +k.t * 1000, o: +k.o, h: +k.h, l: +k.l, c: +k.c, v: +k.v }));
async function candlesFrom(c, src, tf) {
  const key = `c:${src}:${c}:${tf}`, hit = await KV.get(key, null);
  if (hit && Date.now() - hit.at < TF[tf].ttl) return hit.data;
  const U = await universe(), u = U[c], f = TF[tf];
  if (!u || !u[src]) throw new Error(c + ': ' + EX[src] + '에 없음');
  let cs;
  if (src === 'bn') cs = SCAN.fromBinance(await bnGet(`/fapi/v1/klines?symbol=${u.bn}&interval=${f.bn}&limit=300`));
  else if (src === 'by') cs = fromBybit((await byGet(`/v5/market/kline?category=linear&symbol=${u.by}&interval=${f.by}&limit=300`)).list, f.ms);
  else if (src === 'okx') cs = SCAN.fromOkx(await okxQ(`/market/candles?instId=${u.okx}&bar=${f.okx}&limit=300`));
  else cs = fromGate(await gtGet(`/futures/usdt/candlesticks?contract=${u.gt}&interval=${f.gt}&limit=300`), f.ms);
  const k = u[src + 'K'] || 1;
  if (k !== 1) cs = cs.map((x) => ({ t: x.t, o: x.o / k, h: x.h / k, l: x.l / k, c: x.c / k, v: x.v * k }));
  if (cs.length) KV.set(key, { at: Date.now(), data: cs }).catch(() => {});
  return cs;
}
// 바이낸스 → 바이비트 → OKX → 게이트 순. 봉이 40개 미만이면 다음 거래소
async function candles(c, tf, T) {
  const t = T.t[c]; if (!t) throw new Error(c + ' 시세가 없습니다');
  let best = null;
  for (const src of t.ex) {
    try { const cs = await candlesFrom(c, src, tf); if (!best || cs.length > best.cs.length) best = { src, cs }; if (cs.length >= 40) return { src, cs }; } catch { /* 다음 거래소 */ }
  }
  if (!best) throw new Error(c + ' 봉 데이터를 받지 못했습니다');
  return best;
}
const dayStartUtc = () => Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), new Date().getUTCDate());

/* ───────── 미국장 시간(코인도 미국 증시 시간에 크게 움직임) ───────── */
function usSession(now) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', weekday: 'short', hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(now || new Date()).map((p) => [p.type, p.value]));
  const wd = parts.weekday, m = (+parts.hour % 24) * 60 + +parts.minute;
  const weekend = wd === 'Sat' || wd === 'Sun';
  let s;
  if (weekend) s = { t: '주말(미국 증시 휴장)', c: 'var(--muted)' };
  else if (m >= 9 * 60 + 30 && m < 16 * 60) s = { t: '미국 정규장 열림', c: 'var(--red)' };
  else if (m >= 4 * 60 && m < 9 * 60 + 30) s = { t: '미국 프리마켓', c: '#E8A317' };
  else if (m >= 16 * 60 && m < 20 * 60) s = { t: '미국 애프터마켓', c: '#E8A317' };
  else s = { t: '미국 증시 닫힘', c: 'var(--muted)' };
  s.ny = `${parts.hour}:${parts.minute} (${wd})`;
  return s;
}

/* ───────── 라우터 ───────── */
const routes = [
  [/^#?\/?$/, 'scan', () => viewScan()],
  [/^#\/c\/([A-Z0-9]+)$/, 'chart', (m) => viewChart(m[1])],
  [/^#\/f$/, 'fut', () => viewFut(null)],
  [/^#\/f\/([A-Z0-9]+)$/, 'fut', (m) => viewFut(m[1])],
  [/^#\/m$/, 'mkt', () => viewMarket()],
  [/^#\/t$/, 'calc', () => viewCalc()],
];
let renderGen = 0; // 화면이 바뀌면 늦게 끝난 이전 화면의 오류는 버림
const RETRY = '<div style="margin-top:8px"><button class="btn small" type="button" onclick="render()">다시 시도</button></div>'; // 못 받았을 때 붙이는 단추
async function render() {
  const gen = ++renderGen;
  const h = (location.hash || '#/').split('?')[0];
  for (const [re, tab, fn] of routes) {
    const m = h.match(re);
    if (m) { document.querySelectorAll('.tabs a').forEach((a) => a.classList.toggle('on', a.dataset.tab === tab)); try { await fn(m); } catch (e) { console.error(e); if (gen !== renderGen) return; view().innerHTML = `<div class="card errbox">오류: ${esc(e.message)}${RETRY}</div>`; } return; }
  }
  location.hash = '#/';
}
window.addEventListener('hashchange', () => { render(); window.scrollTo(0, 0); });
// 실시간: 화면에 보이는 가격 칸(data-lp)만 15초마다 바이낸스(안 되면 OKX) 한 번 요청으로 새로 바꿈(앞 요청이 아직이면 건너뜀)
let lpBusy = false;
setInterval(async () => { if (lpBusy) return; lpBusy = true; try { await lpTick(); } catch { /* 다음에 */ } finally { lpBusy = false; } }, 15e3);
async function lpTick() {
  const els = [...document.querySelectorAll('[data-lp]')];
  if (!els.length || document.visibilityState !== 'visible') return;
  const U = await universe().catch(() => null); if (!U) return;
  const P = {};
  try { const m = {}; (await bnGet('/fapi/v1/ticker/24hr')).forEach((z) => { m[z.symbol] = z; }); for (const [c, u] of Object.entries(U)) { const z = u.bn && m[u.bn]; if (z && +z.lastPrice) P[c] = [+z.lastPrice / u.bnK, +z.priceChangePercent]; } }
  catch { try { const m = {}; (await okxGet('/market/tickers?instType=SWAP')).forEach((x) => { m[x.instId] = x; }); for (const [c, u] of Object.entries(U)) { const x = u.okx && m[u.okx]; if (x && +x.last) P[c] = [+x.last / u.okxK, +x.open24h ? (+x.last / +x.open24h - 1) * 100 : 0]; } } catch { return; } }
  els.forEach((el) => {
    const v = P[el.dataset.lp]; if (!v) return;
    const [last, chg] = v, k = el.dataset.k;
    if (k !== 'p') el.className = chg > 0 ? 'up' : chg < 0 ? 'down' : '';
    el.textContent = k === 'p' ? fmt(last) : k === 'c' ? pct(chg) + (el.dataset.sfx || '') : `${fmt(last)} ${pct(chg)}`;
  });
}
$('#backBtn').addEventListener('click', () => (history.length > 1 ? history.back() : (location.hash = '#/')));
const DISC = '📘 정해진 조건으로 계산한 공부용 정보입니다. 매수·매도 추천이 아니며 <b>자동 주문은 하지 않습니다</b>. 코인 선물은 변동이 커서 레버리지를 쓰면 짧은 시간에 강제 청산되거나 손실이 원금보다 커질 수 있습니다.';
const scChip = (label, s) => `<span class="scchip s${Math.min(s, 4)}">${label} ${s}/5 ${SCAN.strength(s)}</span>`;
const tfSeg = (cur) => `<div class="seg" role="radiogroup" aria-label="봉 단위">${Object.entries(TF).map(([k, v]) => `<label><input type="radio" name="tf" value="${k}"${cur === k ? ' checked' : ''}><span>${v.label.replace('봉', '')}</span></label>`).join('')}</div>`;
// 코인 찾기 입력칸(목록에서 고르거나 이름 입력 → 이동)
const coinSearch = (T, id, ph) => `<input id="${id}" list="${id}L" placeholder="${ph}" autocomplete="off" autocapitalize="characters" style="width:auto;flex:1;min-width:130px;min-height:32px;padding:4px 10px;border-radius:999px"><datalist id="${id}L">${calmList(T).map((c) => `<option value="${c}">${esc(coinName(c, T))}</option>`).join('')}</datalist>`;
function bindSearch(id, T, go) {
  const el = $('#' + id); if (!el) return;
  const fire = () => { const v = el.value.trim().toUpperCase(); if (v && T.t[v]) { const why = calmWhy(T.t[v]); if (why) toast(`⚠️ ${v}: ${why} — 안정 기준 밖이라 목록에선 뺀 코인입니다`); go(v); } else if (v) toast(v + ': 4개 거래소 선물에 없는 코인입니다'); };
  el.addEventListener('change', fire); el.addEventListener('keydown', (e) => { if (e.key === 'Enter') fire(); });
}
// 펀딩비는 코인·거래소마다 1·4·8시간마다 정산 → 비교·평균은 8시간 기준으로 환산(그대로 섞으면 1시간 주기 코인이 8배 작게 보임)
const f8 = (rate, h) => (rate == null || !Number.isFinite(rate) ? null : rate * (8 / (h > 0 ? h : 8)));
const avgOf = (L) => { const v = L.filter((x) => x != null && Number.isFinite(x)); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : null; };
const fundOf = (tk) => avgOf([tk.by && f8(tk.by.funding, tk.by.fh), tk.gt && f8(tk.gt.funding, tk.gt.fh)]);
const fr = (x) => (x == null || !Number.isFinite(x) ? '-' : `${x > 0 ? '+' : ''}${(x * 100).toFixed(4)}%`);

/* ═════════ 📊 스캐너 ═════════ */
const SORTS = { up: '🔼 반등 포착', dn: '🔽 하락 전환 포착', strong: '⭐ 강한 신호', spike: '📢 거래량 급증', atr: '🌊 변동성' };
const HIGHER = { '15m': '1H', '30m': '4H', '1H': '4H', '4H': '1D', '1D': null };
const SETS = { top: '거래량 상위', major: '메이저', alt: '알트코인' };
async function viewScan() {
  const live = takeView();
  setTitle('📊 코인 스캐너');
  const prefs = await KV.get('scanPrefs', { set: 'top', tf: '1H', sort: 'up' }); if (!TF[prefs.tf]) prefs.tf = '1H'; if (!SETS[prefs.set]) prefs.set = 'top';
  if (!live()) return;
  view().innerHTML = `<div class="card warnlist" style="margin-top:0;font-size:13px">${DISC}</div>
    <div class="chips">${Object.entries(SETS).map(([k, v]) => `<button class="chip${prefs.set === k ? ' on' : ''}" data-set="${k}" type="button">${v}</button>`).join('')}</div>
    ${tfSeg(prefs.tf)}
    <div class="chips" style="margin-top:8px">${Object.entries(SORTS).map(([k, v]) => `<button class="chip${prefs.sort === k ? ' on' : ''}" data-sort="${k}" type="button">${v}</button>`).join('')}</div>
    <div id="mkt" class="card"><div class="muted">비트코인·이더리움 방향 계산 중…</div></div>
    <div id="list"><div class="card"><div class="muted">4개 거래소 시세를 받는 중… (처음엔 10~20초)</div></div></div>
    <div class="card"><details><summary><b>점수 기준</b></summary><div class="muted" style="font-size:13px;margin-top:6px">
      <b>🔼 반등 포착(0~5)</b>: RSI가 최근 40 이하에서 다시 오름 · MACD 히스토그램 음→양 또는 2봉 연속 개선 · 종가가 EMA5 위 · 거래량 1.3배 이상 양봉 · 직전 저점 지킴.<br>
      <b>🔽 하락 전환 포착(0~5)</b>: RSI가 최근 60 이상에서 다시 내림 · MACD 히스토그램 양→음 또는 2봉 연속 악화 · 종가가 EMA5 아래 · 거래량 1.3배 이상 음봉 · 고점이 낮아짐.<br>
      <b>📢 거래량 급증</b>: 마지막으로 끝난 봉의 거래량 ÷ 그 전 20봉 평균. 2배 이상이면 급증. 양봉·음봉과 함께 봐야 합니다.<br>
      <b>🌊 변동성</b>: 일봉 ATR(14)÷가격. 10%↑ 초고변동, 5~10% 고변동, 2~5% 중간, 2% 미만 낮음. 코인은 주식보다 변동성이 커서 대부분 '고변동' 이상으로 나옵니다.<br>
      <b>⭐ 강한 신호</b>: 기본 점수가 4 이상이고, 아래 5가지 확인 중 3가지 이상이 맞을 때만. 매수: 상위 봉(예: 1시간봉이면 4시간봉)도 반등 점수 3 이상 · 지지 가격 위 1 ATR 안 · VWAP 위 · 최근 3봉에 거래량 1.5배 이상 양봉 · RSI 강세 다이버전스. 매도는 그 반대.<br>
      <b>📍 매수(매도) 검토 가격대</b>: 현재가 아래(위) 1.5 ATR 안의 지지(저항) 주변, 근거 2개 이상 겹친 곳 우선. 무효(손절) 가격 = 가격대 밖 1 ATR, 1차 목표 = 가장 가까운 저항(지지).<br>
      <b>펀딩(8시간)</b>: 바이비트·게이트 펀딩비 평균. 코인마다 1·4·8시간마다 정산해서 8시간 기준으로 환산한 값입니다. +면 롱이 숏에게 냄(롱 쏠림), −면 반대. ±0.05% 넘으면 과열 표시.<br>
      <b>🛡️ 안정 기준</b>: 4개 거래소 24시간 거래 합계 5천만 달러 이상 · 24시간 등락 ±15% 이내 · 24시간 고저 폭 20% 이내 · 일봉 변동성(ATR) 10% 미만(초고변동 제외)인 코인만 봅니다. 급등락·거래가 적은 코인은 순위·검색 목록에서 뺍니다(스테이블코인·금 연동 토큰도 제외).<br><b>묶음</b>: 거래량 상위 = 안정 기준을 통과한 코인 중 거래가 많은 20개 · 메이저 = 비트코인·이더리움·솔라나·리플 등 대형 코인 · 알트코인 = 메이저를 뺀 거래량 상위 20개. 봉 데이터는 바이낸스 → 바이비트 → OKX → 게이트 순.</div></details></div>
    <div class="disc">바이낸스·바이비트·OKX·게이트 공개 시세 · 자동 주문 없음 · v${APP_VERSION}</div>`;
  view().querySelectorAll('[data-set]').forEach((b) => { b.onclick = async () => { prefs.set = b.dataset.set; await KV.set('scanPrefs', prefs); viewScan(); }; });
  view().querySelectorAll('[name=tf]').forEach((r) => { r.onchange = async () => { prefs.tf = r.value; await KV.set('scanPrefs', prefs); viewScan(); }; });
  view().querySelectorAll('[data-sort]').forEach((b) => { b.onclick = async () => { prefs.sort = b.dataset.sort; await KV.set('scanPrefs', prefs); view().querySelectorAll('[data-sort]').forEach((x) => x.classList.toggle('on', x === b)); if (typeof drawList === 'function') drawList(); }; });

  let T; try { T = await tickers(); } catch (e) { if (live()) { $('#list').innerHTML = `<div class="card errbox">${esc(e.message)}${RETRY}</div>`; $('#mkt').innerHTML = '<div class="muted">시장 방향: 시세를 받지 못해 계산하지 못했습니다.</div>'; } return; }
  if (!live()) return;
  const all = byVol(T);
  const calm = all.filter((c) => isCalm(T.t[c])), skipped = all.slice(0, 40).filter((c) => !isCalm(T.t[c]));
  const syms = prefs.set === 'major' ? MAJOR.filter((c) => T.t[c] && isCalm(T.t[c])) : prefs.set === 'alt' ? calm.filter((c) => !MAJOR.includes(c)).slice(0, 30) : calm.slice(0, 30);
  let done = 0;
  const R = await pool(syms, 6, async (s) => {
    const A = await candles(s, prefs.tf, T), a = SCAN.analyze(A.cs, { dayStart: dayStartUtc(), daily: prefs.tf === '1D' });
    const d = prefs.tf === '1D' ? a : SCAN.analyze((await candles(s, '1D', T)).cs, { daily: true });
    const htf = HIGHER[prefs.tf], hi = !htf ? null : htf === '1D' ? d : SCAN.analyze((await candles(s, htf, T)).cs, { dayStart: dayStartUtc() });
    let lv = null, bz = null, sz = null, st = null;
    if (!a.error) { lv = LV.levels(A.cs, a.atr); bz = LV.buyZone(lv, a); sz = LV.sellZone(lv, a); st = LV.strong(A.cs, a, hi && !hi.error ? hi : null, lv, SCAN.rsiSeries(A.cs.map((k) => k.c))); }
    done++; const el = $('#list .muted'); if (el && live()) el.textContent = `분석 중… ${done}/${syms.length}`;
    return { s, src: A.src, a, d: d && !d.error ? d : null, tk: T.t[s], hiTf: htf, bz, sz, st };
  });
  if (!live()) return;
  const ok = R.filter((x) => x && !x.error && x.a && !x.a.error);
  // 일봉 변동성(ATR)까지 너무 크면 뺌
  const hot = ok.filter((x) => x.d && x.d.atrPct >= CALM.atr), rows = ok.filter((x) => !hot.includes(x)).slice(0, 20); // 후보 30개 중 변동성 기준을 통과한 거래 많은 20개까지
  const skipNote = [...skipped.map((c) => `${c}(${calmWhy(T.t[c])})`), ...hot.map((x) => `${x.s}(일봉 변동성 ${x.d.atrPct.toFixed(1)}%)`)];
  var drawList = function () {
    if (!live()) return;
    const key = { up: (x) => x.a.upScore * 10 + (x.st ? x.st.nb : 0) - x.a.dnScore, dn: (x) => x.a.dnScore * 10 + (x.st ? x.st.ns : 0) - x.a.upScore, strong: (x) => (x.st ? Math.max(x.st.strongBuy ? x.st.nb : 0, x.st.strongSell ? x.st.ns : 0) : 0), spike: (x) => x.a.volRatio || 0, atr: (x) => (x.d && x.d.atrPct) || 0 }[prefs.sort] || ((x) => x.a.upScore);
    let L = rows.slice().sort((p, q) => key(q) - key(p));
    if (prefs.sort === 'strong') L = L.filter((x) => x.st && (x.st.strongBuy || x.st.strongSell));
    let head = '';
    if (prefs.sort === 'atr') {
      const by = (c) => L.filter((x) => x.d && SCAN.volClass(x.d.atrPct) === c).map((x) => x.s).join(', ') || '없음';
      head = `<div class="muted" style="font-size:13px;margin-bottom:8px">초고변동: ${by('초고변동')}<br>고변동: ${by('고변동')}<br>중간: ${by('중간')}<br>낮음(안정적): ${by('낮음')}</div>`;
    }
    if (prefs.sort === 'strong') head = `<div class="muted" style="font-size:13px;margin-bottom:8px">기본 점수 4 이상 + 추가 확인 5가지 중 3가지 이상인 코인만 보여 줍니다.${L.length ? '' : '<br><b>지금은 강한 신호가 없습니다.</b> 확인이 덜 된 신호는 반등·하락 전환 목록에서 보세요.'}</div>`;
    if (prefs.sort === 'spike') head = `<div class="muted" style="font-size:13px;margin-bottom:8px">2배 이상 급증: ${L.filter((x) => x.a.volRatio >= 2).map((x) => `${x.s} ${x.a.volRatio.toFixed(1)}배(${x.a.price >= x.a.open ? '양봉' : '음봉'})`).join(', ') || '없음'}</div>`;
    const failed = syms.length - ok.length;
    $('#list').innerHTML = `<div class="card"><h2>${SORTS[prefs.sort] || ''} <span class="muted">(${L.length}개 · ${TF[prefs.tf].label})</span></h2>${head}${L.map((x, i) => scanRow(x, i, prefs.sort, T)).join('') || (syms.length && !ok.length ? `<div class="muted">봉을 받지 못했습니다(인터넷 확인).${RETRY}</div>` : prefs.sort === 'strong' ? '' : '<div class="muted">코인이 없습니다.</div>')}${failed > 0 ? `<div class="muted" style="font-size:12px;margin-top:6px">봉이 부족하거나 받지 못한 코인 ${failed}개는 뺐습니다(새로 상장된 코인 등).</div>` : ''}${skipNote.length ? `<details style="margin-top:6px"><summary class="muted" style="font-size:12px">🚫 변동성이 크거나 거래가 적어 뺀 코인 ${skipNote.length}개</summary><div class="muted" style="font-size:12px;margin-top:4px">${skipNote.map(esc).join(' · ')}</div></details>` : ''}</div>`;
  };
  drawList();
  const mk = await pool(['BTC', 'ETH'], 2, async (s) => ({ s, d: SCAN.analyze((await candles(s, '1D', T)).cs, { daily: true }) }));
  if (!live()) return;
  const ses = usSession();
  $('#mkt').innerHTML = `<div class="row spread"><h2 style="margin:0">시장 방향 <span class="muted">(일봉)</span></h2><span style="color:${ses.c};font-weight:700;font-size:13px">${ses.t}</span></div>
    ${mk.map((x) => x.d && !x.d.error ? `<div style="font-size:14px;margin:4px 0"><b>${x.s}</b> ${fmt(x.d.price)} · RSI ${x.d.rsi.toFixed(1)} · <span class="${x.d.trend === 'up' ? 'up' : x.d.trend === 'down' ? 'down' : ''}">${esc(SCAN.dayTrend(x.d))}</span></div>` : '').join('')}
    <div class="muted" style="font-size:12px">${EXK.filter((e) => !T.ok[e]).map((e) => `⚠️ ${EX[e]} 시세 못 받음 · `).join('')}${kTime(Date.now())} · <a href="#/m">🌡️ 시장 분위기 자세히</a></div>`;
}
function zoneBox(z, kind) {
  if (!z) return '';
  const buy = kind === 'buy';
  return `<div class="zonebox ${buy ? 'zb' : 'zs'}"><b>📍 ${buy ? '매수(롱)' : '매도(숏)'} 검토 가격대 ${fmt(z.low)} ~ ${fmt(z.high)}</b> <span class="muted">(${z.inZone ? '지금 가격대 안' : '현재가 대비 ' + pct(z.dist)})</span>${z.star ? ' ★' : ''}<br><span style="font-size:12px">무효(손절) <b>${fmt(z.stop)}</b> · 목표 ${(z.targets || [z.target]).map((p, k) => `${k + 1}차 <b>${fmt(p)}</b>`).join(' · ')} · 1차 손익비 1:${z.rr > 0 ? z.rr.toFixed(1) : '-'} · 근거: ${z.basis.map(esc).join('·')}${z.rr < 1 ? '<br><span style="color:#B26B00">⚠️ 손익비 1 미만 — 목표가가 가까워 들어갈 만한 자리가 아닐 수 있음</span>' : ''}</span></div>`;
}
function scanRow(x, i, sort, T) {
  const a = x.a, d = x.d, tk = x.tk, px = tk.px, st = x.st, fd = fundOf(tk);
  const showBuy = a.upScore >= 3 || sort === 'up' || (st && st.strongBuy), showSell = a.dnScore >= 3 || sort === 'dn' || (st && st.strongSell);
  const badge = st && st.strongBuy ? `<span class="scchip sbuy">🟢 강한 매수 신호 · 확인 ${st.nb}/5</span>` : st && st.strongSell ? `<span class="scchip ssell">🔴 강한 매도 신호 · 확인 ${st.ns}/5</span>` : '';
  const warn = [d && d.atrJump >= 1.5 ? `⚠️ 변동성 확대(ATR ${d.atrJump.toFixed(1)}배)` : '', a.volRatio >= 2 ? `📢 거래량 ${a.volRatio.toFixed(1)}배(${a.price >= a.open ? '양봉' : '음봉'})` : '', fd != null && Math.abs(fd) >= 0.0005 ? `🔥 펀딩비 ${fr(fd)}(8시간 환산, ${fd > 0 ? '롱' : '숏'} 과열)` : ''].filter(Boolean).join(' · ');
  const ck = (L) => `<ul class="checks">${L.map((c) => `<li>${c.ok ? '✅' : '⬜'} ${esc(c.name)}</li>`).join('')}</ul>`;
  return `<details class="scrow"><summary>
      <div class="row spread"><span><b>${i + 1}. ${x.s}</b> <span class="muted" style="font-size:12px">${esc(coinName(x.s, T))}</span></span><span data-lp="${x.s}" class="${px.chg > 0 ? 'up' : px.chg < 0 ? 'down' : ''}" style="font-size:13px">${fmt(px.last)} ${pct(px.chg)}</span></div>
      <div class="row wrap" style="gap:4px;margin-top:4px">${scChip('🔼반등', a.upScore)}${scChip('🔽하락전환', a.dnScore)}<span class="scchip">거래량 ${a.volRatio != null ? a.volRatio.toFixed(1) + '배' : '-'}</span><span class="scchip">${SCAN.volClass(d && d.atrPct)} ${d && d.atrPct ? d.atrPct.toFixed(1) + '%' : ''}</span>${d ? `<span class="scchip ${d.trend === 'up' ? 'tup' : d.trend === 'down' ? 'tdn' : ''}">일봉 ${d.trend === 'up' ? '상승' : d.trend === 'down' ? '하락' : '횡보'}</span>` : ''}${fd != null ? `<span class="scchip">펀딩(8시간) ${fr(fd)}</span>` : ''}</div>
      ${warn ? `<div style="font-size:12px;margin-top:3px;color:#B26B00">${warn}</div>` : ''}
      ${badge ? `<div style="margin-top:4px">${badge}</div>` : ''}
      ${showBuy && x.bz && (sort !== 'dn') ? zoneBox(x.bz, 'buy') : ''}${showSell && x.sz && (sort === 'dn' || (st && st.strongSell)) ? zoneBox(x.sz, 'sell') : ''}</summary>
    <div class="grid2" style="font-size:13px;margin-top:8px">
      <div>RSI(14) <b>${a.rsi != null ? a.rsi.toFixed(1) : '-'}</b></div><div>MACD 히스토그램 <b>${a.hist != null ? fmt(a.hist) : '-'}</b></div>
      <div>ADX <b>${a.adx != null ? a.adx.toFixed(0) : '-'}</b></div><div>VWAP 대비 <b class="${a.vwapGap > 0 ? 'up' : 'down'}">${pct(a.vwapGap)}</b></div></div>
    ${d ? `<div class="muted" style="font-size:12px;margin-top:4px">일봉: ${esc(SCAN.dayTrend(d))} · RSI ${d.rsi.toFixed(1)} · 봉 ${EX[x.src]}</div>` : ''}
    <h4>🔼 반등 조건 ${a.upScore}/5</h4>${ck(a.up)}<h4>🔽 하락 전환 조건 ${a.dnScore}/5</h4>${ck(a.dn)}
    ${st ? `<h4>⭐ 강한 매수 확인 ${st.nb}/5 <span class="muted">(상위 봉 ${x.hiTf ? TF[x.hiTf].label : '없음'})</span></h4>${ck(st.buy)}<h4>⭐ 강한 매도 확인 ${st.ns}/5</h4>${ck(st.sell)}<div class="muted" style="font-size:12px">기본 점수 4 이상 + 확인 3가지 이상이면 '강한 신호'입니다.</div>` : ''}
    ${x.bz && !(showBuy && sort !== 'dn') ? zoneBox(x.bz, 'buy') : ''}${x.sz && !(showSell && (sort === 'dn' || (st && st.strongSell))) ? zoneBox(x.sz, 'sell') : ''}
    ${d && d.trend === 'down' && a.upScore >= 3 ? '<div class="warnlist" style="font-size:12px">일봉은 하락 추세입니다. 지금 반등 점수는 추세를 거스르는 단기 반등이라 실패할 가능성도 큽니다.</div>' : ''}
    ${d && d.trend === 'up' && a.dnScore >= 3 ? '<div class="warnlist" style="font-size:12px">일봉은 상승 추세입니다. 지금 하락 전환 점수는 눌림일 수도 있습니다.</div>' : ''}
    <div class="row wrap" style="gap:6px;margin-top:8px"><a class="btn small" href="#/c/${x.s}">📈 차트·매물대</a><a class="btn small" href="#/f/${x.s}">🧭 선물 지표</a></div>
  </details>`;
}

/* ═════════ 📈 차트·매물대 ═════════ */
const CHART_SYMS = ['BTC', 'ETH', 'SOL', 'XRP', 'BNB', 'DOGE'];
const CHART_CATS = { major: '🪙 메이저', alt: '📊 알트 상위', fav: '⭐ 내가 많이 본' };
function chartLists(T, views) {
  return { major: MAJOR.filter((c) => T.t[c]).slice(0, 12), alt: calmList(T).filter((c) => !MAJOR.includes(c)).slice(0, 12), fav: Object.keys(views || {}).filter((c) => T.t[c]).sort((a, b) => views[b] - views[a]).slice(0, 12) };
}
async function viewChart(sym) {
  const live = takeView();
  setTitle(`📈 ${sym} 차트·매물대`);
  const prefs = await KV.get('chartPrefs', { tf: '1H' }); if (!TF[prefs.tf]) prefs.tf = '1H';
  const T = await tickersWait(live);
  if (!live()) return;
  if (T.t[sym]) { KV.set('lastChart', sym).then(setChartTab).catch(() => {}); }
  const views = await KV.get('views', {}); if (T.t[sym]) { views[sym] = (views[sym] || 0) + 1; KV.set('views', views).catch(() => {}); }
  const CL = chartLists(T, views), saved = await KV.get('chartCat', null);
  let cat = saved && CL[saved] && CL[saved].includes(sym) ? saved : Object.keys(CL).find((c) => c !== 'fav' && CL[c].includes(sym)) || saved || 'major'; if (!CL[cat]) cat = 'major';
  if (!live()) return;
  if (!T.t[sym]) { view().innerHTML = `<div class="card errbox">${esc(sym)}: 4개 거래소 무기한 선물에 없는 코인입니다.</div><a class="btn" href="#/c/BTC">비트코인 차트로</a>`; return; }
  view().innerHTML = `<div class="chips" role="tablist" aria-label="코인 분류">${Object.entries(CHART_CATS).map(([k, v]) => `<button type="button" class="chip${k === cat ? ' on' : ''}" data-ccat="${k}">${v}</button>`).join('')}</div>
    <div class="chips" id="csyms">${CL[cat].map((s) => `<a class="chip${s === sym ? ' on' : ''}" href="#/c/${s}">${s}${KO[s] ? ' <span style="font-size:11px;opacity:.75">' + esc(KO[s]) + '</span>' : ''}</a>`).join('') || '<span class="muted" style="font-size:13px">아직 본 코인이 없습니다</span>'}${CL[cat].includes(sym) ? '' : `<span class="chip on">${esc(sym)}</span>`}</div>
    <div class="row" style="margin-bottom:8px">${coinSearch(T, 'csearch', '🔍 다른 코인 (예: PEPE)')}</div>
    ${tfSeg(prefs.tf)}
    <div class="card" style="margin-top:10px;padding:8px"><canvas id="cv" class="chart" style="height:340px" aria-label="캔들 차트와 매물대"></canvas>
      <div class="muted" style="font-size:11px;margin-top:4px">빨강 상승·파랑 하락 봉 · <span style="color:#E8A317">EMA20</span> · <span style="color:#8E5CF0">EMA50</span> · <span style="color:#1F9D63">VWAP(그날, UTC 0시부터)</span> · 오른쪽 막대: 매물대(최근 200봉) · <span style="color:#E8A317">━ POC</span> · ┅ 가치영역(VAH·VAL)</div></div>
    <div id="sum"><div class="card"><div class="muted">계산 중…</div></div></div><div id="cgc"></div><div id="xpa"></div><div id="xmtf"></div><div id="xliq"></div><div id="xwh"></div>`;
  cgCoinCard($('#cgc'), sym);
  bindSearch('csearch', T, (c) => { location.hash = '#/c/' + c; });
  // 분류를 누르면 그 분류의 첫 코인 차트로(지금 코인이 그 분류에 있으면 그대로)
  view().querySelectorAll('[data-ccat]').forEach((b) => { b.onclick = async () => { const c = b.dataset.ccat; await KV.set('chartCat', c); if (CL[c].includes(sym)) render(); else if (CL[c].length) location.hash = '#/c/' + CL[c][0]; else { view().querySelectorAll('[data-ccat]').forEach((x) => x.classList.toggle('on', x === b)); $('#csyms').innerHTML = '<span class="muted" style="font-size:13px">아직 본 코인이 없습니다. 차트를 열어 보면 여기 모입니다.</span>'; } }; });
  view().querySelectorAll('[name=tf]').forEach((r) => { r.onchange = async () => { prefs.tf = r.value; await KV.set('chartPrefs', prefs); render(); }; });
  let A; try { A = await candles(sym, prefs.tf, T); } catch (e) { if (live()) $('#sum').innerHTML = `<div class="card errbox">${esc(e.message)}${RETRY}</div>`; return; }
  if (!live()) return;
  const cs = A.cs, a = SCAN.analyze(cs, { dayStart: dayStartUtc(), daily: prefs.tf === '1D' });
  if (a.error) { $('#sum').innerHTML = `<div class="card errbox">${esc(a.error)} — 새로 상장된 코인이면 봉이 모자랄 수 있습니다. 더 짧은 봉(15분·30분)으로 보세요.</div>`; return; }
  const L = LV.levels(cs, a.atr), bz = LV.buyZone(L, a), sz = LV.sellZone(L, a);
  drawChart($('#cv'), cs, L.vp, a);
  const lvRow = (x, kind) => `<li><b class="${kind === 'res' ? 'up' : 'down'}">${fmt(x.p)}</b> <span class="muted">(${pct(x.dist)})</span> ${x.labels.map(esc).join(' · ')}${x.n >= 2 ? ' <b>★</b>' : ''}</li>`;
  const vp = L.vp, d = a, tk = T.t[sym], px = tk.px, fd = fundOf(tk);
  paCard($('#xpa'), { app: 'cs', kind: 'okx', sym, name: sym, last: px.last }).catch(() => {});
  mtfCard($('#xmtf'), [['15m', '15분'], ['1H', '1시간'], ['4H', '4시간'], ['1D', '일봉']], async (k) => (await candles(sym, k, T)).cs).catch(() => {});
  liqMapCard($('#xliq'), sym).catch(() => {}); whaleCard($('#xwh'), sym).catch(() => {});
  $('#sum').innerHTML = `<div class="card"><div class="row spread"><b style="font-size:18px">${sym} <span data-lp="${sym}" data-k="p">${fmt(px.last)}</span></b><span data-lp="${sym}" data-k="c" data-sfx=" (24시간)" class="${px.chg > 0 ? 'up' : 'down'}">${pct(px.chg)} (24시간)</span></div>
      <div class="row wrap" style="gap:4px;margin-top:6px">${scChip('🔼반등', a.upScore)}${scChip('🔽하락전환', a.dnScore)}<span class="scchip">RSI ${a.rsi.toFixed(1)}</span><span class="scchip">ATR ${a.atrPct.toFixed(2)}%</span><span class="scchip">거래량 ${a.volRatio ? a.volRatio.toFixed(1) : '-'}배</span>${fd != null ? `<span class="scchip">펀딩(8시간) ${fr(fd)}</span>` : ''}</div>
      ${calmWhy(tk) ? `<div class="warnlist" style="font-size:12px">⚠️ 안정 기준 밖 코인: ${esc(calmWhy(tk))}. 갑자기 크게 움직이거나 원하는 가격에 사고팔기 어려울 수 있습니다.</div>` : ""}<div class="muted" style="font-size:12px;margin-top:6px">${coinName(sym, T) ? esc(coinName(sym, T)) + ' · ' : ''}봉 ${EX[A.src]} ${TF[prefs.tf].label} ${cs.length}개 · 거래소 ${tk.ex.map((e) => EX[e]).join('·')}</div></div>
    <div class="card"><h2>🧱 매물대 <span class="muted">(최근 ${Math.min(200, cs.length)}봉 거래량 분포)</span></h2>
      ${vp ? `<div class="grid2" style="font-size:14px"><div>POC(매물 중심) <b>${fmt(vp.poc)}</b></div><div>가치영역 <b>${fmt(vp.val)}~${fmt(vp.vah)}</b></div></div>
      <div style="font-size:14px;margin-top:6px">현재 위치: <b>${esc(L.where)}</b>${L.inLvn ? ' · <span style="color:#B26B00">매물이 적은 빈 구간(빨리 움직이기 쉬움)</span>' : ''}</div>
      <div class="muted" style="font-size:12px;margin-top:6px">매물이 많이 쌓인 가격(HVN)은 멈추기 쉽고, 빈 구간(LVN)은 빨리 지나가기 쉽습니다. 가치영역 위에서 버티면 강세, 아래로 내려가면 약세로 봅니다.</div>` : '<div class="muted">계산할 봉이 부족합니다.</div>'}</div>
    <div class="card"><h2>지지·저항 <span class="muted">(★ 근거 2개 이상 겹침)</span></h2>
      <h4>⬆️ 위쪽 저항</h4><ul class="lvl">${L.res.map((x) => lvRow(x, 'res')).join('') || '<li class="muted">위쪽에 뚜렷한 저항 없음</li>'}</ul>
      <h4>⬇️ 아래쪽 지지</h4><ul class="lvl">${L.sup.map((x) => lvRow(x, 'sup')).join('') || '<li class="muted">아래쪽에 뚜렷한 지지 없음</li>'}</ul>
      ${zoneBox(bz, 'buy')}${zoneBox(sz, 'sell')}
      <div class="row wrap" style="gap:6px;margin-top:8px"><a class="btn small" id="toCalc" href="#/t">🧮 매수 검토 가격대로 청산가 계산</a><a class="btn small" href="#/f/${sym}">🧭 ${sym} 선물 지표</a></div></div>
    <div class="card"><h2>반등·하락 전환 조건 <span class="muted">(${TF[prefs.tf].label})</span></h2>
      <h4>🔼 반등 ${a.upScore}/5</h4><ul class="checks">${a.up.map((c) => `<li>${c.ok ? '✅' : '⬜'} ${esc(c.name)}</li>`).join('')}</ul>
      <h4>🔽 하락 전환 ${a.dnScore}/5</h4><ul class="checks">${a.dn.map((c) => `<li>${c.ok ? '✅' : '⬜'} ${esc(c.name)}</li>`).join('')}</ul>
      <div class="muted" style="font-size:12px">EMA5 ${fmt(d.ema5)} · EMA20 ${fmt(d.ema20)} · EMA50 ${fmt(d.ema50)}${d.ema200 ? ' · EMA200 ' + fmt(d.ema200) : ''} · VWAP ${fmt(d.vwap)} · ADX ${d.adx ? d.adx.toFixed(0) : '-'}</div></div>
    <div class="disc">${DISC}</div>`;
  $('#toCalc').onclick = async () => { await KV.set('calcPrefill', bz ? { sym, entry: (bz.low + bz.high) / 2, stop: bz.stop, rr: bz.rr > 0 ? +bz.rr.toFixed(1) : 2 } : { sym, entry: px.last, stop: px.last - 2 * a.atr }); };
}
function drawChart(cv, all, vp, a) {
  const dpr = window.devicePixelRatio || 1, W = cv.clientWidth, H = cv.clientHeight; cv.width = W * dpr; cv.height = H * dpr;
  const g = cv.getContext('2d'); g.scale(dpr, dpr);
  const css = getComputedStyle(document.documentElement), ink = css.getPropertyValue('--muted') || '#66708A';
  const cs = all.slice(-120), n = cs.length;
  const lo0 = Math.min(...cs.map((k) => k.l)), hi0 = Math.max(...cs.map((k) => k.h));
  const lo = vp ? Math.min(lo0, vp.val) : lo0, hi = vp ? Math.max(hi0, vp.vah) : hi0, pad = (hi - lo) * 0.04;
  // 오른쪽 가격 글자 자리: 작은 코인은 자릿수가 길어서 실제 글자 폭을 재서 정함
  g.font = '10px sans-serif';
  const LBL = Math.min(W * 0.32, Math.ceil(Math.max(...[lo, hi, cs[n - 1].c].map((p) => g.measureText(fmt(p)).width))) + 8);
  const vpW = Math.round(W * 0.18), plotW = W - vpW - LBL, volH = H * 0.16, priceH = H - volH - 14;
  const y = (p) => 6 + (1 - (p - (lo - pad)) / (hi - lo + 2 * pad)) * (priceH - 6);
  const bw = plotW / n, x = (i) => i * bw + bw / 2;
  const c = all.map((k) => k.c), ema = (len) => { const k = 2 / (len + 1); let e = c[0]; return c.map((v, i) => (e = i ? v * k + e * (1 - k) : v)); };
  const e20 = ema(20).slice(-n), e50 = ema(50).slice(-n);
  const ds = dayStartUtc(); let pv = 0, vv = 0; const vw = cs.map((k) => { if (k.t < ds && cs[cs.length - 1].t >= ds) return null; pv += ((k.h + k.l + k.c) / 3) * k.v; vv += k.v; return vv ? pv / vv : null; });
  g.font = '10px sans-serif'; g.fillStyle = ink; g.strokeStyle = 'rgba(128,128,128,.15)'; g.lineWidth = 1;
  for (let i = 0; i <= 4; i++) { const p = lo + ((hi - lo) * i) / 4, yy = y(p); g.beginPath(); g.moveTo(0, yy); g.lineTo(plotW, yy); g.stroke(); g.fillText(fmt(p), plotW + vpW + 2, yy + 3); }
  if (vp) {
    const mx = Math.max(...vp.bins);
    vp.bins.forEach((v, j) => {
      const p0 = vp.lo + vp.step * j, p1 = p0 + vp.step, y0 = y(p1), y1 = y(p0), w = (v / mx) * (vpW - 4);
      const inVA = p0 >= vp.val - 1e-12 && p1 <= vp.vah + 1e-12, isPoc = j === vp.pocIdx;
      g.fillStyle = isPoc ? 'rgba(232,163,23,.85)' : inVA ? 'rgba(91,146,240,.45)' : 'rgba(128,128,128,.28)';
      g.fillRect(plotW + vpW - w, y0 + 0.5, w, Math.max(1, y1 - y0 - 1));
      const upw = (vp.upBins[j] / mx) * (vpW - 4); g.fillStyle = 'rgba(214,69,69,.35)'; g.fillRect(plotW + vpW - w, y0 + 0.5, Math.min(upw, w), Math.max(1, y1 - y0 - 1));
    });
    const hl = (p, color, dash) => { g.strokeStyle = color; g.setLineDash(dash || []); g.lineWidth = 1.2; g.beginPath(); g.moveTo(0, y(p)); g.lineTo(plotW + vpW, y(p)); g.stroke(); g.setLineDash([]); };
    hl(vp.poc, 'rgba(232,163,23,.9)'); hl(vp.vah, 'rgba(91,146,240,.8)', [4, 3]); hl(vp.val, 'rgba(91,146,240,.8)', [4, 3]);
  }
  const vmax = Math.max(...cs.map((k) => k.v)) || 1;
  cs.forEach((k, i) => { g.fillStyle = k.c >= k.o ? 'rgba(214,69,69,.45)' : 'rgba(28,96,214,.45)'; const h = (k.v / vmax) * volH; g.fillRect(x(i) - bw * 0.35, H - h - 2, bw * 0.7, h); });
  cs.forEach((k, i) => {
    const col = k.c >= k.o ? '#D64545' : '#2F6FE0'; g.strokeStyle = col; g.fillStyle = col; g.lineWidth = 1;
    g.beginPath(); g.moveTo(x(i), y(k.h)); g.lineTo(x(i), y(k.l)); g.stroke();
    const top = y(Math.max(k.o, k.c)), bot = y(Math.min(k.o, k.c)); g.fillRect(x(i) - bw * 0.35, top, bw * 0.7, Math.max(1, bot - top));
  });
  const line = (arr, color) => { g.strokeStyle = color; g.lineWidth = 1.4; g.beginPath(); let s = false; arr.forEach((v, i) => { if (v == null) { s = false; return; } if (!s) { g.moveTo(x(i), y(v)); s = true; } else g.lineTo(x(i), y(v)); }); g.stroke(); };
  line(e20, '#E8A317'); line(e50, '#8E5CF0'); line(vw, '#1F9D63');
  const last = cs[n - 1].c; g.fillStyle = last >= cs[n - 1].o ? '#D64545' : '#2F6FE0'; g.fillRect(plotW + vpW, y(last) - 7, LBL, 14); g.fillStyle = '#fff'; g.fillText(fmt(last), plotW + vpW + 2, y(last) + 3);
}

/* ═════════ 🧭 선물 지표 ═════════ */
const FUT_SYMS = ['BTC', 'ETH', 'SOL', 'XRP', 'DOGE', 'BNB'];
// 여러 코인이 같이 쓰는 자료(바이낸스 펀딩·표시가 전체, OKX 미결제·표시가 전체) — 3분마다
async function futShared() {
  const hit = await KV.get('fsh', null);
  if (hit && Date.now() - hit.at < 3 * 60e3) return hit.data;
  const [p, oi, mk, fi] = await Promise.allSettled([bnGet('/fapi/v1/premiumIndex'), okxGet('/public/open-interest?instType=SWAP'), okxGet('/public/mark-price?instType=SWAP'), bnGet('/fapi/v1/fundingInfo')]);
  const data = { prem: {}, okOi: {}, okMark: {}, bnFh: {} };
  if (fi.status === 'fulfilled' && Array.isArray(fi.value)) fi.value.forEach((r) => { if (+r.fundingIntervalHours) data.bnFh[r.symbol] = +r.fundingIntervalHours; });
  if (p.status === 'fulfilled' && Array.isArray(p.value)) p.value.forEach((r) => { data.prem[r.symbol] = { mark: +r.markPrice, index: +r.indexPrice, f: r.lastFundingRate === '' ? null : +r.lastFundingRate, next: +r.nextFundingTime }; });
  if (oi.status === 'fulfilled') oi.value.forEach((r) => { data.okOi[r.instId] = +r.oiUsd; });
  if (mk.status === 'fulfilled') mk.value.forEach((r) => { data.okMark[r.instId] = +r.markPx; });
  if (Object.keys(data.prem).length || Object.keys(data.okOi).length) KV.set('fsh', { at: Date.now(), data }).catch(() => {}); // 못 받은 빈 자료는 저장하지 않음
  return data;
}
async function futCoin(c, T, U, sh) {
  const key = 'f:' + c, hit = await KV.get(key, null);
  if (hit && Date.now() - hit.at < 3 * 60e3) return hit.data;
  const u = U[c], tk = T.t[c], o = { c, px: tk.px, bn: null, by: null, okx: null, gt: null };
  const jobs = [];
  if (u.bn && tk.bn) {
    const s = u.bn, k = u.bnK, y = {}, p = sh.prem[s]; o.bn = y;
    if (p) { y.mark = p.mark / k; y.index = p.index / k; y.funding = p.f; y.next = p.next; y.fh = (sh.bnFh || {})[s] || 8; if (p.index) y.premium = ((p.mark / p.index) - 1) * 100; }
    jobs.push(bnGet(`/futures/data/openInterestHist?symbol=${s}&period=1h&limit=25`).then((h) => { if (h.length) { y.oiUsd = +h[h.length - 1].sumOpenInterestValue; const a0 = +h[0].sumOpenInterest, a1 = +h[h.length - 1].sumOpenInterest; y.oiChg = a0 ? ((a1 / a0) - 1) * 100 : null; } }).catch(() => {}));
    jobs.push(bnGet(`/futures/data/globalLongShortAccountRatio?symbol=${s}&period=1h&limit=1`).then((r) => { if (r.length) { y.ls = +r[0].longShortRatio; y.longPct = +r[0].longAccount * 100; } }).catch(() => {}));
    jobs.push(bnGet(`/futures/data/takerlongshortRatio?symbol=${s}&period=1h&limit=4`).then((r) => { if (r.length) { const b = r.reduce((a, z) => a + +z.buyVol, 0), sl = r.reduce((a, z) => a + +z.sellVol, 0); y.taker = sl ? b / sl : null; } }).catch(() => {}));
  }
  if (u.by && tk.by) {
    const s = u.by, t = tk.by, z = { oiUsd: t.oiUsd, funding: t.funding, next: t.next, mark: t.mark, index: t.index, fh: t.fh }; o.by = z;
    if (z.mark && z.index) z.premium = ((z.mark / z.index) - 1) * 100;
    jobs.push(byGet(`/v5/market/open-interest?category=linear&symbol=${s}&intervalTime=1h&limit=25`).then((r) => { const h = r.list; if (h.length > 1) { const a1 = +h[0].openInterest, a0 = +h[h.length - 1].openInterest; z.oiChg = a0 ? ((a1 / a0) - 1) * 100 : null; } }).catch(() => {}));
    jobs.push(byGet(`/v5/market/account-ratio?category=linear&symbol=${s}&period=1h&limit=1`).then((r) => { const L = r.list; if (L.length) { const bu = +L[0].buyRatio, se = +L[0].sellRatio; z.ls = se ? bu / se : null; z.longPct = bu * 100; } }).catch(() => {}));
  }
  if (u.okx && tk.okx) {
    const id = u.okx, k = u.okxK, x = { oiUsd: sh.okOi[id] || null, mark: sh.okMark[id] ? sh.okMark[id] / k : null }; o.okx = x;
    jobs.push((async () => {
      try { const f = (await okxQ(`/public/funding-rate?instId=${id}`))[0]; x.funding = +f.fundingRate; x.next = +f.fundingTime; if (+f.nextFundingTime > +f.fundingTime) x.fh = Math.round((+f.nextFundingTime - +f.fundingTime) / 3600e3); } catch { /* 없음 */ }
      try { const ix = (await okxQ(`/market/index-tickers?instId=${id.replace('-SWAP', '')}`))[0]; if (ix) x.index = +ix.idxPx / k; } catch { /* 없음 */ }
      if (x.mark && x.index) x.premium = ((x.mark / x.index) - 1) * 100;
    })());
  }
  if (u.gt && tk.gt) {
    const t = tk.gt, fi = (u.gtFi || 28800) * 1000, w = { funding: t.funding, mark: t.mark, index: t.index, next: Math.ceil(Date.now() / fi) * fi, fh: fi / 3600e3 }; o.gt = w;
    if (w.mark && w.index) w.premium = ((w.mark / w.index) - 1) * 100;
    jobs.push(gtGet(`/futures/usdt/contract_stats?contract=${u.gt}&interval=1h&limit=25`).then((r) => {
      const h = (Array.isArray(r) ? r : []).slice().sort((p, q) => p.time - q.time); if (!h.length) return;
      const L = h[h.length - 1], F = h[0];
      w.oiUsd = +L.open_interest_usd || null; w.oiChg = +F.open_interest ? ((+L.open_interest / +F.open_interest) - 1) * 100 : null;
      const lu = +L.long_users, su = +L.short_users; if (lu + su) { w.ls = su ? lu / su : null; w.longPct = (lu / (lu + su)) * 100; }
      const last4 = h.slice(-4), lt = last4.reduce((a, z) => a + (+z.long_taker_size || 0), 0), st = last4.reduce((a, z) => a + (+z.short_taker_size || 0), 0); w.taker = st ? lt / st : null;
      const d24 = h.slice(-24); w.liqL = d24.reduce((a, z) => a + (+z.long_liq_usd || 0), 0); w.liqS = d24.reduce((a, z) => a + (+z.short_liq_usd || 0), 0);
    }).catch(() => {}));
  }
  await Promise.all(jobs);
  if ([o.bn, o.by, o.gt].some((x) => x && (x.oiChg != null || x.ls != null)) || (o.okx && o.okx.funding != null)) KV.set(key, { at: Date.now(), data: o }).catch(() => {}); // 새로 받은 것이 하나라도 있을 때만 저장
  return o;
}
// 가격과 미결제(계약 수) 변화로 지금 무슨 일이 일어나는지
function oiRead(priceChg, oiChg) {
  if (priceChg == null || oiChg == null) return { k: 'na', s: '자료 부족', t: '판단 자료 부족', c: 'var(--muted)' };
  if (priceChg > 0.5 && oiChg > 2) return { k: 'newL', s: '새 롱 유입', t: '가격↑ 미결제↑ — 새 롱(매수) 유입, 상승에 힘이 있음', c: 'var(--red)' };
  if (priceChg > 0.5 && oiChg < -2) return { k: 'sc', s: '숏 커버링', t: '가격↑ 미결제↓ — 숏 커버링(숏이 되사서 정리·숏 청산)이 끌어올림, 새 매수가 없으면 오래 못 갈 수 있음', c: '#B26B00' };
  if (priceChg < -0.5 && oiChg > 2) return { k: 'newS', s: '새 숏 유입', t: '가격↓ 미결제↑ — 새 숏(매도) 유입, 하락에 힘이 있음', c: 'var(--blue)' };
  if (priceChg < -0.5 && oiChg < -2) return { k: 'lc', s: '롱 커버링', t: '가격↓ 미결제↓ — 롱 커버링(롱이 팔아서 정리·롱 청산) 하락, 매도가 지쳐 갈 수 있음', c: '#B26B00' };
  return { k: 'flat', s: '뚜렷하지 않음', t: '가격·미결제 변화가 작아 뚜렷하지 않음', c: 'var(--muted)' };
}
const oiPick = (o) => { const b = o.bn || {}, y = o.by || {}, g = o.gt || {}; return b.oiChg != null ? ['바이낸스', b.oiChg] : y.oiChg != null ? ['바이비트', y.oiChg] : g.oiChg != null ? ['게이트', g.oiChg] : ['', null]; };
// 청산·커버링 요약(코인 한 줄씩)
function covCard(L) {
  const line = (o) => {
    const rd = oiRead(o.px.chg, oiPick(o)[1]), g = o.gt || {}, tot = (g.liqL || 0) + (g.liqS || 0);
    const liq = g.liqL == null ? '' : tot <= 0 ? ' · 청산 거의 없음' : ` · 청산 롱 ${money(g.liqL)} / 숏 ${money(g.liqS)}${g.liqS > g.liqL * 1.5 ? ' <b class="up">숏이 더 털림</b>' : g.liqL > g.liqS * 1.5 ? ' <b class="down">롱이 더 털림</b>' : ''}`;
    return `<li><a href="#/f/${o.c}"><b>${o.c}</b></a> <span class="${o.px.chg > 0 ? 'up' : 'down'}">${pct(o.px.chg)}</span> · <b style="color:${rd.c}">${rd.s}</b> <span class="muted">(미결제 ${pct(oiPick(o)[1])})</span>${liq}</li>`;
  };
  return `<div class="card"><h2>💥 청산·커버링 요약 <span class="muted">(24시간)</span></h2><ul class="lvl" style="font-size:13px">${L.map(line).join('')}</ul>
    <div class="muted" style="font-size:12px;line-height:1.6"><b>숏 커버링</b>: 숏(하락 베팅)이 손실을 줄이려 되사거나 강제 청산되며 값이 오르는 것 — 가격↑ 미결제↓. 새 매수 없이 오른 것이라 힘이 빠지면 다시 내리기 쉽습니다.<br>
      <b>롱 커버링</b>: 롱(상승 베팅)이 팔아서 정리하거나 강제 청산되며 값이 내리는 것 — 가격↓ 미결제↓. 정리가 끝나 가면 하락이 멈추기도 합니다.<br>
      <b>청산</b>: 증거금이 모자라 거래소가 강제로 포지션을 닫는 것(게이트 기준 금액). 한쪽 청산이 몰리면 그 방향으로 연쇄적으로 크게 움직였다는 뜻이고, 크게 털린 뒤엔 방향이 바뀌기도 합니다.</div></div>`;
}
function futCard(o, T) {
  const b = o.bn || {}, y = o.by || {}, k = o.okx || {}, g = o.gt || {}, cols = [b, y, k, g];
  const oiSrc = oiPick(o);
  const rd = oiRead(o.px.chg, oiSrc[1]), funds = cols.map((q) => f8(q.funding, q.fh)).filter((f) => f != null && Number.isFinite(f));
  const fAvg = funds.length ? funds.reduce((a, v) => a + v, 0) / funds.length : null, fHot = funds.some((f) => Math.abs(f) >= 0.0005);
  const oiSum = cols.reduce((a, q) => a + (q.oiUsd || 0), 0), lsL = [b.ls, y.ls, g.ls].filter((v) => v != null && Number.isFinite(v)), lsWarn = lsL.some((v) => v >= 2.5 || v <= 0.6);
  const lsv = (q) => (q.ls != null && Number.isFinite(q.ls) ? `${q.ls.toFixed(2)} (롱 ${q.longPct.toFixed(0)}%)` : '-');
  const cell = (q, f) => `<td>${q === null ? '<span class="muted">없음</span>' : f(q)}</td>`;
  const row = (label, f) => `<tr><td>${label}</td>${[o.bn, o.by, o.okx, o.gt].map((q) => cell(q, f)).join('')}</tr>`;
  const liq = g.liqL != null ? `<div style="font-size:13px;margin-top:6px">💥 24시간 청산(게이트): 롱 <b class="down">${money(g.liqL)}</b> · 숏 <b class="up">${money(g.liqS)}</b>${g.liqL + g.liqS > 0 ? ` <span class="muted">(${g.liqL > g.liqS * 1.5 ? '롱이 더 많이 청산됨 — 하락에 롱이 털림' : g.liqS > g.liqL * 1.5 ? '숏이 더 많이 청산됨 — 상승에 숏이 털림' : '양쪽 비슷'})</span>` : ''}</div>` : '';
  return `<div class="card"><div class="row spread"><b style="font-size:16px">${o.c} <span class="muted" style="font-size:12px">${esc(coinName(o.c, T))}</span></b><span data-lp="${o.c}" class="${o.px.chg > 0 ? 'up' : 'down'}">${fmt(o.px.last)} ${pct(o.px.chg)}</span></div>
    <div style="font-size:13px;margin-top:6px;color:${rd.c}"><b>${esc(rd.t)}</b> <span class="muted">(${oiSrc[0] ? `${oiSrc[0]} 미결제 24시간 ${pct(oiSrc[1])}` : '미결제 변화 자료 없음'})</span></div>
    <div class="grid2" style="font-size:13px;margin-top:6px"><div>미결제 합계 <b>${oiSum ? money(oiSum) : '-'}</b></div><div>펀딩비 평균<span class="muted" style="font-size:11px">(8시간 환산)</span> <b class="${fAvg > 0 ? 'up' : fAvg < 0 ? 'down' : ''}">${fr(fAvg)}</b></div></div>
    <div class="tblwrap"><table class="md" style="margin-top:6px"><thead><tr><th></th><th>바이낸스</th><th>바이비트</th><th>OKX</th><th>게이트</th></tr></thead><tbody>
      ${row('미결제약정', (q) => (q.oiUsd ? money(q.oiUsd) : '-'))}
      ${row('펀딩비<br><span class="muted" style="font-size:11px">(정산 주기)</span>', (q) => fr(q.funding) + (q.fh ? ` <span class="muted">(${q.fh}시간)</span>` : ''))}
      ${row('괴리율', (q) => pct(q.premium, 3))}
      ${row('다음 정산', (q) => (q.next ? hm(q.next) : '-'))}
      ${row('미결제 24시간<br><span class="muted" style="font-size:11px">(계약 수)</span>', (q) => pct(q.oiChg))}
      ${row('롱/숏 계좌', (q) => lsv(q))}
      ${row('매수/매도(4시간)', (q) => (q.taker != null && Number.isFinite(q.taker) ? q.taker.toFixed(2) : '-'))}</tbody></table></div>
    ${liq}
    ${fHot || lsWarn ? `<div style="font-size:12px;margin-top:4px;color:#B26B00">${fHot ? '⚠️ 펀딩비가 커서 한쪽이 과열 ' : ''}${lsWarn ? `⚠️ 롱/숏 ${lsL.map((v) => v.toFixed(2)).join('·')}로 한쪽 쏠림` : ''}</div>` : ''}
    <div class="row wrap" style="gap:6px;margin-top:6px"><a class="btn small" href="#/c/${o.c}">📈 차트</a></div></div>`;
}
async function viewFut(one) {
  const live = takeView();
  setTitle(one ? `🧭 ${one} 선물 지표` : '🧭 선물 지표', !!one);
  const T = await tickersWait(live);
  if (!live()) return;
  if (one && !T.t[one]) { view().innerHTML = `<div class="card errbox">${esc(one)}: 4개 거래소 무기한 선물에 없는 코인입니다.</div>`; return; }
  const list = one ? [one] : FUT_SYMS.filter((c) => T.t[c]);
  view().innerHTML = `<div class="chips"><a class="chip${one ? '' : ' on'}" href="#/f">메이저 6개</a>${FUT_SYMS.map((c) => `<a class="chip${c === one ? ' on' : ''}" href="#/f/${c}">${c}</a>`).join('')}${one && !FUT_SYMS.includes(one) ? `<span class="chip on">${esc(one)}</span>` : ''}</div>
    <div class="row" style="margin-bottom:8px">${coinSearch(T, 'fsearch', '🔍 다른 코인 선물 지표')}</div>
    ${one ? '' : '<div id="fund" class="card"><div class="muted">펀딩비 순위 계산 중…</div></div>'}
    <div id="fut"><div class="card"><div class="muted">미결제약정·펀딩비·롱숏 비율·청산을 받는 중…</div></div></div>
    <div class="card"><details><summary><b>지표 읽는 법</b></summary><ul class="steps" style="font-size:13px;margin-top:6px">
      <li><b>미결제약정(OI)</b>: 아직 정리되지 않은 선물 계약의 총액. 가격과 함께 늘면 새 돈이 그 방향으로 들어오는 것, 줄면 기존 포지션이 정리되는 것. '미결제 24시간'은 달러 금액이 아니라 <b>계약 수(코인 개수)</b> 기준이라 가격이 올라 저절로 커지는 부분은 빠져 있습니다.</li>
      <li><b>펀딩비</b>: 선물값을 현물에 붙여 두려고 롱·숏이 서로 주고받는 돈(보통 8시간마다, 코인에 따라 4·1시간). +면 롱이 숏에게 냄(롱 쏠림), −면 반대. ±0.05% 넘으면 한쪽 과열로 봅니다. 코인마다 정산 주기가 달라서 <b>평균과 순위는 8시간 기준으로 환산</b>한 값입니다(1시간마다 0.01%면 8시간 기준 0.08%).</li>
      <li><b>괴리율</b>: 선물 표시가격이 현물 지수보다 얼마나 비싼지. +면 선물 쪽이 낙관적, −면 비관적.</li>
      <li><b>롱/숏 계좌 비율</b>(바이낸스·바이비트·게이트): 롱 계좌 수 ÷ 숏 계좌 수. 한쪽으로 크게 쏠리면 반대로 흔들릴 위험(쏠린 쪽 청산)이 큼.</li>
      <li><b>매수/매도 비율</b>(바이낸스·게이트, 최근 4시간): 시장가로 산 양 ÷ 판 양. 1보다 크면 사는 쪽이 더 급함.</li>
      <li><b>청산</b>(게이트, 최근 24시간): 강제로 정리된 포지션 금액. 롱 청산이 많으면 하락 중 롱이 털린 것, 숏 청산이 많으면 상승 중 숏이 털린 것. 크게 털린 뒤엔 방향이 바뀌기도 합니다.</li>
      <li>OKX의 롱숏 통계는 브라우저에서 막혀 있어 '-'로 나옵니다. '없음'은 그 거래소에 그 코인 선물이 없다는 뜻입니다.</li></ul></details></div>
    <div class="disc">${DISC}</div>`;
  bindSearch('fsearch', T, (c) => { location.hash = '#/f/' + c; });
  let U, sh; try { [U, sh] = await Promise.all([universe(), futShared()]); } catch (e) { if (live()) $('#fut').innerHTML = `<div class="card errbox">${esc(e.message)}${RETRY}</div>`; return; }
  if (!live()) return;
  if (!one) $('#fund').innerHTML = fundBoard(T, U, sh);
  const R = await pool(list, 3, (c) => futCoin(c, T, U, sh));
  if (!live()) return;
  const OK = R.filter((o) => o && !o.error);
  $('#fut').innerHTML = (OK.length ? covCard(OK) : '') + OK.map((o) => futCard(o, T)).join('') + `<div class="muted" style="font-size:12px;text-align:center">${kTime(Date.now())} 기준 · 3분마다 새로 받음</div>`;
}
// 거래 많은 60개 중 펀딩비가 가장 높은/낮은 코인(바이낸스·바이비트·게이트 평균)
function fundBoard(T, U, sh) {
  const rows = calmList(T).slice(0, 40).map((c) => {
    const tk = T.t[c], u = U[c] || {}, p = u.bn ? sh.prem[u.bn] : null;
    const f = avgOf([p && f8(p.f, (sh.bnFh || {})[u.bn] || 8), tk.by && f8(tk.by.funding, tk.by.fh), tk.gt && f8(tk.gt.funding, tk.gt.fh)]);
    return f != null ? { c, f, chg: tk.px.chg } : null;
  }).filter(Boolean);
  if (!rows.length) return '<div class="muted">펀딩비 자료가 없습니다.</div>';
  const hi = rows.slice().sort((a, b) => b.f - a.f).slice(0, 5), lo = rows.slice().sort((a, b) => a.f - b.f).slice(0, 5);
  const li = (x) => `<li><a href="#/f/${x.c}"><b>${x.c}</b></a> <b class="${x.f > 0 ? 'up' : 'down'}">${fr(x.f)}</b> <span class="muted">24시간 ${pct(x.chg)}</span></li>`;
  return `<h2>🔥 펀딩비 순위 <span class="muted">(안정 기준 코인, 8시간 기준 환산)</span></h2>
    <div class="grid2" style="font-size:13px"><div><b class="up">롱 쏠림(높은 순)</b><ul class="lvl">${hi.map(li).join('')}</ul></div><div><b class="down">숏 쏠림(낮은 순)</b><ul class="lvl">${lo.map(li).join('')}</ul></div></div>
    <div class="muted" style="font-size:12px">펀딩비가 크게 + 인 코인은 롱이 몰려 있어 갑자기 떨어지면 롱 청산이 연달아 나기 쉽고, 크게 − 인 코인은 반대로 숏 청산(급등)이 나기 쉽습니다.</div>`;
}

/* ═════════ 🌡️ 시장 분위기 ═════════ */
const FNG_KO = { 'Extreme Fear': '극단적 공포', Fear: '공포', Neutral: '중립', Greed: '탐욕', 'Extreme Greed': '극단적 탐욕' };
const fngColor = (v) => (v <= 25 ? '#2F6FE0' : v <= 45 ? '#5B92F0' : v < 55 ? 'var(--muted)' : v < 75 ? '#E07A45' : '#D64545');
async function cached(key, ttl, fn) { const hit = await KV.get(key, null); if (hit && Date.now() - hit.at < ttl) return hit.data; const data = await fn(); KV.set(key, { at: Date.now(), data }).catch(() => {}); return data; }
async function viewMarket() {
  const live = takeView();
  setTitle('🌡️ 시장 분위기');
  const ses = usSession();
  view().innerHTML = `<div id="xbnq"></div><div id="msum"></div><div id="xnews"></div><div id="xetf"></div><div id="xecon"></div><div id="xliqA"></div><div id="fng" class="card"><div class="muted">공포·탐욕 지수 받는 중…</div></div>
    <div id="cap" class="card"><div class="muted">전체 시가총액·도미넌스 받는 중…</div></div>
    <div id="reg"><div class="card"><div class="muted">비트코인·이더리움 장세 계산 중…</div></div></div>
    <div id="alt" class="card"><div class="muted">알트코인 흐름 계산 중…</div></div>
    <div id="cgTr" class="card"><div class="muted">🔥 지금 뜨는 코인 받는 중…</div></div>
    <div id="cgCat" class="card"><div class="muted">🗂️ 카테고리 흐름 받는 중…</div></div>
    <div class="card"><div class="row spread"><b>미국 증시</b><b style="color:${ses.c}">${ses.t}</b></div><div class="muted" style="font-size:12px;margin-top:4px">뉴욕 ${ses.ny} · 정규장 한국 23:30~06:00(서머타임엔 22:30~05:00). 코인은 24시간 거래되지만 미국 증시가 열리는 시간과 미국 경제 지표 발표 때 크게 움직이는 일이 많습니다.</div></div>
    <div class="card"><details><summary><b>읽는 법</b></summary><ul class="steps" style="font-size:13px;margin-top:6px">
      <li><b>공포·탐욕 지수</b>(0~100): 변동성·거래량·SNS·비트코인 비중 등을 합친 시장 심리. 25 이하 극단적 공포, 75 이상 극단적 탐욕. 극단 구간은 반대 방향으로 돌아서는 자리가 되기도 하지만, 그것만으로 사고팔 근거는 아닙니다.</li>
      <li><b>비트코인 도미넌스</b>: 전체 코인 시가총액 중 비트코인 비중. 오르면 돈이 비트코인으로 몰리는 것(알트 약세), 내리면 알트로 퍼지는 것.</li>
      <li><b>장세</b>: 일봉 5가지 확인(50일 평균 위, 20일>50일 평균, 50일 평균 오름, MACD>시그널, RSI 50 이상)을 +1/−1로 더해 +3 이상 상승장, −3 이하 하락장.</li></ul></details></div>
    <div class="disc">${DISC}<br>공포·탐욕 지수: alternative.me · 시가총액: CoinGecko</div>`;
  // 카드마다 따로(하나가 실패해도 나머지는 보임)
  BNQ.card($('#xbnq')).catch(() => {}); // 🧠 비트코인·나스닥 분석(평일 18시 갱신)
  coinSummary($('#msum'), live);
  newsCard($('#xnews')).catch(() => {}); etfCard($('#xetf')).catch(() => {}); econCard($('#xecon')).catch(() => {}); liqAlertCard($('#xliqA')).catch(() => {});
  cgMarketCards($('#cgTr'), $('#cgCat'), live);
  cached('fng', 30 * 60e3, async () => { const j = await getJ('https://api.alternative.me/fng/?limit=31', '공포·탐욕 지수'); if (!Array.isArray(j.data) || !j.data.length) throw new Error('공포·탐욕 지수: 잠시 뒤 다시'); return j.data.map((d) => ({ v: +d.value, c: d.value_classification, t: +d.timestamp * 1000 })); })
    .then((L) => { if (live()) $('#fng').innerHTML = fngCard(L); }).catch((e) => { if (live()) $('#fng').innerHTML = `<div class="errbox" style="margin-top:0">${esc(e.message)}</div>`; });
  cached('cg', 10 * 60e3, async () => { const j = await getJ('https://api.coingecko.com/api/v3/global', 'CoinGecko'); const d = j.data; if (!d) throw new Error('CoinGecko: 잠시 뒤 다시(요청 제한)'); return { cap: d.total_market_cap.usd, vol: d.total_volume.usd, chg: d.market_cap_change_percentage_24h_usd, btc: d.market_cap_percentage.btc, eth: d.market_cap_percentage.eth }; })
    .then((d) => { if (live()) $('#cap').innerHTML = `<h2>🌐 전체 코인 시장</h2><div class="grid2" style="font-size:14px"><div>시가총액 <b>${money(d.cap)}</b> <span class="${d.chg > 0 ? 'up' : 'down'}">${pct(d.chg)}</span></div><div>24시간 거래 <b>${money(d.vol)}</b></div><div>비트코인 도미넌스 <b>${d.btc.toFixed(1)}%</b></div><div>이더리움 비중 <b>${d.eth.toFixed(1)}%</b></div></div>`; })
    .catch((e) => { if (live()) $('#cap').innerHTML = `<div class="errbox" style="margin-top:0">${esc(e.message)}</div>`; });
  let T; try { T = await tickers(); } catch (e) { if (live()) { $('#reg').innerHTML = `<div class="card errbox">${esc(e.message)}${RETRY}</div>`; $('#alt').hidden = true; } return; }
  if (!live()) return;
  $('#alt').innerHTML = altCard(T);
  const R = await pool(['BTC', 'ETH'], 2, async (c) => { const A = await candles(c, '1D', T); return { c, rs: NQ.regimeSeries(A.cs).filter(Boolean), a: SCAN.analyze(A.cs, { daily: true }) }; });
  if (!live()) return;
  const ST = { up: { t: '상승장', c: 'var(--red)', i: '📈' }, down: { t: '하락장', c: 'var(--blue)', i: '📉' }, side: { t: '횡보', c: 'var(--muted)', i: '➖' } };
  $('#reg').innerHTML = R.map((x) => {
    if (!x || x.error || !x.rs.length) return `<div class="card errbox">${esc((x && x.c) || '')} 장세 계산 실패</div>`;
    const r = x.rs[x.rs.length - 1], p10 = x.rs[x.rs.length - 11], s = ST[r.state];
    return `<div class="card"><div class="row spread"><h2 style="margin:0">${x.c} 장세 <span class="muted">(일봉)</span></h2><b style="color:${s.c}">${s.i} ${s.t} (${r.score > 0 ? '+' : ''}${r.score})</b></div>
      <ul class="checks" style="margin-top:6px">${r.checks.map((k) => `<li>${k.ok ? '✅' : '⬜'} ${esc(k.name)}</li>`).join('')}</ul>
      <div class="muted" style="font-size:12px">10일 전: ${p10 ? `${ST[p10.state].t} (${p10.score > 0 ? '+' : ''}${p10.score})` : '-'} · ${esc(SCAN.dayTrend(x.a))}</div></div>`;
  }).join('');
}
function fngCard(L) {
  if (!L.length) return '<div class="muted">공포·탐욕 지수 자료가 없습니다.</div>';
  const now = L[0], ago = (n) => L[n] ? `${L[n].v} (${FNG_KO[L[n].c] || L[n].c})` : '-';
  const pts = L.slice().reverse(), W = 300, H = 60, xx = (i) => (i / Math.max(1, pts.length - 1)) * W, yy = (v) => H - (v / 100) * H;
  const svg = `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" style="width:100%;height:60px;display:block;margin-top:8px" aria-label="최근 30일 공포·탐욕 지수">
      <rect x="0" y="${yy(100)}" width="${W}" height="${yy(75) - yy(100)}" fill="rgba(214,69,69,.13)"/><rect x="0" y="${yy(25)}" width="${W}" height="${yy(0) - yy(25)}" fill="rgba(47,111,224,.16)"/>
      <polyline fill="none" stroke="${fngColor(now.v)}" stroke-width="2" vector-effect="non-scaling-stroke" points="${pts.map((p, i) => `${xx(i).toFixed(1)},${yy(p.v).toFixed(1)}`).join(' ')}"/></svg>`;
  return `<div class="row spread"><h2 style="margin:0">😨 공포·탐욕 지수</h2><span class="muted" style="font-size:12px">${kTime(now.t)}</span></div>
    <div style="font-size:34px;font-weight:800;color:${fngColor(now.v)};line-height:1.2;margin-top:4px">${now.v} <span style="font-size:18px">${esc(FNG_KO[now.c] || now.c)}</span></div>
    <div class="muted" style="font-size:13px">어제 ${ago(1)} · 1주 전 ${ago(7)} · 1달 전 ${ago(30)}</div>${svg}
    <div class="muted" style="font-size:11px;display:flex;justify-content:space-between"><span>30일 전</span><span>위 띠: 탐욕 75↑ · 아래 띠: 공포 25↓</span><span>오늘</span></div>`;
}
function altCard(T) {
  const btc = T.t.BTC, alts = calmList(T).filter((c) => c !== 'BTC').slice(0, 30).map((c) => ({ c, chg: T.t[c].px.chg }));
  const up = alts.filter((x) => x.chg > 0).length, beat = btc ? alts.filter((x) => x.chg > btc.px.chg).length : 0, avg = alts.reduce((a, x) => a + x.chg, 0) / (alts.length || 1);
  const liquid = calmList(T).map((c) => ({ c, chg: T.t[c].px.chg }));
  const gain = liquid.slice().sort((a, b) => b.chg - a.chg).slice(0, 5), lose = liquid.slice().sort((a, b) => a.chg - b.chg).slice(0, 5);
  const li = (x) => `<li><a href="#/c/${x.c}"><b>${x.c}</b></a> <span class="${x.chg > 0 ? 'up' : 'down'}">${pct(x.chg)}</span></li>`;
  const read = !btc ? '' : avg > btc.px.chg + 1 ? '알트가 비트코인보다 강함(돈이 알트로 퍼지는 중)' : avg < btc.px.chg - 1 ? '비트코인이 알트보다 강함(알트 약세)' : '알트와 비트코인이 비슷하게 움직임';
  return `<h2>🪙 알트코인 흐름 <span class="muted">(안정 기준 알트 최대 30개, 24시간)</span></h2>
    <div class="grid2" style="font-size:14px"><div>오른 코인 <b>${up}/${alts.length}</b></div><div>비트코인보다 강한 코인 <b>${beat}/${alts.length}</b></div><div>알트 평균 <b class="${avg > 0 ? 'up' : 'down'}">${pct(avg)}</b></div><div>비트코인 <b class="${btc && btc.px.chg > 0 ? 'up' : 'down'}">${btc ? pct(btc.px.chg) : '-'}</b></div></div>
    ${read ? `<div style="font-size:13px;margin-top:6px"><b>${read}</b></div>` : ''}
    <div class="grid2" style="font-size:13px;margin-top:8px"><div><b class="up">많이 오른 코인</b><ul class="lvl">${gain.map(li).join('')}</ul></div><div><b class="down">많이 내린 코인</b><ul class="lvl">${lose.map(li).join('')}</ul></div></div>
    <div class="muted" style="font-size:12px">안정 기준(거래 5천만 달러↑, 등락 ±15%·고저 폭 20% 이내) 안에서 많이 오르고 내린 코인입니다.</div>`;
}

/* ═════════ 🧮 청산가 계산기 ═════════ */
async function viewCalc() {
  const live = takeView();
  setTitle('🧮 모의 수익·청산가 계산기');
  const pre = await KV.get('calcPrefill', null), cp = await KV.get('calc', { acct: 1000, risk: 1, lev: 5, side: 'long', rr: 2, mmr: 0.5 });
  if (!live()) return;
  const simPre = pre && pre.entry ? { entry: +fmt(pre.entry), stop: pre.stop ? +fmt(pre.stop) : null, target: pre.stop ? +fmt(pre.entry + (pre.entry - pre.stop) * (pre.rr || 2)) : null } : null;
  if (pre) { cp.entry = +fmt(pre.entry); cp.stop = +fmt(pre.stop); cp.sym = pre.sym; cp.side = 'long'; if (pre.rr) cp.rr = pre.rr; await KV.set('calcPrefill', null); }
  if (!live()) return;
  view().innerHTML = `${simCard(cp.sym)}<div class="card"><h2>🧮 수량·청산가 계산기 <span class="muted">${cp.sym ? '(' + esc(cp.sym) + ' 차트에서 가져옴)' : ''}</span></h2>
      <div class="calcintro">💡 <b>이렇게 씁니다</b>: "이번 거래가 틀리면 <b>최대 얼마까지 잃어도 되는지</b>"를 먼저 정하면, 손절가까지 거리를 보고 <b>코인을 몇 개 사야 하는지</b> 거꾸로 계산해 줍니다. 손절가에 닿아도 정한 금액만 잃도록 수량을 맞추는 방법입니다. 그리고 <b>강제 청산 가격이 손절가보다 먼저 오지 않는지</b> 확인해 줍니다.</div>
      <div class="seg" style="margin-top:8px"><label><input type="radio" name="side" value="long"${cp.side !== 'short' ? ' checked' : ''}><span>📈 롱 (오르면 이익)</span></label><label><input type="radio" name="side" value="short"${cp.side === 'short' ? ' checked' : ''}><span>📉 숏 (내리면 이익)</span></label></div>
      <div class="calcgrid">
        <div><label for="acct">① 내 선물 계좌 돈 (USDT)</label><input id="acct" type="number" inputmode="decimal" value="${cp.acct}"><div class="hint">선물 지갑에 있는 전체 금액</div></div>
        <div><label for="risk">② 이번에 잃어도 되는 돈 (계좌의 %)</label><input id="risk" type="number" inputmode="decimal" step="0.1" value="${cp.risk}"><div class="hint" id="riskHint">보통 1~2%. 1%면 100번 연속 틀려야 계좌가 0</div></div>
        <div><label for="entry">③ 들어갈 가격 (진입가)</label><input id="entry" type="number" inputmode="decimal" step="any" value="${cp.entry ?? ''}"><div class="hint">사려는(숏이면 팔려는) 가격</div></div>
        <div><label for="stop">④ 틀렸다고 보고 나올 가격 (손절가)</label><input id="stop" type="number" inputmode="decimal" step="any" value="${cp.stop ?? ''}"><div class="hint">롱은 진입가보다 아래, 숏은 위</div></div>
        <div><label for="lev">⑤ 레버리지 (배)</label><input id="lev" type="number" inputmode="decimal" value="${cp.lev}"><div class="hint">높을수록 증거금은 적지만 강제 청산이 가까워짐</div></div>
        <div><label for="rr">⑥ 노리는 이익 (잃을 돈의 몇 배)</label><input id="rr" type="number" inputmode="decimal" step="0.5" value="${cp.rr}"><div class="hint">2면 "1을 걸고 2를 노림" (손익비 1:2)</div></div>
        <div><label for="mmr">⑦ 유지증거금률 (%)</label><input id="mmr" type="number" inputmode="decimal" step="0.1" value="${cp.mmr}"><div class="hint">비트코인·이더리움 보통 0.4~0.5%, 작은 코인은 1~2% 이상. 거래소 코인 정보에서 확인</div></div></div>
      <div id="calcOut" style="margin-top:10px"></div>
      <details style="margin-top:8px"><summary><b>용어 쉽게 보기</b></summary><ul class="steps" style="font-size:13px;margin-top:6px">
        <li><b>손절가</b>: "내 판단이 틀렸다"고 인정하고 나오는 가격. 미리 정해 두어야 큰 손실을 막습니다.</li>
        <li><b>레버리지</b>: 내 돈의 몇 배 크기로 거래하는지. 10배면 100 USDT로 1,000 USDT어치를 거래.</li>
        <li><b>증거금</b>: 거래하는 동안 거래소에 맡겨 두는 내 돈. 포지션 크기 ÷ 레버리지.</li>
        <li><b>청산가</b>: 손실이 증거금을 거의 다 먹으면 거래소가 강제로 정리하는 가격. 손절가보다 멀리 있어야 안전.</li>
        <li><b>유지증거금률</b>: 포지션을 유지하려고 최소한 남겨 둬야 하는 비율. 이보다 줄면 청산됩니다. 포지션이 클수록 높아집니다.</li>
        <li><b>손익비</b>: 잃을 돈 대비 노리는 이익. 1:2면 1을 잃을 각오로 2를 노림. 이기는 확률이 절반이 안 돼도 손익비가 좋으면 버틸 수 있음.</li></ul></details>
      <div class="muted" style="font-size:12px;margin-top:6px">청산가는 격리 증거금 기준의 대략값입니다. 실제는 거래소의 단계별 유지증거금·수수료·펀딩비에 따라 다르니 주문 전 거래소 화면으로 확인하세요. 거래소마다 계약 크기가 다르니(예: OKX 비트코인 1계약 = 0.01 BTC) 주문할 때 수량 단위(코인 개수/계약 수/USDT)를 꼭 확인하세요.</div></div>
    <div class="card"><h2>⭐ 강한 신호 디스코드 알림</h2>
      <div class="row spread"><span style="font-size:14px">코인 강한 신호 알림</span><label class="row" style="margin:0;color:var(--ink)"><input type="checkbox" id="stAl" style="width:22px;min-height:22px"> 켜기</label></div>
      <div class="muted" style="font-size:13px;margin-top:4px">매시 정각이 지나 1시간봉이 끝나면, 안정 기준을 통과한 거래 많은 코인에서 ⭐강한 매수·매도 신호가 <b>새로</b> 뜬 코인을 디스코드로 보냅니다. 같은 코인·같은 방향은 하루 한 번만(중복 없음). 시세는 OKX(없으면 바이비트), 상위 봉은 4시간봉. 선물 스캐너의 강한 신호 알림과는 따로 켜고 끕니다.</div><div id="stInfo" class="muted" style="font-size:12px;margin-top:4px"></div></div>
    <div class="card"><h2>🔔 알림 스크립트 연결</h2>
      <div class="muted" style="font-size:13px">'가격 위치'·'선물 스캐너' 앱과 같은 구글 Apps Script 웹 앱 주소와 APP_KEY를 넣습니다(이 폰에만 저장).</div>
      <label for="r_url">스크립트 웹 앱 주소</label><input id="r_url" placeholder="https://script.google.com/macros/s/…/exec" autocomplete="off">
      <label for="r_key">앱 키 (APP_KEY)</label><input id="r_key" type="password" autocomplete="off">
      <button class="btn primary block" id="r_save" type="button" style="margin-top:10px">저장하고 연결 확인</button><div id="r_res" style="margin-top:8px"></div></div>
    <div class="card"><h2>🦎 CoinGecko Demo 키 <span class="muted">(선택)</span></h2>
      <div class="muted" style="font-size:13px">키 없이도 됩니다. 자주 쓰다 '요청 제한'이 뜨면 coingecko.com에서 무료 Demo 키를 받아 넣으세요(이 폰에만 저장, 지우면 키 없이).</div>
      <input id="cg_key" type="password" autocomplete="off" placeholder="CG-…"><button class="btn block" id="cg_save" type="button" style="margin-top:8px">저장</button><div id="cg_res" class="muted" style="font-size:12px;margin-top:4px"></div></div>
    <div class="card"><h2>앱 정보</h2><div class="muted" style="font-size:13px">코인 스캐너 v${APP_VERSION} · 바이낸스·바이비트·OKX·게이트 공개 시세(키·주문 없음) · 홈 화면에 추가: 크롬 ⋮ → '홈 화면에 추가'<br>계산: 스캐너 점수는 '선물 스캐너' 앱과 같은 식, 매물대는 최근 200봉 거래량 분포, 장세는 일봉 5가지 확인.</div>${updButton(APP_VERSION)}</div>
    <div class="disc">${DISC}</div>`;
  const calc = async () => {
    const v = (id) => parseFloat($('#' + id).value), sideEl = $('[name=side]:checked'), out = $('#calcOut');
    if (!out || !sideEl) return;
    const side = sideEl.value, acct = v('acct'), risk = v('risk'), entry = v('entry'), stop = v('stop'), lev = v('lev'), rr = v('rr'), mmrIn = v('mmr');
    await KV.set('calc', { acct, risk, lev, side, rr, mmr: Number.isFinite(mmrIn) ? mmrIn : 0.5, entry, stop });
    if (!(acct > 0 && risk > 0 && entry > 0 && stop > 0 && lev > 0)) { out.innerHTML = '<div class="muted">계좌·위험·진입가·손절가·레버리지를 넣으세요.</div>'; return; }
    const dist = side === 'long' ? entry - stop : stop - entry;
    if (dist <= 0) { out.innerHTML = `<div class="errbox">${side === 'long' ? '롱은 손절가가 진입가보다 낮아야' : '숏은 손절가가 진입가보다 높아야'} 합니다.</div>`; return; }
    const riskAmt = acct * risk / 100, qty = riskAmt / dist, notional = qty * entry, margin = notional / lev;
    const mmr = (Number.isFinite(mmrIn) ? mmrIn : 0.5) / 100, liq = side === 'long' ? entry * (1 - 1 / lev + mmr) : entry * (1 + 1 / lev - mmr);
    const target = side === 'long' ? entry + dist * rr : entry - dist * rr, stopPct = (dist / entry) * 100;
    const liqFirst = side === 'long' ? liq >= stop : liq <= stop, maxLev = Math.ceil(1 / (stopPct / 100 + mmr)) - 1;
    out.innerHTML = `<div class="calcsum">📌 <b>${fmtQty(qty)}개</b>(약 ${notional.toFixed(0)} USDT어치)를 ${side === 'long' ? '사면' : '팔면'}, ${fmt(stop)}에서 손절해도 <b>${riskAmt.toFixed(2)} USDT</b>(계좌의 ${risk}%)만 잃고, ${fmt(target)}까지 가면 <b class="up">+${(riskAmt * rr).toFixed(2)} USDT</b>를 법니다.</div>
      <table class="calctbl"><tbody>
        <tr><th>잃는 돈 (손절가에 닿으면)</th><td><b>${riskAmt.toFixed(2)} USDT</b></td></tr>
        <tr><th>손절가까지 거리</th><td>${stopPct.toFixed(2)}% <span class="muted">(1개당 ${fmt(dist)} USDT)</span></td></tr>
        <tr><th>사야 할 수량</th><td><b>${fmtQty(qty)}개</b></td></tr>
        <tr><th>포지션 크기 (수량 × 진입가)</th><td>${notional.toFixed(2)} USDT</td></tr>
        <tr><th>내 돈에서 묶이는 금액 (증거금)</th><td>${margin.toFixed(2)} USDT <span class="muted">(계좌의 ${((margin / acct) * 100).toFixed(0)}%)</span></td></tr>
        <tr><th>강제로 정리되는 가격 (대략 청산가)</th><td><b>${fmt(liq)}</b> <span class="muted">(진입가 대비 ${pct(((liq / entry) - 1) * 100)})</span></td></tr>
        <tr><th>손절가보다 청산가가 멀려면</th><td>레버리지 <b>${maxLev > 0 ? maxLev + '배 이하' : '-'}</b></td></tr>
        <tr><th>목표가 (잃을 돈의 ${rr}배 이익)</th><td>${fmt(target)}</td></tr>
        <tr><th>목표가 도달 시 이익</th><td class="up"><b>+${(riskAmt * rr).toFixed(2)} USDT</b></td></tr></tbody></table>
      ${liqFirst ? '<div class="errbox">⚠️ 손절가에 닿기 전에 <b>강제 청산</b>이 먼저 일어납니다(증거금을 거의 다 잃음). 레버리지를 낮추거나 손절가를 진입가에 더 가깝게 하세요.</div>' : '<div class="okbox" style="font-weight:500">✅ 강제 청산 가격보다 손절가가 먼저입니다.</div>'}
      ${margin > acct ? '<div class="errbox">⚠️ 필요 증거금이 계좌보다 큽니다. 레버리지를 높이거나 위험 %를 줄이세요.</div>' : ''}`;
  };
  view().querySelectorAll('#acct,#risk,#entry,#stop,#lev,#rr,#mmr').forEach((el) => { el.oninput = calc; });
  const riskHint = () => { const a = parseFloat($('#acct').value), r = parseFloat($('#risk').value); if (a > 0 && r > 0) $('#riskHint').textContent = `= ${(a * r / 100).toFixed(2)} USDT · 보통 1~2%`; };
  $('#acct').addEventListener('input', riskHint); $('#risk').addEventListener('input', riskHint); riskHint();
  view().querySelectorAll('[name=side]').forEach((el) => { el.onchange = calc; });
  calc();
  simBind(simPre);
  // 알림 스크립트 연결·강한 신호 스위치
  const cfg = await KV.get('relay', {}); if (!live()) return;
  $('#r_url').value = cfg.url || ''; $('#r_key').value = cfg.key || '';
  const showStrong = (d) => {
    const info = $('#stInfo'), cb = $('#stAl'); if (!info || !cb) return;
    if (!d.coinStrong) { info.innerHTML = `<span style="color:var(--red)">스크립트 v${d.version}은 코인 알림이 없습니다 — v11 이상이 필요합니다</span>`; cb.checked = false; return; }
    cb.checked = !!d.coinStrong.enabled; KV.set('coinAlert', { enabled: cb.checked }).catch(() => {});
    info.textContent = `스크립트 v${d.version} · ${d.coinStrong.enabled ? '켜짐' : '꺼짐'}${d.coinStrong.at ? ' · 마지막 확인 ' + kTime(d.coinStrong.at) : ''} · 오늘 보낸 신호 ${d.coinStrong.sentToday || 0}개`;
  };
  $('#stAl').checked = !!(await KV.get('coinAlert', { enabled: false })).enabled;
  $('#stAl').onchange = async (e) => {
    if (e.target.checked && !(await relayOn())) { e.target.checked = false; alert('아래 알림 스크립트 연결을 먼저 해 주세요'); return; }
    try { const d = await relay('saveCoinStrong', { enabled: e.target.checked }); if (d.enabled === undefined) throw new Error('스크립트를 v11 이상으로 바꿔야 합니다'); await KV.set('coinAlert', { enabled: e.target.checked }); toast(e.target.checked ? '코인 강한 신호 알림을 켰습니다' : '코인 강한 신호 알림을 껐습니다'); relay('ping').then(showStrong).catch(() => {}); }
    catch (err) { e.target.checked = !e.target.checked; alert('저장 실패: ' + err.message); }
  };
  $('#cg_key').value = CG_KEY;
  $('#cg_save').onclick = async () => { const k = $('#cg_key').value.trim(); if (k && !/^CG-[\w-]{10,60}$/.test(k)) { $('#cg_res').textContent = '키는 CG-로 시작합니다'; return; } CG_KEY = k; await KV.set('cgKey', k); await KV.set('cgTop', null); $('#cg_res').textContent = '확인 중…'; try { await cgGet('/ping'); $('#cg_res').textContent = k ? '✅ 키 저장·연결 확인' : '✅ 키 없이 사용'; } catch (e) { $('#cg_res').textContent = '연결 실패: ' + e.message; } };
  $('#r_save').onclick = async () => {
    const url = $('#r_url').value.trim(), key = $('#r_key').value.trim(), res = (h) => { $('#r_res').innerHTML = h; };
    if (!/^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/.test(url)) { alert('주소는 https://script.google.com/macros/s/…/exec 모양이어야 합니다'); return; }
    if (key.length < 8) { alert('앱 키는 8자 이상이어야 합니다'); return; }
    await KV.set('relay', { url, key }); res('<div class="muted">확인 중…</div>');
    try { const d = await relay('ping'); showStrong(d); res(`<div class="okbox" style="margin-top:0">✅ 연결됨 · 스크립트 v${d.version} · 디스코드 ${d.discord ? '✅' : '—'}${(d.version || 0) < 11 ? '<br><span style="color:var(--red)">스크립트를 v11 이상으로 바꿔야 코인 알림이 됩니다</span>' : ''}</div>`); }
    catch (e) { res(`<div class="errbox" style="margin-top:0">${esc(e.message)}</div>`); }
  };
  if (await relayOn()) relay('ping').then(showStrong).catch(() => {});
}

/* ───────── 시작(자동 업데이트) ───────── */
if ('serviceWorker' in navigator && location.protocol === 'https:') {
  const hadSW = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.register('sw.js').then((reg) => { document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') reg.update().catch(() => {}); }); }).catch(() => {});
  let reloaded = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadSW || reloaded) return;
    if (document.querySelector('input:focus')) { toast('새 버전이 나왔습니다. 앱을 다시 열면 바뀝니다'); return; }
    reloaded = true; location.reload();
  });
}
// 차트 탭은 마지막으로 본 코인으로
const setChartTab = async () => { const last = await KV.get('lastChart', 'BTC'); const a = document.querySelector('.tabs a[data-tab=chart]'); if (a) a.href = '#/c/' + last; };
setChartTab().catch(() => {});
setTimeout(() => { KV.prune('c:', 2 * 86400e3).catch(() => {}); KV.prune('f:', 86400e3).catch(() => {}); }, 8000);
render();

// 🔊 가격 도달 소리 알림: 켜 둔 경우 앱을 열면 바로 감시 시작
try { paSoundStart('cs'); } catch { /* 없음 */ }
