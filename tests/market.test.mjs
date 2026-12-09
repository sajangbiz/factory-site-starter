// 15장 소재 가격·환율 검사. 한국은행·수출입은행·카카오·Supabase에 실제로 접속하지 않고 가짜 응답으로 확인한다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadNotify } from '../scripts/lib/notify.mjs';
import { build, loadSite } from '../scripts/build.mjs';
import { change, describe, isStale } from '../public/market.js';

const N = await loadNotify();
const SITE = 'https://example-factory.com';
const NOW = new Date('2026-12-07T02:30:00Z'); // 월요일 한국 오전 11시 30분
const ECOS_KEY = 'ecos-secret-123';
const EXIM_KEY = 'exim-secret-456';
const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const ecosRows = (code, values) => values.map(([TIME, DATA_VALUE]) => ({ ITEM_CODE1: code, TIME, DATA_VALUE }));
const STEEL = ecosRows('3071AA', [['202510', '130.10'], ['202601', '131.35'], ['202609', '143.62'], ['202610', '143.64']]);
const ALU = ecosRows('307222AA', [['202510', '150.00'], ['202609', '166.2'], ['202610', '159.81']]);
const usdDay = (rate) => [{ result: 1, cur_unit: 'JPY(100)', deal_bas_r: '930.1' }, { result: 1, cur_unit: 'USD', deal_bas_r: rate }];
/** 한국 날짜별 수출입은행 응답. 없는 날은 빈 목록(주말·오전 11시 전) */
const EXIM_DAYS = { 20261207: usdDay('1,380.50'), 20261204: usdDay('1,384.20') };

function fakes({ ecos = { '3071AA': STEEL, '307222AA': ALU }, exim = EXIM_DAYS, env = {}, eximResult = null } = {}) {
  const calls = [];
  const sent = [];
  const e = { KAKAO_REST_API_KEY: 'rest-key', SITE_URL: SITE, ECOS_API_KEY: ECOS_KEY, KOREAEXIM_API_KEY: EXIM_KEY, ...env };
  return {
    calls,
    sent,
    deps: {
      now: () => NOW,
      retryWaitMs: 0,
      env: (k) => e[k],
      rpc: async (name, args) => {
        calls.push(['rpc', name, args]);
        if (name === 'kakao_token_get') return { data: 'refresh', error: null };
        return { data: null, error: null };
      },
      fetchImpl: async (url, init) => {
        calls.push(['fetch', url]);
        if (url.startsWith('https://ecos.bok.or.kr/')) {
          const code = url.split('/').at(-1);
          return ecos[code] ? json(200, { StatisticSearch: { list_total_count: ecos[code].length, row: ecos[code] } }) : json(200, { RESULT: { CODE: 'INFO-200', MESSAGE: '해당하는 데이터가 없습니다.' } });
        }
        if (url.startsWith('https://oapi.koreaexim.go.kr/')) {
          if (eximResult) return json(200, [{ result: eximResult, cur_unit: null }]);
          return json(200, exim[new URL(url).searchParams.get('searchdate')] ?? []);
        }
        const body = new URLSearchParams(init.body);
        if (url.includes('/oauth/token')) return json(200, { access_token: 'access' });
        if (url.includes('/talk/memo/')) sent.push(JSON.parse(body.get('template_object')));
        return json(200, { result_code: 0 });
      },
    },
  };
}

test('소재 물가: 최신 값, 전월, 1년 전 같은 달, 기준일(그달 1일)을 고른다', () => {
  const r = N.parseIndex(STEEL);
  assert.deepEqual(r, { value: 143.64, prev: 143.62, year_ago: 130.1, as_of: '2026-10-01' });
  assert.equal(N.parseIndex(ecosRows('x', [['202610', '10']])).prev, null);
  assert.throws(() => N.parseIndex([]), /값이 없습니다/);
});

test('달 계산은 한국 날짜로 하고 해를 넘긴다', () => {
  assert.equal(N.monthsBack(NOW, 0), '202612');
  assert.equal(N.monthsBack(NOW, 15), '202509');
  assert.equal(N.monthsBack(new Date('2026-12-31T15:30:00Z'), 0), '202701', '한국은 이미 1월 1일');
});

test('환율 응답: 빈 목록은 "그날 값 없음", 쉼표 숫자를 읽고, 오류 번호는 말로 바꾼다', () => {
  assert.equal(N.parseUsd([]), null);
  assert.equal(N.parseUsd(usdDay('1,380.50')), 1380.5);
  assert.throws(() => N.parseUsd([{ result: 3 }]), /인증키 오류/);
  assert.throws(() => N.parseUsd([{ result: 4 }]), /한도/);
  assert.throws(() => N.parseUsd({}), /알 수 없는/);
});

test('환율: 주말을 건너뛰어 최신 영업일과 전 영업일을 찾는다', async () => {
  const f = fakes();
  const r = await N.fetchUsd(f.deps.fetchImpl, EXIM_KEY, NOW);
  assert.deepEqual([r.value, r.prev, r.as_of], [1380.5, 1384.2, '2026-12-07']);
  assert.deepEqual(f.calls.map((c) => new URL(c[1]).searchParams.get('searchdate')), ['20261207', '20261206', '20261205', '20261204']);
});

test('환율: 오전 11시 전이라 오늘 값이 없으면 전 영업일 값을 쓴다', async () => {
  const f = fakes({ exim: { 20261204: usdDay('1,384.20'), 20261203: usdDay('1,379.00') } });
  const r = await N.fetchUsd(f.deps.fetchImpl, EXIM_KEY, NOW);
  assert.deepEqual([r.value, r.prev, r.as_of], [1384.2, 1379, '2026-12-04']);
});

test('MARKET: 모두 받으면 한 번에 저장하고 카톡은 보내지 않는다', async () => {
  const f = fakes();
  const r = await N.handle({ type: 'MARKET' }, f.deps);
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.saved, ['steel', 'aluminum', 'usd']);
  const save = f.calls.find((c) => c[1] === 'market_save');
  assert.equal(save[2].rows.length, 3);
  assert.equal(save[2].rows[0].source.includes('한국은행'), true);
  assert.equal(f.sent.length, 0);
  assert.ok(!f.calls.some((c) => c[1] === 'kakao_token_get'), '성공하면 카카오 토큰도 건드리지 않는다');
});

test('MARKET: 하나가 실패해도 나머지는 저장하고, 실패를 카톡으로 알린다', async () => {
  const f = fakes({ ecos: { '3071AA': STEEL } });
  const r = await N.handle({ type: 'MARKET' }, f.deps);
  assert.equal(r.status, 502);
  assert.deepEqual(f.calls.find((c) => c[1] === 'market_save')[2].rows.map((x) => x.key), ['steel', 'usd']);
  assert.equal(f.sent.length, 1);
  assert.match(f.sent[0].text, /^소재·환율 갱신 실패/);
  assert.match(f.sent[0].text, /알루미늄1차제품: 해당하는 데이터가 없습니다/);
  assert.ok(f.sent[0].text.length <= N.KAKAO_TEXT_MAX);
});

test('MARKET: 한국은행 오류는 첫 문장만 카톡에 싣는다 (긴 안내가 잘리지 않게)', async () => {
  const f = fakes();
  f.deps.fetchImpl = (orig => async (url, init) => url.startsWith('https://ecos.bok.or.kr/')
    ? json(200, { RESULT: { CODE: 'INFO-100', MESSAGE: '인증키가 유효하지 않습니다. 인증키를 확인하십시오! 인증키가 없는 경우 인증키를 신청하십시오!' } })
    : orig(url, init))(f.deps.fetchImpl);
  await N.handle({ type: 'MARKET' }, f.deps);
  assert.match(f.sent[0].text, /- 철강1차제품: 인증키가 유효하지 않습니다\.\n- 알루미늄1차제품: 인증키가 유효하지 않습니다\.\n/);
  assert.ok(!f.sent[0].text.includes('확인하십시오'));
});

test('MARKET: 인증키가 없거나 틀려도 키 값은 카톡·응답 어디에도 나오지 않는다', async () => {
  const f1 = fakes({ env: { ECOS_API_KEY: '', KOREAEXIM_API_KEY: '' } });
  const r1 = await N.handle({ type: 'MARKET' }, f1.deps);
  assert.match(f1.sent[0].text, /ECOS_API_KEY가 없습니다/);
  assert.match(f1.sent[0].text, /KOREAEXIM_API_KEY가 없습니다/);
  assert.ok(!f1.calls.some((c) => c[1] === 'market_save'), '받은 것이 없으면 저장하지 않는다(옛 값 그대로)');
  assert.equal(r1.status, 502);

  const f2 = fakes({ eximResult: 3 });
  const r2 = await N.handle({ type: 'MARKET' }, f2.deps);
  const all = JSON.stringify([f2.sent, r2.body]);
  assert.match(all, /인증키 오류/);
  for (const k of [ECOS_KEY, EXIM_KEY]) assert.ok(!all.includes(k), '키가 새지 않는다');
});

test('상자 글자: 물가는 전월·1년 전 %, 환율은 전 영업일 원, 화살표로', () => {
  const steel = { key: 'steel', name: '철강1차제품', value: 143.64, prev: 143.62, year_ago: 130.1, as_of: '2026-10-01', unit: '2020=100' };
  const d = describe(steel, '2026-12-07');
  assert.equal(d.value, '143.64 (2020년=100)');
  assert.equal(d.changes, '전월 대비 보합 · 1년 전 대비 ▲10.4%', '0.0%로 반올림되면 보합');
  assert.equal(d.asOf, '2026년 10월 기준');
  assert.equal(d.stale, false);
  const usd = { key: 'usd', name: '미국 달러', value: 1380.5, prev: 1384.2, year_ago: null, as_of: '2026-12-04', unit: '원' };
  assert.deepEqual(describe(usd, '2026-12-07'), { name: '미국 달러', value: '1,380.50원', changes: '전 영업일 대비 ▼3.70원', asOf: '2026년 12월 4일 기준', stale: false });
  assert.equal(change(5, 5, { percent: true }), '보합');
  assert.equal(change(143.64, 143.62, { percent: true }), '보합', '0.014%');
  assert.equal(change(100.1, 100, { percent: true }), '▲0.1%');
  assert.equal(change(1317.3, 1317.3), '보합');
  assert.equal(change(1317.31, 1317.3), '▲0.01원');
  assert.equal(change(5, null), '');
});

test('오래된 값: 환율은 7일, 물가는 90일이 넘으면 늦었다고 본다', () => {
  assert.equal(isStale({ unit: '원', as_of: '2026-11-30' }, '2026-12-07'), false);
  assert.equal(isStale({ unit: '원', as_of: '2026-11-29' }, '2026-12-07'), true);
  assert.equal(isStale({ unit: '2020=100', as_of: '2026-10-01' }, '2026-12-21'), false, '11월분이 12월 하순에 나오기 전');
  assert.equal(isStale({ unit: '2020=100', as_of: '2026-09-01' }, '2026-12-07'), true);
});

test('문의 페이지: market이 있으면 양식 위에 숨은 상자와 견적 원칙 문장이 나온다', () => {
  // 문의 양식이 켜져 있어야 상자가 나온다. 독자가 자기 값을 넣기 전에도 돌도록 시험용 주소·공개 키를 쓴다
  const base = { ...loadSite(), info: undefined }; // 시장 정보 페이지가 없을 때(15장 상태) 문의 페이지에 상자가 나온다
  // 시작 템플릿은 처리방침 빈칸과 market이 비어 있다(12·15장에서 채운다). 비어 있으면 시험용 값으로 채운다
  const privacy = { ...base.privacy, retention: base.privacy?.retention || '1년', manager: base.privacy?.manager || '대표', contact: base.privacy?.contact || 'contact@example.com', effective: base.privacy?.effective || '2026년 12월 3일' };
  const market = base.market ?? { note: '견적은 발행일 기준 14일 유효합니다. 재질·규격·수량이 바뀌면 다시 견적드립니다.' };
  const site = { ...base, privacy, market, inquiry: { ...base.inquiry, supabaseUrl: 'https://abcdefghijklmnopqrst.supabase.co', publishableKey: 'sb_publishable_test_only_key' } };
  const out = mkdtempSync(join(tmpdir(), 'site-'));
  build({ site, out });
  const h = readFileSync(join(out, 'contact/index.html'), 'utf8');
  assert.match(h, /<section id="market" class="market" data-url="https:\/\/[a-z0-9]{20}\.supabase\.co" data-key="sb_publishable_[^"]+" hidden>/);
  assert.ok(h.includes('견적은 발행일 기준 14일 유효합니다.'));
  assert.ok(h.includes('<script type="module" src="/market.js">'));
  assert.ok(h.indexOf('id="market"') < h.indexOf('id="inquiry"'), '양식보다 위');
  assert.ok(!readFileSync(join(out, 'index.html'), 'utf8').includes('id="market"'), '첫 화면에는 없다');

  const o2 = mkdtempSync(join(tmpdir(), 'site-'));
  build({ site: { ...site, market: undefined }, out: o2 });
  assert.ok(!readFileSync(join(o2, 'contact/index.html'), 'utf8').includes('id="market"'), 'market을 비우면 상자 없음');
  assert.throws(() => build({ site: { ...site, market: { note: ' ' } }, out: o2 }), /market\.note/);
});

test('market.sql: 방문자는 읽기만, 저장은 서버만, 평일 한국 11시 50분', () => {
  const sql = readFileSync(new URL('../supabase/market.sql', import.meta.url), 'utf8');
  assert.match(sql, /revoke all on public\.market_data from anon, authenticated;/);
  assert.match(sql, /grant select on public\.market_data to anon;/);
  assert.doesNotMatch(sql, /grant (insert|update|delete|all)[^;]*market_data[^;]*anon/);
  assert.match(sql, /revoke all on function public\.market_save\(jsonb\) from public, anon, authenticated;/);
  assert.match(sql, /grant execute on function public\.market_save\(jsonb\) to service_role;/);
  assert.match(sql, /cron\.schedule\('market-daily', '50 2 \* \* 1-5'/);
});

test('주소·키 지우기: 주소와 authkey, 키 값이 남지 않는다', () => {
  const raw = `error sending request for url (https://oapi.koreaexim.go.kr/site/program/financial/exchangeJSON?authkey=${EXIM_KEY}&searchdate=20261208&data=AP01)`;
  const s = N.scrub(raw, [EXIM_KEY]);
  assert.ok(!s.includes(EXIM_KEY) && !s.includes('koreaexim') && !s.includes('authkey=' + EXIM_KEY));
  assert.equal(N.scrub(`키 ${ECOS_KEY} 오류`, [ECOS_KEY]), '키 *** 오류');
});

test('연결 실패: 다시 시도해서 되면 그대로 받는다', async () => {
  const f = fakes();
  let left = 2;
  const orig = f.deps.fetchImpl;
  f.deps.fetchImpl = async (url, init) => {
    if (url.startsWith('https://oapi.koreaexim.go.kr/') && left-- > 0) throw new TypeError(`error sending request for url (${url})`);
    return orig(url, init);
  };
  const r = await N.handle({ type: 'MARKET' }, f.deps);
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.saved, ['steel', 'aluminum', 'usd']);
});

test('연결 실패: 끝내 안 되면 쉬운 문장만 남기고 주소·키는 카톡·응답·로그 어디에도 없다', async () => {
  const f = fakes();
  const orig = f.deps.fetchImpl;
  let tries = 0;
  f.deps.fetchImpl = async (url, init) => {
    if (url.startsWith('https://oapi.koreaexim.go.kr/')) { tries++; throw new TypeError(`error sending request for url (${url})`); }
    if (url.startsWith('https://ecos.bok.or.kr/')) throw new TypeError(`error sending request for url (${url})`);
    return orig(url, init);
  };
  const logs = [];
  const err = console.error;
  console.error = (...a) => logs.push(a.join(' '));
  let r;
  try { r = await N.handle({ type: 'MARKET' }, f.deps); } finally { console.error = err; }
  assert.equal(r.status, 502);
  assert.equal(tries, N.CONNECT_TRIES, '정해진 횟수만 다시 한다');
  assert.match(f.sent[0].text, /달러 환율: 수출입은행 서버에 연결하지 못했습니다/);
  assert.match(f.sent[0].text, /철강1차제품: 한국은행 서버에 연결하지 못했습니다/);
  const all = JSON.stringify([f.sent, r.body, logs]);
  for (const k of [ECOS_KEY, EXIM_KEY, 'authkey', 'koreaexim', 'ecos.bok']) assert.ok(!all.includes(k), `${k}가 새지 않는다`);
});

test('그 밖의 실패 응답·로그에도 키가 남지 않는다', async () => {
  const f = fakes();
  f.deps.rpc = async (name) => { if (name === 'kakao_token_get') throw new Error(`실패 https://x.example/?authkey=${EXIM_KEY} ${ECOS_KEY}`); return { data: null, error: null }; };
  f.deps.fetchImpl = async () => { throw new Error('down'); };
  const logs = [];
  const err = console.error;
  console.error = (...a) => logs.push(a.join(' '));
  let r;
  try { r = await N.handle({ type: 'KEEPALIVE' }, f.deps); } finally { console.error = err; }
  assert.equal(r.status, 502);
  const all = JSON.stringify([r.body, logs]);
  for (const k of [ECOS_KEY, EXIM_KEY, 'x.example']) assert.ok(!all.includes(k));
});
