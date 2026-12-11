// 문의 카톡 알림 함수 (13장, 14장 도면) — 새 문의가 오면 사장님 카카오톡 "나와의 채팅"으로 알린다.
// 14장: 도면이 있으면 파일마다 카톡을 한 개씩 더 보낸다([도면 내려받기], 7일 동안 열림).
//       매일 한 번(DRAWINGS) 30일 지난 도면을 지우고, 지우기 3일 전에 알리고, 문의에 안 붙은 파일을 정리한다.
// 15장: 평일 한 번(MARKET) 소재 가격·환율을 받아 public.market_data에 저장한다. 실패하면 카톡으로 알린다.
// 16장: 평일 한 번(INFO) 소재값 12달 흐름(철강·알루미늄·구리·냉연), 엔·위안 환율을 받아 저장한다(시장 정보 페이지).
//
// 올리는 법: Supabase 관리 화면 → Edge Functions → 새 함수 → 편집기에 이 파일을 통째로 붙여 넣고 Deploy.
//            함수 설정에서 JWT 검증(Verify JWT)은 끈다. 대신 이 함수가 비밀 키를 직접 확인한다.
// 함수 Secrets(사장님이 직접 넣는다): KAKAO_REST_API_KEY, KAKAO_CLIENT_SECRET, SITE_URL
//            15장: ECOS_API_KEY(한국은행), KOREAEXIM_API_KEY(한국수출입은행)
// 부르는 곳: supabase/kakao_notify.sql의 트리거(새 문의)와 매주 예약 작업(토큰만 갱신),
//          supabase/drawings.sql의 매일 예약 작업(도면 정리), supabase/market.sql의 평일 예약 작업(소재·환율).
//          supabase/info.sql의 평일 예약 작업(시장 정보, 16장).
//          drawings.sql·market.sql을 안 했어도(13장까지) 그대로 동작한다.
//
// 🔒 비밀 키가 맞지 않으면 아무것도 하지 않는다. 함수 주소가 알려져도 남이 카톡을 보낼 수 없다.
// 🔒 고객 정보는 기록(로그)에 남기지 않는다. 실패하면 접수 번호만 남긴다.
// 🔒 두 기관의 인증키는 주소 안에 들어간다. 그래서 주소는 어디에도(로그·카톡) 남기지 않는다.
// 이 파일은 타입 표기 없이 쓴다. 그래야 설치 없이 시작 템플릿의 테스트(npm test)로도 검사할 수 있다.
import { withSupabase } from 'npm:@supabase/server@1';

const TOKEN_URL = 'https://kauth.kakao.com/oauth/token';
const MEMO_URL = 'https://kapi.kakao.com/v2/api/talk/memo/default/send';
const FORM = 'application/x-www-form-urlencoded;charset=utf-8';

/** 카카오 텍스트 메시지 최대 글자 수 */
export const KAKAO_TEXT_MAX = 200;
const DAY = 24 * 60 * 60;
/** 새 도면 내려받기 링크가 열리는 기간(일). 도면 자체는 30일 보관 */
export const DRAWING_LINK_DAYS = 7;
/** "3일 뒤 삭제" 알림에 붙이는 링크 기간(일) */
export const REMIND_LINK_DAYS = 3;

const clip = (s, n) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const val = (v) => (typeof v === 'string' ? v.trim() : '');
/** 1536000 → "1.5MB", 20480 → "20KB" */
export const fileSize = (n) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)}MB` : `${Math.max(1, Math.round(n / 1024))}KB`);
const button = (title, url) => ({ title, link: { web_url: url, mobile_web_url: url } });
/**
 * 내려받는 파일 이름: Q-20261207-0001-1.pdf (접수 번호-순번.형식).
 * 한글 이름을 그대로 넘기면 %EC…처럼 깨져서 받아진다(14장 시험). 원래 이름은 카톡 "파일:" 줄에 있다.
 */
export const downloadName = (no, seq, path) => {
  const ext = (String(path).match(/\.([A-Za-z0-9]+)$/)?.[1] ?? '').toLowerCase();
  return `${no}-${seq}${ext ? `.${ext}` : ''}`;
};
/** 문의 카톡의 도면 줄. 받은 개수, 못 받은 개수(양식에서 올리기 실패), 메일로 보냄 */
const drawingLine = (d) => {
  const n = d?.files?.length ?? 0;
  const failed = Number(d?.failed) || 0;
  if (n && failed) return [`도면: ${n}개 (다음 메시지) · 실패 ${failed}개`];
  if (n) return [`도면: ${n}개 (다음 메시지)`];
  if (failed) return [`도면: 올리기 실패 ${failed}개 (메일로 올 예정)`];
  return d?.by_mail ? ['도면: 메일로 보냄'] : [];
};

/**
 * 문의 한 건 → 카톡 메시지. 내용(memo)은 길어서 빼고 "문의함에서 확인"으로 안내한다.
 * drawings = { by_mail, failed, files } (14장). 도면이 있으면 개수만 적고, 파일은 따로 보낸다.
 * 손님 쪽에서 올리기가 실패했으면 그 개수를 적는다(메일로 올 테니 사장님이 기다리거나 먼저 묻는다).
 */
export function buildMessage(r, siteUrl, drawings = null) {
  const site = siteUrl.replace(/\/+$/, '');
  const qty = val(r.quantity);
  const due = val(r.due);
  const lines = [
    `새 견적 문의 ${r.no}`,
    ...(val(r.company) ? [`회사: ${clip(val(r.company), 30)}`] : []),
    `품목: ${clip(val(r.item), 40)}`,
    ...(qty ? [`수량: ${clip(qty, 20)}`] : []),
    ...(due ? [`납기: ${clip(due, 20)}`] : []),
    ...drawingLine(drawings),
    `이름: ${clip(val(r.name), 20)}`,
    ...(val(r.phone) ? [`전화: ${val(r.phone)}`] : []),
    ...(val(r.email) ? [`이메일: ${clip(val(r.email), 50)}`] : []),
    ...(val(r.memo) ? ['내용은 문의함에서 확인하세요.'] : []),
  ];
  const url = `${site}/contact/`;
  return {
    object_type: 'text',
    text: lines.join('\n').slice(0, KAKAO_TEXT_MAX),
    link: { web_url: url, mobile_web_url: url },
    button_title: '홈페이지 열기',
  };
}

/**
 * 도면 하나 → 카톡 메시지 (14장). 버튼 2개: [도면 내려받기] [홈페이지 열기].
 * f = { no, seq, total, name, size }. remind면 "3일 뒤 삭제" 알림.
 * 🔒 내려받기 주소는 기간 동안 누구나 열 수 있다. 나와의 채팅을 남과 같이 보지 않는다.
 */
export function buildDrawingMessage(f, downloadUrl, siteUrl, { remind = false } = {}) {
  const site = `${siteUrl.replace(/\/+$/, '')}/contact/`;
  const lines = [
    remind ? `도면 삭제 3일 전 ${f.no} (${f.seq}/${f.total})` : `도면 ${f.seq}/${f.total} · 견적 문의 ${f.no}`,
    `파일: ${clip(val(f.name) || '도면', 60)}`,
    `크기: ${fileSize(Number(f.size) || 0)}`,
    remind ? '3일 뒤 자동으로 지웁니다. 필요하면 지금 내려받으세요.' : `링크는 ${DRAWING_LINK_DAYS}일 동안 열립니다. 도면은 30일 뒤 자동 삭제.`,
  ];
  return {
    object_type: 'text',
    text: lines.join('\n').slice(0, KAKAO_TEXT_MAX),
    link: { web_url: site, mobile_web_url: site },
    buttons: [button('도면 내려받기', downloadUrl), button('홈페이지 열기', site)],
  };
}

async function readJson(res) {
  try {
    return await res.json();
  } catch {
    return {};
  }
}

/**
 * 리프레시 토큰으로 이번에 쓸 토큰을 받는다. 남은 기간이 1개월 아래면 카카오가 새 리프레시 토큰도 주고,
 * 옛 토큰은 못 쓰게 된다. 그래서 받은 새 토큰은 반드시 저장한다.
 */
export async function refreshAccessToken(fetchImpl, { clientId, clientSecret, refreshToken }) {
  const body = new URLSearchParams({ grant_type: 'refresh_token', client_id: clientId, refresh_token: refreshToken });
  if (clientSecret) body.set('client_secret', clientSecret);
  const res = await fetchImpl(TOKEN_URL, { method: 'POST', headers: { 'Content-Type': FORM }, body: body.toString() });
  const j = await readJson(res);
  if (!res.ok || typeof j.access_token !== 'string') {
    throw new Error(`카카오 토큰 갱신 실패 (${res.status} ${j.error ?? ''} ${j.error_description ?? ''})`.trim());
  }
  return { accessToken: j.access_token, refreshToken: typeof j.refresh_token === 'string' ? j.refresh_token : undefined };
}

/** 카카오톡 "나에게 보내기" */
export async function sendToMe(fetchImpl, accessToken, template) {
  const res = await fetchImpl(MEMO_URL, {
    method: 'POST',
    headers: { 'Content-Type': FORM, Authorization: `Bearer ${accessToken}` },
    body: new URLSearchParams({ template_object: JSON.stringify(template) }).toString(),
  });
  const j = await readJson(res);
  if (!res.ok || j.result_code !== 0) throw new Error(`카카오톡 보내기 실패 (${res.status} ${j.code ?? ''} ${j.msg ?? ''})`.trim());
}

/** 문의 한 건의 도면. drawings.sql을 안 했으면(13장까지) 도면 없음으로 본다 */
async function drawingsOf(deps, no) {
  const r = await deps.rpc('inquiry_drawings_get', { inquiry_no: no });
  if (r.error || !r.data) return { by_mail: false, failed: 0, files: [] };
  return { by_mail: Boolean(r.data.by_mail), failed: Number(r.data.failed) || 0, files: Array.isArray(r.data.files) ? r.data.files : [] };
}

/** 매일 도면 정리(14장). 지우기는 카톡 연결과 상관없이 먼저 한다. 3일 전 알림 목록을 돌려준다 */
async function cleanUpDrawings(deps) {
  const got = await deps.rpc('drawings_daily_list', {});
  if (got.error) throw new Error(`도면 목록을 읽지 못했습니다: ${got.error.message}`);
  const list = got.data ?? {};
  const gone = list.delete ?? [];
  if (gone.length) {
    await deps.removeFiles(gone); // 파일 지우기는 SQL이 아니라 보관함(Storage)에 시킨다
    for (const p of gone) await deps.rpc('drawing_mark', { drawing_path: p, what: 'deleted' });
  }
  const orphans = list.orphans ?? [];
  if (orphans.length) await deps.removeFiles(orphans);
  return { remind: list.remind ?? [], deleted: gone.length, orphans: orphans.length };
}

// ───────── 15장: 소재 가격·환율 ─────────
const ECOS_URL = 'https://ecos.bok.or.kr/api/StatisticSearch';
const EXIM_URL = 'https://oapi.koreaexim.go.kr/site/program/financial/exchangeJSON';
const ECOS_SOURCE = '한국은행 경제통계시스템(ECOS) 생산자물가지수';
const EXIM_SOURCE = '한국수출입은행 매매기준율';
/** 보여 줄 소재 물가. 코드는 한국은행 통계표 404Y014(생산자물가지수 기본분류, 월)의 항목 코드 */
export const MARKET_ITEMS = [
  { key: 'steel', name: '철강1차제품', code: '3071AA' },
  { key: 'aluminum', name: '알루미늄1차제품', code: '307222AA' },
];
/** 환율을 찾아 거슬러 올라가는 날 수(주말·연휴·오전 11시 전에는 그날 값이 없다) */
export const RATE_LOOKBACK_DAYS = 10;
/** 서버에 연결하지 못했을 때 다시 해 보는 횟수와 그 사이 쉬는 시간(15장 2026-12-08: 수출입은행 연결 실패) */
export const CONNECT_TRIES = 3;
const RETRY_WAIT_MS = 3000;

/** 오류 문장에서 주소와 키를 지운다. 주소 안에 인증키가 들어 있어 로그·카톡·응답에 남기면 안 된다 */
export function scrub(text, secrets = []) {
  let s = String(text ?? '');
  for (const k of secrets) if (k) s = s.replaceAll(k, '***').replaceAll(encodeURIComponent(k), '***');
  return s.replace(/https?:\/\/\S+/gi, '(주소 생략)').replace(/authkey=[^&\s]*/gi, 'authkey=***');
}

/**
 * 연결 자체가 안 될 때(fetch가 던질 때)만 잠깐 쉬고 다시 한다. 응답을 받았으면(오류 번호라도) 그대로 돌려준다.
 * 끝내 안 되면 주소가 들어 있는 원래 오류 대신 "○○ 서버에 연결하지 못했습니다"를 던진다
 */
export async function fetchRetry(fetchImpl, url, server, wait = RETRY_WAIT_MS) {
  for (let i = 1; ; i++) {
    try {
      return await fetchImpl(url);
    } catch {
      if (i >= CONNECT_TRIES) throw new Error(`${server} 서버에 연결하지 못했습니다(${CONNECT_TRIES}번 시도)`);
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    }
  }
}

/** 한국 날짜. now에 9시간을 더해 UTC로 읽는다 */
const kst = (now, daysBack = 0) => new Date(now.getTime() + 9 * 3600e3 - daysBack * 86400e3);
const ymd = (d) => d.toISOString().slice(0, 10).replaceAll('-', '');
/** n달 전의 YYYYMM (한국 날짜 기준) */
export const monthsBack = (now, n) => {
  const d = kst(now);
  const t = d.getUTCFullYear() * 12 + d.getUTCMonth() - n;
  return `${Math.floor(t / 12)}${String((t % 12) + 1).padStart(2, '0')}`;
};
/** "1,380.5" → 1380.5. 숫자가 아니면 NaN */
const num = (s) => Number(String(s ?? '').replaceAll(',', '').trim() || NaN);

/** ECOS 행 목록 → 최신 값, 전월, 1년 전 같은 달, 기준일 */
export function parseIndex(rows) {
  const r = (rows ?? []).filter((x) => /^\d{6}$/.test(x?.TIME) && Number.isFinite(num(x.DATA_VALUE))).sort((a, b) => a.TIME.localeCompare(b.TIME));
  if (!r.length) throw new Error('값이 없습니다');
  const last = r.at(-1);
  const ago = `${Number(last.TIME.slice(0, 4)) - 1}${last.TIME.slice(4)}`;
  return {
    value: num(last.DATA_VALUE),
    prev: r.length > 1 ? num(r.at(-2).DATA_VALUE) : null,
    year_ago: num(r.find((x) => x.TIME === ago)?.DATA_VALUE) || null,
    as_of: `${last.TIME.slice(0, 4)}-${last.TIME.slice(4)}-01`,
  };
}

/** ECOS 행 목록 → 최근 12달 흐름 [{ t: "2026-10", v: 143.64 }, …] (16장 그래프) */
export function parseSeries(rows) {
  return (rows ?? [])
    .filter((x) => /^\d{6}$/.test(x?.TIME) && Number.isFinite(num(x.DATA_VALUE)))
    .sort((a, b) => a.TIME.localeCompare(b.TIME))
    .slice(-12)
    .map((x) => ({ t: `${x.TIME.slice(0, 4)}-${x.TIME.slice(4)}`, v: num(x.DATA_VALUE) }));
}

/** 한국은행 ECOS에서 소재 물가 하나 (최근 15달을 받아 계산) */
export async function fetchIndex(fetchImpl, apiKey, item, now, wait = RETRY_WAIT_MS, { series = false } = {}) {
  const url = `${ECOS_URL}/${encodeURIComponent(apiKey)}/json/kr/1/20/404Y014/M/${monthsBack(now, 15)}/${monthsBack(now, 0)}/${item.code}`;
  const res = await fetchRetry(fetchImpl, url, '한국은행', wait);
  const j = await readJson(res);
  if (!res.ok) throw new Error(`응답 ${res.status}`);
  // 오류 문장은 첫 문장만("인증키가 유효하지 않습니다."). 뒤 안내까지 실으면 카톡에서 잘린다(15장 시험)
  if (!j.StatisticSearch) throw new Error(String(j.RESULT?.MESSAGE ?? j.RESULT?.CODE ?? '알 수 없는 응답').split(/(?<=[.!?])\s/)[0].trim().slice(0, 60));
  const row = { key: item.key, name: item.name, unit: '2020=100', source: ECOS_SOURCE, ...parseIndex(j.StatisticSearch.row) };
  return series ? { ...row, series: parseSeries(j.StatisticSearch.row) } : row;
}

/** 수출입은행 응답의 result 값 (공식 안내: 1 성공, 2 데이터 코드 오류, 3 인증키 오류, 4 하루 호출 한도 넘음) */
const EXIM_RESULT = { 2: '데이터 코드 오류', 3: '인증키 오류', 4: '하루 호출 한도를 넘었습니다' };

/** 수출입은행 응답(하루치) → 한 통화의 매매기준율. 그날 값이 없으면(주말·오전 11시 전) null */
export function parseRate(list, cur) {
  if (!Array.isArray(list)) throw new Error('알 수 없는 응답');
  if (!list.length) return null;
  const bad = list.find((x) => x?.result !== 1 && x?.result !== '1');
  if (bad) throw new Error(EXIM_RESULT[bad.result] ?? `result ${bad.result}`);
  const v = num(list.find((x) => x?.cur_unit === cur)?.deal_bas_r);
  return Number.isFinite(v) ? v : null;
}
export const parseUsd = (list) => parseRate(list, 'USD');

/** 환율 항목. cur는 수출입은행 응답의 cur_unit. 엔은 100엔 기준, 위안은 역외 위안(CNH)으로 나온다 */
export const USD = { key: 'usd', name: '미국 달러', cur: 'USD' };
export const MORE_RATES = [
  { key: 'jpy', name: '일본 엔(100엔)', cur: 'JPY(100)' },
  { key: 'cny', name: '중국 위안', cur: 'CNH' },
];

/**
 * 수출입은행에서 환율 여러 개. 오늘부터 거슬러 올라가 값이 있는 두 영업일을 찾는다(최신, 전 영업일).
 * 하루치 응답에 모든 통화가 들어 있어 통화가 늘어도 부르는 횟수는 같다
 */
export async function fetchRates(fetchImpl, apiKey, now, items, wait = RETRY_WAIT_MS) {
  const found = [];
  for (let back = 0; back < RATE_LOOKBACK_DAYS && found.length < 2; back++) {
    const day = ymd(kst(now, back));
    const res = await fetchRetry(fetchImpl, `${EXIM_URL}?authkey=${encodeURIComponent(apiKey)}&searchdate=${day}&data=AP01`, '수출입은행', wait);
    if (!res.ok) throw new Error(`응답 ${res.status}`);
    const list = await readJson(res);
    const v = parseRate(list, items[0].cur);
    if (v !== null) found.push({ list, day });
  }
  if (!found.length) throw new Error(`최근 ${RATE_LOOKBACK_DAYS}일 동안 값이 없습니다`);
  const d = found[0].day;
  return items.map((it) => {
    const value = parseRate(found[0].list, it.cur);
    if (value === null) throw new Error(`${it.name} 값이 응답에 없습니다`);
    return {
      key: it.key, name: it.name, unit: '원', source: EXIM_SOURCE,
      value, prev: found[1] ? parseRate(found[1].list, it.cur) : null, year_ago: null,
      as_of: `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6)}`,
    };
  });
}

/** 수출입은행에서 달러 환율 (15장) */
export const fetchUsd = async (fetchImpl, apiKey, now, wait = RETRY_WAIT_MS) => (await fetchRates(fetchImpl, apiKey, now, [USD], wait))[0];

/** 소재 가격·환율을 받아 저장한다. 하나가 실패해도 나머지는 저장한다. 실패한 것의 목록을 돌려준다 */
async function updateMarket(deps, now) {
  const rows = [];
  const failed = [];
  const ecosKey = deps.env('ECOS_API_KEY');
  const eximKey = deps.env('KOREAEXIM_API_KEY');
  const wait = deps.retryWaitMs ?? RETRY_WAIT_MS;
  // 실패 문장은 scrub을 거쳐서만 남긴다(주소·키가 카톡·응답·로그에 남지 않게)
  const fail = (name, e) => failed.push(`${name}: ${scrub(e?.message ?? e, [ecosKey, eximKey])}`);
  for (const item of MARKET_ITEMS) {
    if (!ecosKey) { failed.push(`${item.name}: 함수 Secrets에 ECOS_API_KEY가 없습니다`); continue; }
    try { rows.push(await fetchIndex(deps.fetchImpl, ecosKey, item, now, wait)); } catch (e) { fail(item.name, e); }
  }
  if (!eximKey) failed.push('달러 환율: 함수 Secrets에 KOREAEXIM_API_KEY가 없습니다');
  else {
    try { rows.push(await fetchUsd(deps.fetchImpl, eximKey, now, wait)); } catch (e) { fail('달러 환율', e); }
  }
  if (rows.length) {
    const saved = await deps.rpc('market_save', { rows });
    if (saved.error) failed.push(`저장 실패: ${saved.error.message}`);
  }
  return { saved: rows.map((r) => r.key), failed };
}

// ───────── 16장: 시장 정보 페이지(소재값 흐름, 엔·위안) ─────────
/**
 * 시장 정보 페이지에만 더 싣는 소재 물가(15장 MARKET_ITEMS 다음에). 코드는 같은 통계표 404Y014의 항목 코드.
 * 다른 업종이면 한국은행 ECOS에서 우리 소재에 가까운 항목으로 바꾼다(16장 🔁). 예: 열연강판 307125AA, 금속주물 3073AA
 * 업계 신문 기사(RSS)는 싣지 않는다(2026-12-09): 회원 전용 기사·자동 수집 금지 약관을 신문마다 따져야 하고, 손님이 견적 전에 보는 것은 소재값이다
 */
export const INFO_ITEMS = [
  { key: 'copper', name: '동(구리)1차제품', code: '307221AA' },
  { key: 'coldrolled', name: '냉간압연강재', code: '30713AA' },
];

/** 시장 정보 페이지용 값을 받아 저장한다. 하나가 실패해도 나머지는 저장한다 */
async function updateInfo(deps, now) {
  const rows = [];
  const failed = [];
  const ecosKey = deps.env('ECOS_API_KEY');
  const eximKey = deps.env('KOREAEXIM_API_KEY');
  const wait = deps.retryWaitMs ?? RETRY_WAIT_MS;
  const fail = (name, e) => failed.push(`${name}: ${scrub(e?.message ?? e, [ecosKey, eximKey])}`);
  for (const item of [...MARKET_ITEMS, ...INFO_ITEMS]) {
    if (!ecosKey) { failed.push(`${item.name}: 함수 Secrets에 ECOS_API_KEY가 없습니다`); continue; }
    try { rows.push(await fetchIndex(deps.fetchImpl, ecosKey, item, now, wait, { series: true })); } catch (e) { fail(`${item.name} 흐름`, e); }
  }
  if (!eximKey) failed.push('엔·위안 환율: 함수 Secrets에 KOREAEXIM_API_KEY가 없습니다');
  else {
    try { rows.push(...(await fetchRates(deps.fetchImpl, eximKey, now, MORE_RATES, wait))); } catch (e) { fail('엔·위안 환율', e); }
  }
  if (rows.length) {
    const saved = await deps.rpc('market_save', { rows });
    if (saved.error) failed.push(`저장 실패: ${saved.error.message}`);
  }
  return { saved: rows.map((r) => r.key), failed };
}

/** 갱신 실패 카톡. 홈페이지에는 옛 값이 기준일과 함께 그대로 보인다 */
export function buildMarketAlert(failed, siteUrl, { title = '소재·환율 갱신 실패', page = '/contact/' } = {}) {
  const url = `${siteUrl.replace(/\/+$/, '')}${page}`;
  const lines = [title, ...failed.map((f) => `- ${clip(f, 60)}`), '홈페이지에는 전에 받은 값이 기준일과 함께 보입니다.'];
  return { object_type: 'text', text: lines.join('\n').slice(0, KAKAO_TEXT_MAX), link: { web_url: url, mobile_web_url: url }, button_title: '홈페이지 열기' };
}

/**
 * 한 번의 호출을 처리한다. deps = { fetchImpl, env(이름), rpc(함수 이름, 인자) → { data, error },
 *   signUrl(위치, 초, 파일 이름) → 내려받기 주소, removeFiles(위치 목록) }
 * INSERT: 토큰 갱신 → 새 토큰 저장 → 문의 카톡 → 도면마다 카톡 → 알림 시각 찍기
 * KEEPALIVE: 토큰만 갱신. DRAWINGS: 도면 지우기·정리 → (있으면) 3일 전 알림
 * MARKET(15장): 소재 가격·환율 받아 저장 → (실패가 있으면) 카톡. deps.now()가 있으면 그 시각을 쓴다(시험용)
 * INFO(16장): 소재값 12달 흐름, 엔·위안 환율 받아 저장 → (실패가 있으면) 카톡
 */
export async function handle(payload, deps) {
  const type = payload?.type;
  const record = type === 'INSERT' && payload.record?.no ? payload.record : null;
  if (!record && !['KEEPALIVE', 'DRAWINGS', 'MARKET', 'INFO'].includes(type)) return { status: 400, body: { ok: false, reason: 'ignored' } };

  const clientId = deps.env('KAKAO_REST_API_KEY');
  const siteUrl = deps.env('SITE_URL');
  if (!clientId || !siteUrl) return { status: 500, body: { ok: false, reason: '함수 Secrets에 KAKAO_REST_API_KEY / SITE_URL이 없습니다' } };
  const label = record ? ` (${record.no})` : { DRAWINGS: ' (도면 정리)', MARKET: ' (소재·환율)', INFO: ' (시장 정보)' }[type] ?? ' (토큰 갱신)';

  try {
    let reminders = [];
    let marketFailed = [];
    if (type === 'MARKET' || type === 'INFO') {
      const m = await (type === 'INFO' ? updateInfo : updateMarket)(deps, deps.now?.() ?? new Date());
      if (!m.failed.length) return { status: 200, body: { ok: true, saved: m.saved } };
      marketFailed = m.failed;
    }
    if (type === 'DRAWINGS') {
      const r = await cleanUpDrawings(deps);
      reminders = r.remind;
      if (!reminders.length) return { status: 200, body: { ok: true, deleted: r.deleted, orphans: r.orphans, reminded: 0 } };
    }

    const got = await deps.rpc('kakao_token_get', {});
    if (got.error) return { status: 500, body: { ok: false, reason: `토큰을 읽지 못했습니다: ${got.error.message}` } };
    if (!got.data) return { status: 500, body: { ok: false, reason: '카카오 토큰이 없습니다 (13장 3단계: npm run kakao-token)' } };

    const t = await refreshAccessToken(deps.fetchImpl, {
      clientId,
      clientSecret: deps.env('KAKAO_CLIENT_SECRET') || undefined,
      refreshToken: got.data,
    });
    // 카톡을 보내기 전에 새 토큰부터 저장한다. 보내기가 실패해도 토큰을 잃지 않게
    if (t.refreshToken) {
      const saved = await deps.rpc('kakao_token_save', { token: t.refreshToken });
      if (saved.error) throw new Error(`새 토큰 저장 실패: ${saved.error.message}`);
    }
    if (record) {
      const drawings = await drawingsOf(deps, record.no);
      await sendToMe(deps.fetchImpl, t.accessToken, buildMessage(record, siteUrl, drawings));
      for (const f of drawings.files) {
        const url = await deps.signUrl(f.path, DRAWING_LINK_DAYS * DAY, downloadName(record.no, f.seq, f.path));
        await sendToMe(deps.fetchImpl, t.accessToken, buildDrawingMessage({ ...f, no: record.no, total: drawings.files.length }, url, siteUrl));
      }
      await deps.rpc('inquiry_mark_notified', { inquiry_no: record.no });
    }
    for (const f of reminders) {
      const url = await deps.signUrl(f.path, REMIND_LINK_DAYS * DAY, downloadName(f.inquiry_no, f.seq, f.path));
      await sendToMe(deps.fetchImpl, t.accessToken, buildDrawingMessage({ ...f, no: f.inquiry_no }, url, siteUrl, { remind: true }));
      await deps.rpc('drawing_mark', { drawing_path: f.path, what: 'reminded' });
    }
    if (marketFailed.length) {
      const alert = type === 'INFO' ? buildMarketAlert(marketFailed, siteUrl, { title: '시장 정보 갱신 실패', page: '/info/' }) : buildMarketAlert(marketFailed, siteUrl);
      await sendToMe(deps.fetchImpl, t.accessToken, alert);
      return { status: 502, body: { ok: false, failed: marketFailed } };
    }
    return { status: 200, body: { ok: true } };
  } catch (e) {
    const msg = scrub(e?.message ?? e, [deps.env('ECOS_API_KEY'), deps.env('KOREAEXIM_API_KEY'), deps.env('KAKAO_CLIENT_SECRET'), clientId]);
    console.error(`notify-inquiry 실패${label}: ${msg}`);
    return { status: 502, body: { ok: false, error: msg } };
  }
}

export default {
  fetch: withSupabase({ auth: 'secret' }, async (req, ctx) => {
    const payload = await req.json().catch(() => ({}));
    const drawings = () => ctx.supabaseAdmin.storage.from('drawings');
    const r = await handle(payload, {
      fetchImpl: fetch,
      env: (name) => Deno.env.get(name),
      rpc: (name, args) => ctx.supabaseAdmin.rpc(name, args),
      // 받아지는 파일 이름을 정한다(downloadName: 접수 번호-순번.형식)
      signUrl: async (path, seconds, name) => {
        const { data, error } = await drawings().createSignedUrl(path, seconds, { download: name || true });
        if (error) throw new Error(`도면 링크를 만들지 못했습니다: ${error.message}`);
        return data.signedUrl;
      },
      removeFiles: async (paths) => {
        const { error } = await drawings().remove(paths);
        if (error) throw new Error(`도면을 지우지 못했습니다: ${error.message}`);
      },
    });
    return Response.json(r.body, { status: r.status });
  }),
};
