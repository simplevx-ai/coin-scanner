/* 🦎 CoinGecko 공개 API(키 없이 · 분당 호출 제한) — 지금 뜨는 코인·카테고리 흐름·코인별 순위/공급량/역대 최고가.
 * Demo 키(선택)를 넣으면 주소에 x_cg_demo_api_key로 붙여 한도를 늘림(키는 이 폰에만 저장).
 * 모든 호출은 KV에 5~10분 캐시. 실패해도 다른 화면은 그대로. 필요한 전역: KV, getJ, cached, esc, fmt, pct, money */
const CG = 'https://api.coingecko.com/api/v3';
let CG_KEY = '';
(async () => { try { CG_KEY = (await KV.get('cgKey', '')) || ''; } catch { CG_KEY = ''; } })();
const cgUrl = (p) => CG + p + (CG_KEY ? (p.includes('?') ? '&' : '?') + 'x_cg_demo_api_key=' + encodeURIComponent(CG_KEY) : '');
const cgGet = (p) => getJ(cgUrl(p), 'CoinGecko');
// 시가총액 상위 250개: 거래소 기호(BTC) → CoinGecko 정보(같은 기호가 여럿이면 시가총액 큰 것)
async function cgTop() {
  return cached('cgTop', 10 * 60e3, async () => {
    const L = await cgGet('/coins/markets?vs_currency=usd&order=market_cap_desc&per_page=250&page=1&price_change_percentage=24h,7d');
    if (!Array.isArray(L)) throw new Error('CoinGecko: 잠시 뒤 다시(요청 제한)');
    return L.map((c) => ({ id: c.id, sym: String(c.symbol).toUpperCase(), name: c.name, rank: c.market_cap_rank, price: c.current_price, cap: c.market_cap, fdv: c.fully_diluted_valuation, vol: c.total_volume, circ: c.circulating_supply, total: c.total_supply, max: c.max_supply, ath: c.ath, athPct: c.ath_change_percentage, athDate: c.ath_date, chg24: c.price_change_percentage_24h_in_currency, chg7: c.price_change_percentage_7d_in_currency }));
  });
}
const cgSupply = (x) => (x == null ? '-' : x >= 1e9 ? (x / 1e9).toFixed(2) + '십억' : x >= 1e6 ? (x / 1e6).toFixed(1) + '백만' : Math.round(x).toLocaleString('ko-KR'));
// 차트 화면: 이 코인의 CoinGecko 정보
async function cgCoinCard(host, sym) {
  if (!host) return;
  host.innerHTML = '<div class="card"><div class="muted">🦎 CoinGecko 정보 받는 중…</div></div>';
  try {
    const c = (await cgTop()).find((x) => x.sym === String(sym).toUpperCase().replace(/^1000+|1000+$/g, ''));
    if (!host.isConnected) return;
    if (!c) { host.innerHTML = '<div class="card muted" style="font-size:13px">🦎 CoinGecko 시가총액 상위 250개 안에 없는 코인입니다.</div>'; return; }
    const circP = c.total ? (c.circ / c.total) * 100 : null;
    host.innerHTML = `<div class="card"><h2>🦎 ${esc(c.name)} <span class="muted">(CoinGecko)</span></h2>
      <div class="grid2" style="font-size:14px">
        <div>시가총액 순위<br><b style="font-size:18px">${c.rank ? c.rank + '위' : '-'}</b></div><div>시가총액<br><b>${money(c.cap)}</b></div>
        <div>완전 희석 가치(FDV)<br><b>${money(c.fdv)}</b>${c.fdv && c.cap ? ` <span class="muted">(시총의 ${(c.fdv / c.cap).toFixed(1)}배)</span>` : ''}</div><div>24시간 거래대금<br><b>${money(c.vol)}</b></div>
        <div>유통량 / 총공급량<br><b>${cgSupply(c.circ)}</b> / ${cgSupply(c.total)}${circP != null ? ` <span class="muted">(${circP.toFixed(0)}% 풀림)</span>` : ''}</div><div>최대 공급량<br><b>${c.max ? cgSupply(c.max) : '제한 없음'}</b></div>
        <div>역대 최고가<br><b>$${fmt(c.ath)}</b> <span class="muted">${c.athDate ? c.athDate.slice(0, 10) : ''}</span></div><div>최고가 대비<br><b class="${c.athPct >= 0 ? 'up' : 'down'}">${pct(c.athPct, 1)}</b></div>
        <div>24시간 · 7일<br><b class="${c.chg24 > 0 ? 'up' : 'down'}">${pct(c.chg24, 1)}</b> · <b class="${c.chg7 > 0 ? 'up' : 'down'}">${pct(c.chg7, 1)}</b></div></div>
      ${c.fdv && c.cap && c.fdv / c.cap >= 2 ? '<div class="warnlist" style="font-size:12px">⚠️ 아직 풀리지 않은 물량이 많습니다(FDV가 시총의 2배 이상) — 앞으로 풀리는 물량이 가격을 누를 수 있습니다.</div>' : ''}
      <div class="muted" style="font-size:11px;margin-top:4px">출처: CoinGecko 공개 API · 10분마다 갱신 · 같은 기호가 여럿이면 시가총액 큰 코인</div></div>`;
  } catch (e) { if (host.isConnected) host.innerHTML = `<div class="card muted" style="font-size:12px">🦎 CoinGecko: ${esc(e.message)} (나머지 화면은 그대로)</div>`; }
}
// 시장 화면: 지금 뜨는 코인 + 카테고리 흐름
async function cgMarketCards(hostT, hostC, live) {
  cached('cgTrend', 10 * 60e3, async () => { const j = await cgGet('/search/trending'); if (!Array.isArray(j.coins) || !j.coins.length) throw new Error('잠시 뒤 다시'); return j.coins.slice(0, 10).map((x) => ({ id: x.item.id, sym: x.item.symbol, name: x.item.name, rank: x.item.market_cap_rank, chg: x.item.data && x.item.data.price_change_percentage_24h ? x.item.data.price_change_percentage_24h.usd : null })); })
    .then((L) => { if (!live() || !hostT) return; hostT.innerHTML = `<h2>🔥 지금 뜨는 코인 <span class="muted">(CoinGecko 검색 상위)</span></h2><div class="tblwrap"><table class="md" style="font-size:13px"><thead><tr><th>#</th><th>코인</th><th>시총 순위</th><th>24시간</th></tr></thead><tbody>${L.map((x, i) => `<tr><td>${i + 1}</td><td><a href="#/c/${esc(String(x.sym).toUpperCase())}">${esc(x.sym)}</a> <span class="muted">${esc(x.name)}</span></td><td>${x.rank || '-'}</td><td class="${x.chg > 0 ? 'up' : 'down'}">${x.chg != null ? pct(x.chg, 1) : '-'}</td></tr>`).join('')}</tbody></table></div><div class="muted" style="font-size:11px">많이 검색된 순서일 뿐 좋은 코인이라는 뜻이 아닙니다. 시가총액 순위가 낮을수록(숫자가 클수록) 변동이 큽니다. 선물 거래소에 없는 코인은 차트가 안 열릴 수 있습니다.</div>`; })
    .catch((e) => { if (live() && hostT) hostT.innerHTML = `<div class="muted" style="font-size:12px">🔥 CoinGecko: ${esc(e.message)}</div>`; });
  cached('cgCats', 15 * 60e3, async () => { const L = await cgGet('/coins/categories?order=market_cap_desc'); if (!Array.isArray(L)) throw new Error('잠시 뒤 다시'); return L.slice(0, 15).map((x) => ({ name: x.name, cap: x.market_cap, chg: x.market_cap_change_24h, vol: x.volume_24h })); })
    .then((L) => { if (!live() || !hostC) return; const S = L.slice().sort((a, b) => (b.chg || 0) - (a.chg || 0)); hostC.innerHTML = `<h2>🗂️ 카테고리 흐름 <span class="muted">(시가총액 상위 15개 분야, 24시간)</span></h2>${S.map((x) => `<div class="row spread" style="font-size:13px;padding:3px 0;border-bottom:1px solid var(--line)"><span>${esc(x.name)} <span class="muted">${money(x.cap)}</span></span><b class="${x.chg > 0 ? 'up' : 'down'}">${pct(x.chg, 1)}</b></div>`).join('')}<div class="muted" style="font-size:11px;margin-top:4px">위쪽 분야로 돈이 몰리는 중, 아래쪽은 빠지는 중(시가총액 24시간 변화). 출처 CoinGecko</div>`; })
    .catch((e) => { if (live() && hostC) hostC.innerHTML = `<div class="muted" style="font-size:12px">🗂️ CoinGecko: ${esc(e.message)}</div>`; });
}

// 📋 코인 시장 한눈에: 전체 시가총액·점유율·거래대금(CoinGecko) + 공포·탐욕 + 비트코인 펀딩비·미결제약정(OKX)
async function coinSummary(host, live) {
  if (!host) return;
  if (!host._t) host._t = setInterval(() => { if (!host.isConnected) return clearInterval(host._t); if (document.visibilityState === 'visible') coinSummary(host, live).catch(() => {}); }, 60e3); // 실시간: 1분마다 다시
  const g = cached('cgG', 2 * 60e3, async () => { const d = (await cgGet('/global')).data; return { cap: d.total_market_cap.usd, chg: d.market_cap_change_percentage_24h_usd, vol: d.total_volume.usd, btc: d.market_cap_percentage.btc, eth: d.market_cap_percentage.eth }; }).catch(() => null);
  const f = cached('fngS', 30 * 60e3, async () => { const j = await getJ('https://api.alternative.me/fng/?limit=2', '공포·탐욕'); if (!Array.isArray(j.data) || !j.data.length) throw new Error('자료 없음'); return j.data.map((x) => +x.value); }).catch(() => null);
  const o = cached('okxBtc', 60e3, async () => {
    const [fr, oi] = await Promise.all([getJ('https://www.okx.com/api/v5/public/funding-rate?instId=BTC-USDT-SWAP', 'OKX'), getJ('https://fapi.binance.com/futures/data/openInterestHist?symbol=BTCUSDT&period=1d&limit=2', '바이낸스').catch(() => null)]); // OKX rubik은 브라우저에서 막혀 바이낸스로
    const rate = fr.data && fr.data[0] ? +fr.data[0].fundingRate * 100 : null;
    const L = Array.isArray(oi) ? oi.map((x) => +x.sumOpenInterest) : []; // 오래된 것부터
    return { rate, oi: L[L.length - 1] || null, oiChg: L.length >= 2 ? (L[L.length - 1] / L[L.length - 2] - 1) * 100 : null };
  }).catch(() => null);
  const [G, F, O] = await Promise.all([g, f, o]);
  if (!live() || !host.isConnected) return;
  const row = (ic, name, val, why) => `<div style="padding:4px 0;border-bottom:1px solid var(--line)"><div class="row spread" style="font-size:14px"><span>${ic} ${name}</span><b>${val}</b></div><div class="muted" style="font-size:11px">${why}</div></div>`;
  const R = [];
  let score = 0;
  if (G) {
    const lv = G.chg >= 2 ? '🟢' : G.chg <= -3 ? '🔴' : G.chg <= -1 ? '🟠' : '🟡'; score += G.chg >= 2 ? 1 : G.chg <= -3 ? -2 : G.chg <= -1 ? -1 : 0;
    R.push(row(lv, '전체 시가총액(24시간)', `${money(G.cap)} <span class="${G.chg > 0 ? 'up' : 'down'}">${pct(G.chg, 1)}</span>`, G.chg >= 0 ? '시장 전체로 돈이 들어오는 중' : '시장 전체에서 돈이 빠지는 중'));
    R.push(row('🟡', '비트코인 · 이더리움 점유율', `${G.btc.toFixed(1)}% · ${G.eth.toFixed(1)}%`, G.btc >= 58 ? '비트코인 쏠림 — 알트코인은 약한 편' : G.btc <= 50 ? '알트코인으로 돈이 퍼진 편' : '보통'));
    R.push(row('🟡', '24시간 거래대금', money(G.vol), `시가총액의 ${((G.vol / G.cap) * 100).toFixed(1)}% — 거래가 ${G.vol / G.cap >= 0.06 ? '활발' : '평소 수준'}`));
  }
  if (F && F.length) { const v = F[0], d = F[1] != null ? v - F[1] : null; const lv = v <= 25 ? '🟠' : v >= 75 ? '🟠' : v >= 55 ? '🟢' : '🟡'; score += v >= 75 ? -1 : v <= 25 ? -1 : 0;
    R.push(row(lv, '공포·탐욕 지수', `${v}${d != null ? ` <span class="muted">(어제보다 ${d >= 0 ? '+' : ''}${d})</span>` : ''}`, v <= 25 ? '극단적 공포 — 투매 구간(반대로 저점 근처일 때도 많음)' : v >= 75 ? '극단적 탐욕 — 과열, 급락 조심' : v >= 55 ? '탐욕 쪽 — 분위기 좋음' : '공포 쪽 — 조심스러운 분위기')); }
  if (O && O.rate != null) { const r = O.rate, lv = r >= 0.03 ? '🟠' : r < 0 ? '🟡' : '🟢'; score += r >= 0.03 ? -1 : 0;
    R.push(row(lv, '비트코인 펀딩비(OKX, 8시간)', `${r >= 0 ? '+' : ''}${r.toFixed(4)}%`, r >= 0.03 ? '롱이 많이 몰림 — 과열, 롱 청산 급락 조심' : r < 0 ? '숏이 우세 — 숏 커버링 반등이 나올 수 있음' : '보통(롱이 조금 더 많음)')); }
  if (O && O.oiChg != null) { const c = O.oiChg; R.push(row(Math.abs(c) >= 5 ? '🟠' : '🟡', '비트코인 미결제약정(바이낸스, 하루 변화)', `${c >= 0 ? '+' : ''}${c.toFixed(1)}%`, c >= 5 ? '새 포지션이 크게 늘어남 — 큰 움직임 준비' : c <= -5 ? '포지션이 크게 정리됨 — 청산·커버링 뒤' : '큰 변화 없음')); }
  const mood = score >= 1 ? '🟢 우호적인 편' : score <= -2 ? '🔴 조심할 신호가 많음' : score <= -1 ? '🟠 주의 신호가 좀 있음' : '🟡 뚜렷한 방향 없음';
  host.innerHTML = `<div class="card" style="margin-top:0"><div class="row spread"><h2 style="margin:0">📋 코인 시장 한눈에</h2><b>${R.length ? mood : ''}</b></div>${R.join('') || '<div class="muted">받지 못했습니다(잠시 뒤 다시)</div>'}
    <div class="muted" style="font-size:11px;margin-top:6px">🟢좋음 🟡보통 🟠주의 🔴위험 — 정해진 기준으로 붙인 공부용 참고(예측 아님) · CoinGecko·alternative.me·OKX·바이낸스</div></div>`;
}
