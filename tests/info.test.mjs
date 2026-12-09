// 16장 시장 정보 페이지 검사. 한국은행·수출입은행·카카오·Supabase에 실제로 접속하지 않고 가짜 응답으로 확인한다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loadNotify } from '../scripts/lib/notify.mjs';
import { spark, stripText, describe, summary, ORDER } from '../public/market.js';
import { existsSync } from 'node:fs';

const N = await loadNotify();
const NOW = new Date('2026-12-09T02:40:00Z'); // 수요일 한국 오전 11시 40분
const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const months = (code, from, vals) => vals.map((v, i) => {
  const t = from + i; // 202512부터 한 달씩
  const y = Math.floor((t - 1) / 12);
  const m = ((t - 1) % 12) + 1;
  return { ITEM_CODE1: code, TIME: `${y}${String(m).padStart(2, '0')}`, DATA_VALUE: String(v) };
});
// 2025년 8월 ~ 2026년 10월(15달)
const START = 2025 * 12 + 8;
const STEEL = months('3071AA', START, [130, 131, 130.5, 132, 133, 134, 135, 136, 138, 139, 140, 141, 142, 143.62, 143.64]);
const ALU = months('307222AA', START, [150, 151, 152, 150, 149, 151, 153, 155, 158, 160, 162, 164, 166, 166.2, 159.81]);
const COPPER = months('307221AA', START, [120, 121, 122, 124, 125, 127, 128, 130, 131, 133, 135, 136, 138, 139, 140]);
const COLD = months('30713AA', START, [110, 110, 111, 111, 110, 110, 111, 111, 110, 111, 111, 110, 111, 111, 111]);
const day = (usd, jpy, cny) => [
  { result: 1, cur_unit: 'USD', deal_bas_r: usd },
  { result: 1, cur_unit: 'JPY(100)', deal_bas_r: jpy },
  { result: 1, cur_unit: 'CNH', deal_bas_r: cny },
];
const EXIM = { 20261209: day('1,315.20', '880.10', '185.30'), 20261208: day('1,317.30', '882.50', '185.10') };

function fakes({ env = {} } = {}) {
  const calls = [];
  const sent = [];
  const e = { KAKAO_REST_API_KEY: 'rest-key', SITE_URL: 'https://example-factory.com', ECOS_API_KEY: 'ecos-secret-123', KOREAEXIM_API_KEY: 'exim-secret-456', ...env };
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
          const rows = { '3071AA': STEEL, '307222AA': ALU, '307221AA': COPPER, '30713AA': COLD }[url.split('/').at(-1)];
          return json(200, { StatisticSearch: { list_total_count: rows.length, row: rows } });
        }
        if (url.startsWith('https://oapi.koreaexim.go.kr/')) return json(200, EXIM[new URL(url).searchParams.get('searchdate')] ?? []);
        const b = new URLSearchParams(init?.body);
        if (url.includes('/oauth/token')) return json(200, { access_token: 'access' });
        if (url.includes('/talk/memo/')) sent.push(JSON.parse(b.get('template_object')));
        return json(200, { result_code: 0 });
      },
    },
  };
}

test('소재값 흐름: 최근 12달만, 옛 달부터', () => {
  const s = N.parseSeries(STEEL);
  assert.equal(s.length, 12);
  assert.deepEqual(s[0], { t: '2025-11', v: 132 });
  assert.deepEqual(s.at(-1), { t: '2026-10', v: 143.64 });
});

test('INFO: 흐름 붙은 소재값(철강·알루미늄·구리·냉연), 엔·위안을 저장하고, 신문 기사는 가져오지 않는다', async () => {
  const f = fakes();
  const r = await N.handle({ type: 'INFO' }, f.deps);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const market = f.calls.find((c) => c[1] === 'market_save')[2].rows;
  assert.deepEqual(market.map((x) => x.key), ['steel', 'aluminum', 'copper', 'coldrolled', 'jpy', 'cny']);
  assert.ok(market.slice(0, 4).every((x) => x.series.length === 12));
  assert.equal(market[2].name, '동(구리)1차제품');
  assert.equal(market[4].value, 880.1);
  assert.equal(market[4].prev, 882.5);
  assert.equal(market[4].name, '일본 엔(100엔)');
  assert.equal(market[5].value, 185.3);
  assert.equal(market[5].as_of, '2026-12-09');
  assert.ok(!market.some((x) => x.key === 'usd'), '달러는 15장 MARKET이 맡는다');
  const hosts = new Set(f.calls.filter((c) => c[0] === 'fetch').map((c) => new URL(c[1]).host));
  assert.deepEqual([...hosts].sort(), ['ecos.bok.or.kr', 'oapi.koreaexim.go.kr'], '신문사에는 접속하지 않는다(업계 소식은 뺐다 2026-12-09)');
  assert.ok(!f.calls.some((c) => c[1] === 'industry_news_save'));
  assert.equal(N.NEWS_FEEDS, undefined);
  assert.equal(f.sent.length, 0);
});

test('INFO: 인증키가 없으면 실패를 카톡으로 알리고(시장 정보 페이지 링크), 키 값은 어디에도 나오지 않는다', async () => {
  const f = fakes({ env: { ECOS_API_KEY: '', KOREAEXIM_API_KEY: '' } });
  const r = await N.handle({ type: 'INFO' }, f.deps);
  assert.equal(r.status, 502);
  assert.ok(!f.calls.some((c) => c[1] === 'market_save'));
  assert.match(f.sent[0].text, /^시장 정보 갱신 실패\n/);
  assert.match(f.sent[0].text, /ECOS_API_KEY가 없습니다/);
  assert.equal(f.sent[0].link.web_url, 'https://example-factory.com/info/');
  const all = JSON.stringify([r, f.sent]);
  assert.ok(!all.includes('ecos-secret') && !all.includes('exim-secret'));
});

test('MARKET(15장)은 그대로: 달러·철강·알루미늄만, 흐름은 보내지 않는다', async () => {
  const f = fakes();
  const r = await N.handle({ type: 'MARKET' }, f.deps);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const rows = f.calls.find((c) => c[1] === 'market_save')[2].rows;
  assert.deepEqual(rows.map((x) => x.key), ['steel', 'aluminum', 'usd']);
  assert.ok(rows.every((x) => !('series' in x)));
});

test('그래프 점: 120×36 칸 안, 최저·최고 설명, 값이 하나뿐이면 그리지 않는다', () => {
  const g = spark([{ t: '2025-11', v: 132 }, { t: '2026-05', v: 140 }, { t: '2026-10', v: 143.64 }]);
  const pts = g.points.split(' ').map((p) => p.split(',').map(Number));
  assert.equal(pts.length, 3);
  assert.ok(pts.every(([x, y]) => x >= 0 && x <= 120 && y >= 0 && y <= 36));
  assert.ok(pts[0][1] > pts[2][1], '오른 값은 위로');
  assert.equal(g.label, '2025년 11월~2026년 10월 흐름: 최저 132.00, 최고 143.64');
  assert.equal(spark([{ t: '2026-10', v: 1 }]), null);
  assert.equal(spark(undefined), null);
});

test('info.sql: 저장은 서버만, 평일 한국 11시 40분, 흐름 칸은 15장 갱신이 지우지 않는다, 업계 소식 표는 없다', () => {
  const sql = readFileSync(new URL('../supabase/info.sql', import.meta.url), 'utf8');
  assert.match(sql, /add column if not exists series jsonb/);
  assert.match(sql, /series = coalesce\(excluded\.series, public\.market_data\.series\)/);
  assert.doesNotMatch(sql, /grant (insert|update|delete|all)[^;]*anon/);
  assert.match(sql, /revoke all on function public\.market_save\(jsonb\) from public, anon, authenticated;/);
  assert.match(sql, /grant execute on function public\.market_save\(jsonb\) to service_role;/);
  assert.doesNotMatch(sql, /create table[^;]*industry_news/);
  assert.match(sql, /cron\.schedule\('info-daily', '40 2 \* \* 1-5'/);
  assert.ok(!existsSync(new URL('../public/info.js', import.meta.url)), '업계 소식 화면 코드도 없다');
});

test('첫 화면 띠: 철강(1년 전 대비)·달러·기준일, 늦어진 값은 빼고, 실을 것이 없으면 띄우지 않는다', () => {
  const rows = [
    { key: 'steel', value: 143.64, prev: 143.62, year_ago: 130.7, as_of: '2026-10-01', unit: '2020=100' },
    { key: 'usd', value: 1315.2, prev: 1317.3, as_of: '2026-12-08', unit: '원' },
  ];
  assert.equal(stripText(rows, '2026-12-09'), '철강 143.64 (1년 전보다 ▲9.9%) · 달러 1,315.20원 · 12월 8일 기준');
  assert.equal(stripText(rows, '2026-12-20'), '철강 143.64 (1년 전보다 ▲9.9%)', '달러가 7일 넘게 멈추면 뺀다');
  assert.equal(stripText([], '2026-12-09'), null);
  assert.equal(stripText(undefined, '2026-12-09'), null);
});

test('소재값 요약 한 줄: 같은 말을 줄마다 되풀이하지 않고, 오른 폭을 범위로 한 번만 말한다', () => {
  const row = (key, name, value, year_ago) => ({ key, name, value, prev: value, year_ago, as_of: '2026-10-01', unit: '2020=100' });
  const usd = { key: 'usd', name: '미국 달러', value: 1315.2, prev: 1317.3, as_of: '2026-12-08', unit: '원' };
  const four = [row('steel', '철강1차제품', 143.64, 130.65), row('aluminum', '알루미늄1차제품', 159.81, 139.49), row('copper', '동(구리)1차제품', 202.32, 169.75), row('coldrolled', '냉간압연강재', 151.93, 139.96), usd];
  assert.equal(summary(four), '소재 4가지 모두 1년 전보다 올랐습니다(냉연 ▲8.6% ~ 구리 ▲19.2%). 소재 비중이 큰 품목은 견적에 반영될 수 있습니다.');
  assert.equal(summary([row('steel', '철강1차제품', 120, 130)]), '철강이 1년 전보다 내렸습니다(▼7.7%). 소재 비중이 큰 품목은 견적에 반영될 수 있습니다.');
  assert.equal(summary([row('steel', '철강1차제품', 131, 130), row('copper', '동(구리)1차제품', 101, 100)]), '소재 2가지 모두 1년 전과 큰 차이가 없습니다(3% 안).');
  assert.equal(
    summary([row('steel', '철강1차제품', 143.64, 130.65), row('aluminum', '알루미늄1차제품', 120, 130), row('copper', '동(구리)1차제품', 101, 100)]),
    '1년 전보다 오른 소재: 철강 ▲9.9%. 내린 소재: 알루미늄 ▼7.7%. 큰 차이 없음: 구리. 소재 비중이 큰 품목은 견적에 반영될 수 있습니다.',
  );
  assert.equal(summary([usd]), '', '환율만 있으면 요약 없음');
  assert.equal(summary([{ ...row('steel', '철강1차제품', 131, null) }]), '');
  assert.equal(summary(undefined), '');
  assert.ok(!('hint' in describe(four[0], '2026-12-09')), '줄마다 붙던 풀이는 없앴다');
  assert.deepEqual(ORDER.slice(0, 4), ['steel', 'aluminum', 'copper', 'coldrolled'], '소재값이 환율보다 위');
});
