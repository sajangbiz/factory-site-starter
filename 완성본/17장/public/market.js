// 소재 가격·환율 상자 (15장). 문의 페이지 양식 위 "견적 전에 참고하세요".
// 공개 키로 Supabase의 public.market_data 표를 읽기만 한다. 값은 매일 알림 함수가 넣는다(supabase/market.sql).
// 읽지 못하면 상자를 아예 보이지 않는다(빈 상자나 오류를 손님에게 보이지 않게).
// 값이 오래되면 "갱신이 늦어지고 있습니다"를 붙이고 기준일을 굵게 한다.

/** 이 날 수보다 기준일이 오래되면 늦었다고 본다. 물가는 한 달 반쯤 늦게 나오고, 환율은 연휴에 며칠 비는 것을 감안 */
export const STALE_DAYS = { index: 90, rate: 7 };
/** 보여 주는 순서 */
export const ORDER = ['steel', 'aluminum', 'copper', 'coldrolled', 'usd', 'jpy', 'cny']; // copper·coldrolled·jpy·cny는 16장 시장 정보 페이지에서 더해진다
/** 1년 전보다 이만큼(%) 넘게 바뀐 소재만 요약 한 줄에서 "올랐다·내렸다"로 말한다(16장) */
export const HINT_PERCENT = 3;

const isRate = (row) => row.unit === '원';
const daysBetween = (a, b) => Math.floor((Date.parse(b) - Date.parse(a)) / 86400e3);
const fmt = (n, digits) => Number(n).toLocaleString('ko-KR', { minimumFractionDigits: digits, maximumFractionDigits: digits });

/**
 * 바뀐 정도: ▲ 오름, ▼ 내림. 반올림하면 0이 되는 작은 변화는 "보합"
 * ("▲0.0%"는 손님이 보기에 오른 건지 아닌지 헷갈린다 — 15장 시험)
 */
export function change(value, base, { percent = false } = {}) {
  if (base === null || base === undefined || !Number.isFinite(Number(base)) || Number(base) === 0) return '';
  const d = Number(value) - Number(base);
  const size = percent ? Math.abs((d / Number(base)) * 100) : Math.abs(d);
  const shown = fmt(size, percent ? 1 : 2);
  if (Number(shown.replaceAll(',', '')) === 0) return '보합';
  return `${d > 0 ? '▲' : '▼'}${shown}${percent ? '%' : '원'}`;
}

/** 기준일 글자: 물가는 "2026년 10월", 환율은 "2026년 12월 4일" */
export function asOfText(row) {
  const [y, m, d] = String(row.as_of).split('-').map(Number);
  return isRate(row) ? `${y}년 ${m}월 ${d}일` : `${y}년 ${m}월`;
}

/** 기준일이 오래됐나. today = "2026-12-07" */
export function isStale(row, today) {
  return daysBetween(row.as_of, today) > (isRate(row) ? STALE_DAYS.rate : STALE_DAYS.index);
}

/** 요약에 쓰는 짧은 이름 */
const SHORT = { steel: '철강', aluminum: '알루미늄', copper: '구리', coldrolled: '냉연' };
const josa = (w) => { const c = w.charCodeAt(w.length - 1) - 0xac00; return c >= 0 && c <= 11171 && c % 28 ? '이' : '가'; };

/**
 * 소재값 요약 한 줄(16장, 시장 정보 페이지 상자 위). 손님(구매 담당자)이 숫자를 견적과 이어서 읽게 한다.
 * 줄마다 같은 말을 되풀이하지 않고 한 번만 말한다. 1년 전보다 HINT_PERCENT 넘게 바뀐 것만 "올랐다·내렸다"로 본다.
 * 값이 오르내린 사실만 말하고, 견적이 얼마 오른다고 약속하지 않는다. 1년 전 값이 있는 소재가 없으면 빈 글자
 */
export function summary(rows) {
  const items = (Array.isArray(rows) ? rows : [])
    .filter((r) => r && !isRate(r) && r.year_ago != null && Number(r.year_ago))
    .map((r) => ({ name: SHORT[r.key] ?? r.name, pct: ((Number(r.value) - Number(r.year_ago)) / Number(r.year_ago)) * 100, text: change(r.value, r.year_ago, { percent: true }) }));
  if (!items.length) return '';
  const up = items.filter((x) => x.pct > HINT_PERCENT).sort((a, b) => a.pct - b.pct);
  const down = items.filter((x) => x.pct < -HINT_PERCENT).sort((a, b) => b.pct - a.pct);
  const flat = items.filter((x) => Math.abs(x.pct) <= HINT_PERCENT);
  const tail = ' 소재 비중이 큰 품목은 견적에 반영될 수 있습니다.';
  if (flat.length === items.length) return items.length === 1 ? `${items[0].name}${josa(items[0].name)} 1년 전과 큰 차이가 없습니다(${HINT_PERCENT}% 안).` : `소재 ${items.length}가지 모두 1년 전과 큰 차이가 없습니다(${HINT_PERCENT}% 안).`;
  for (const [list, word] of [[up, '올랐'], [down, '내렸']]) {
    if (list.length !== items.length) continue;
    if (list.length === 1) return `${list[0].name}${josa(list[0].name)} 1년 전보다 ${word}습니다(${list[0].text}).${tail}`;
    const [lo, hi] = [list[0], list.at(-1)];
    return `소재 ${list.length}가지 모두 1년 전보다 ${word}습니다(${lo.name} ${lo.text} ~ ${hi.name} ${hi.text}).${tail}`;
  }
  const part = (label, list, show = true) => (list.length ? `${label}: ${list.map((x) => (show ? `${x.name} ${x.text}` : x.name)).join(', ')}.` : '');
  return [part('1년 전보다 오른 소재', up.slice().reverse()), part('내린 소재', down.slice().reverse()), part('큰 차이 없음', flat, false)].filter(Boolean).join(' ') + tail;
}

/** 표 한 줄 → 화면에 쓸 글자 */
export function describe(row, today) {
  const rate = isRate(row);
  const changes = rate
    ? [row.prev != null && `전 영업일 대비 ${change(row.value, row.prev)}`]
    : [row.prev != null && `전월 대비 ${change(row.value, row.prev, { percent: true })}`, row.year_ago != null && `1년 전 대비 ${change(row.value, row.year_ago, { percent: true })}`];
  return {
    name: row.name,
    value: rate ? `${fmt(row.value, 2)}원` : `${fmt(row.value, 2)} (2020년=100)`,
    changes: changes.filter(Boolean).join(' · '),
    asOf: `${asOfText(row)} 기준`,
    stale: isStale(row, today),
  };
}

/**
 * 최근 12달 흐름 → 작은 꺾은선 그래프의 점(16장). 폭 120, 높이 36 칸 안에 맞춘다.
 * 값이 두 개보다 적으면 null(그래프를 그리지 않는다)
 */
export const SPARK = { w: 120, h: 36, pad: 3 };
export function spark(series) {
  const s = (Array.isArray(series) ? series : []).filter((x) => Number.isFinite(Number(x?.v)));
  if (s.length < 2) return null;
  const vs = s.map((x) => Number(x.v));
  const min = Math.min(...vs);
  const max = Math.max(...vs);
  const span = max - min || 1;
  const { w, h, pad } = SPARK;
  const points = vs.map((v, i) => `${((i / (vs.length - 1)) * (w - pad * 2) + pad).toFixed(1)},${(h - pad - ((v - min) / span) * (h - pad * 2)).toFixed(1)}`).join(' ');
  const [fy, fm] = s[0].t.split('-').map(Number);
  const [ly, lm] = s.at(-1).t.split('-').map(Number);
  return { points, label: `${fy}년 ${fm}월~${ly}년 ${lm}월 흐름: 최저 ${fmt(min, 2)}, 최고 ${fmt(max, 2)}`, from: `${fy}.${fm}`, to: `${ly}.${lm}` };
}

/**
 * 첫 화면 띠 글자(16장): "철강 143.64 (1년 전보다 ▲9.9%) · 달러 1,315.20원 · 12월 8일 기준".
 * 늦어진 값은 싣지 않는다. 실을 것이 없으면 null(띠를 보이지 않는다)
 */
export function stripText(rows, today) {
  const by = Object.fromEntries((Array.isArray(rows) ? rows : []).map((r) => [r.key, r]));
  const parts = [];
  const steel = by.steel;
  if (steel && !isStale(steel, today)) {
    const yr = change(steel.value, steel.year_ago, { percent: true });
    parts.push(`철강 ${fmt(steel.value, 2)}${yr ? ` (1년 전보다 ${yr})` : ''}`);
  }
  const usd = by.usd;
  if (usd && !isStale(usd, today)) {
    const [, m, d] = String(usd.as_of).split('-').map(Number);
    parts.push(`달러 ${fmt(usd.value, 2)}원`, `${m}월 ${d}일 기준`);
  }
  return parts.length ? parts.join(' · ') : null;
}

/** 한국 날짜 "2026-12-07" */
const todayKst = () => new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);

const strip = typeof document !== 'undefined' ? document.getElementById('market-strip') : null;
if (strip) {
  fetch(`${strip.dataset.url}/rest/v1/market_data?select=*`, { headers: { apikey: strip.dataset.key } })
    .then((res) => (res.ok ? res.json() : []))
    .then((rows) => {
      const text = stripText(rows, todayKst());
      if (!text) return;
      strip.querySelector('.strip-values').textContent = text;
      strip.hidden = false;
    })
    .catch(() => {});
}

const box = typeof document !== 'undefined' ? document.getElementById('market') : null;
if (box) {
  const el = (tag, cls, text) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text) e.textContent = text;
    return e;
  };
  // select=*: 16장에서 흐름 칸(series)이 더해져도, 아직 없는(15장) 곳에서도 그대로 읽힌다
  fetch(`${box.dataset.url}/rest/v1/market_data?select=*`, {
    headers: { apikey: box.dataset.key },
  })
    .then((res) => (res.ok ? res.json() : []))
    .then((rows) => {
      const list = (Array.isArray(rows) ? rows : []).filter((r) => ORDER.includes(r.key)).sort((a, b) => ORDER.indexOf(a.key) - ORDER.indexOf(b.key));
      if (!list.length) return;
      const ul = box.querySelector('.market-list');
      const today = todayKst();
      let late = false;
      for (const row of list) {
        const d = describe(row, today);
        late ||= d.stale;
        const li = el('li', d.stale ? 'stale' : '');
        li.append(el('strong', '', d.name), el('span', 'value', d.value), el('span', 'changes', d.changes), el(d.stale ? 'b' : 'small', 'as-of', d.asOf));
        const g = spark(row.series);
        if (g) {
          const NS = 'http://www.w3.org/2000/svg';
          const fig = el('span', 'spark');
          const svg = document.createElementNS(NS, 'svg');
          svg.setAttribute('viewBox', `0 0 ${SPARK.w} ${SPARK.h}`);
          svg.setAttribute('role', 'img');
          svg.setAttribute('aria-label', g.label);
          const line = document.createElementNS(NS, 'polyline');
          line.setAttribute('points', g.points);
          svg.append(line);
          fig.append(svg, el('small', 'spark-range', `${g.from} → ${g.to}`));
          li.append(fig);
        }
        ul.append(li);
      }
      const sum = box.querySelector('.market-summary'); // 16장 시장 정보 페이지에만 있다
      if (sum && summary(list)) { sum.textContent = summary(list); sum.hidden = false; }
      if (late) box.querySelector('.market-late').hidden = false;
      box.querySelector('.market-source').textContent = `출처: ${[...new Set(list.map((r) => r.source))].join(', ')}`;
      box.hidden = false;
    })
    .catch(() => {});
}
