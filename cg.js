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
  cached('cgTrend', 10 * 60e3, async () => { const j = await cgGet('/search/trending'); return (j.coins || []).slice(0, 10).map((x) => ({ id: x.item.id, sym: x.item.symbol, name: x.item.name, rank: x.item.market_cap_rank, chg: x.item.data && x.item.data.price_change_percentage_24h ? x.item.data.price_change_percentage_24h.usd : null })); })
    .then((L) => { if (!live() || !hostT) return; hostT.innerHTML = `<h2>🔥 지금 뜨는 코인 <span class="muted">(CoinGecko 검색 상위)</span></h2><div class="tblwrap"><table class="md" style="font-size:13px"><thead><tr><th>#</th><th>코인</th><th>시총 순위</th><th>24시간</th></tr></thead><tbody>${L.map((x, i) => `<tr><td>${i + 1}</td><td><a href="#/c/${esc(String(x.sym).toUpperCase())}">${esc(x.sym)}</a> <span class="muted">${esc(x.name)}</span></td><td>${x.rank || '-'}</td><td class="${x.chg > 0 ? 'up' : 'down'}">${x.chg != null ? pct(x.chg, 1) : '-'}</td></tr>`).join('')}</tbody></table></div><div class="muted" style="font-size:11px">많이 검색된 순서일 뿐 좋은 코인이라는 뜻이 아닙니다. 시가총액 순위가 낮을수록(숫자가 클수록) 변동이 큽니다. 선물 거래소에 없는 코인은 차트가 안 열릴 수 있습니다.</div>`; })
    .catch((e) => { if (live() && hostT) hostT.innerHTML = `<div class="muted" style="font-size:12px">🔥 CoinGecko: ${esc(e.message)}</div>`; });
  cached('cgCats', 15 * 60e3, async () => { const L = await cgGet('/coins/categories?order=market_cap_desc'); if (!Array.isArray(L)) throw new Error('잠시 뒤 다시'); return L.slice(0, 15).map((x) => ({ name: x.name, cap: x.market_cap, chg: x.market_cap_change_24h, vol: x.volume_24h })); })
    .then((L) => { if (!live() || !hostC) return; const S = L.slice().sort((a, b) => (b.chg || 0) - (a.chg || 0)); hostC.innerHTML = `<h2>🗂️ 카테고리 흐름 <span class="muted">(시가총액 상위 15개 분야, 24시간)</span></h2>${S.map((x) => `<div class="row spread" style="font-size:13px;padding:3px 0;border-bottom:1px solid var(--line)"><span>${esc(x.name)} <span class="muted">${money(x.cap)}</span></span><b class="${x.chg > 0 ? 'up' : 'down'}">${pct(x.chg, 1)}</b></div>`).join('')}<div class="muted" style="font-size:11px;margin-top:4px">위쪽 분야로 돈이 몰리는 중, 아래쪽은 빠지는 중(시가총액 24시간 변화). 출처 CoinGecko</div>`; })
    .catch((e) => { if (live() && hostC) hostC.innerHTML = `<div class="muted" style="font-size:12px">🗂️ CoinGecko: ${esc(e.message)}</div>`; });
}
