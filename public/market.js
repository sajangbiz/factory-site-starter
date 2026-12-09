// 소재 가격·환율 상자 (15장). 문의 페이지 양식 위 "견적 전에 참고하세요".
// 공개 키로 Supabase의 public.market_data 표를 읽기만 한다. 값은 매일 알림 함수가 넣는다(supabase/market.sql).
// 읽지 못하면 상자를 아예 보이지 않는다(빈 상자나 오류를 손님에게 보이지 않게).
// 값이 오래되면 "갱신이 늦어지고 있습니다"를 붙이고 기준일을 굵게 한다.

/** 이 날 수보다 기준일이 오래되면 늦었다고 본다. 물가는 한 달 반쯤 늦게 나오고, 환율은 연휴에 며칠 비는 것을 감안 */
export const STALE_DAYS = { index: 90, rate: 7 };
/** 보여 주는 순서 */
export const ORDER = ['steel', 'aluminum', 'usd'];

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

/** 한국 날짜 "2026-12-07" */
const todayKst = () => new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);

const box = typeof document !== 'undefined' ? document.getElementById('market') : null;
if (box) {
  const el = (tag, cls, text) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text) e.textContent = text;
    return e;
  };
  fetch(`${box.dataset.url}/rest/v1/market_data?select=key,name,value,prev,year_ago,as_of,unit,source`, {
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
        ul.append(li);
      }
      if (late) box.querySelector('.market-late').hidden = false;
      box.querySelector('.market-source').textContent = `출처: ${[...new Set(list.map((r) => r.source))].join(', ')}`;
      box.hidden = false;
    })
    .catch(() => {});
}
