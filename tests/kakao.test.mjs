// 13장 카톡 알림 검사. 카카오·Supabase에 실제로 접속하지 않고, 가짜 응답으로 순서와 지킬 것을 확인한다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { loadNotify } from '../scripts/lib/notify.mjs';
import { authorizeUrl, exchangeCode, REDIRECT_URI, tokenSql } from '../scripts/kakao-token.mjs';

const N = await loadNotify();
const SITE = 'https://example-factory.com';
const RECORD = {
  no: 'Q-20261206-0001', name: '시험', phone: '010-0000-0000', email: null, item: '알루미늄 브래킷',
  company: '시험상사', quantity: '시제품 2개', due: '3월 말', memo: '도면은 메일로 보내겠습니다',
};
const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

/** 가짜 카카오 + 가짜 Supabase. 부른 순서를 calls에 남긴다 */
function fakes({ newRefresh = undefined, sendOk = true, token = 'old-refresh', tokenError = null, drawings = null, daily = null } = {}) {
  const calls = [];
  const sent = [];
  const env = { KAKAO_REST_API_KEY: 'rest-key', KAKAO_CLIENT_SECRET: 'client-secret', SITE_URL: SITE };
  return {
    calls,
    sent,
    deps: {
      env: (k) => env[k],
      rpc: async (name, args) => {
        calls.push(['rpc', name, args]);
        if (name === 'kakao_token_get') return tokenError ? { data: null, error: { message: tokenError } } : { data: token, error: null };
        if (name === 'inquiry_drawings_get') return { data: drawings, error: null };
        if (name === 'drawings_daily_list') return { data: daily, error: null };
        return { data: null, error: null };
      },
      signUrl: async (path, seconds, name) => {
        calls.push(['sign', path, seconds, name]);
        return `https://x.supabase.co/storage/v1/object/sign/drawings/${path}?token=t`;
      },
      removeFiles: async (paths) => {
        calls.push(['remove', paths]);
      },
      fetchImpl: async (url, init) => {
        const body = new URLSearchParams(init.body);
        calls.push(['fetch', url, body]);
        if (url.includes('/talk/memo/')) sent.push(JSON.parse(body.get('template_object')));
        if (url.includes('/oauth/token')) return json(200, { access_token: 'access', ...(newRefresh && { refresh_token: newRefresh }) });
        return sendOk ? json(200, { result_code: 0 }) : json(401, { code: -401, msg: 'expired' });
      },
    },
  };
}

test('알림 문구: 접수 번호·회사·품목·수량·납기·이름·전화가 들어가고, 내용은 "문의함에서"로 안내한다', () => {
  const m = N.buildMessage(RECORD, `${SITE}/`);
  for (const s of ['Q-20261206-0001', '회사: 시험상사', '품목: 알루미늄 브래킷', '수량: 시제품 2개', '납기: 3월 말', '이름: 시험', '전화: 010-0000-0000', '문의함에서']) assert.ok(m.text.includes(s), s);
  for (const line of m.text.split('\n').slice(1, -1)) assert.match(line, /^[가-힣]+: /, `모든 줄은 "이름: 값" 꼴 — ${line}`);
  assert.ok(!m.text.includes('도면은 메일로'), '내용(memo) 본문은 싣지 않는다');
  assert.ok(!m.text.includes('이메일'), '비어 있는 칸은 줄째 뺀다');
  assert.equal(m.link.web_url, `${SITE}/contact/`);
});

test('알림 문구는 카카오 한도(200자)를 넘지 않는다', () => {
  const long = 'ㄱ'.repeat(300);
  const m = N.buildMessage({ ...RECORD, company: long, item: long, name: long, email: `${long}@a.kr`, quantity: long, due: long }, SITE);
  assert.ok(m.text.length <= N.KAKAO_TEXT_MAX, String(m.text.length));
  assert.ok(m.text.startsWith('새 견적 문의 Q-20261206-0001'), '접수 번호는 잘리지 않는다');
});

test('새 문의: 토큰 받기 → 카톡 → 알림 시각 찍기 순서로 한다', async () => {
  const f = fakes();
  const r = await N.handle({ type: 'INSERT', record: RECORD }, f.deps);
  assert.equal(r.status, 200);
  assert.deepEqual(f.calls.map((c) => (c[0] === 'rpc' ? c[1] : new URL(c[1]).pathname)), [
    'kakao_token_get', '/oauth/token', 'inquiry_drawings_get', '/v2/api/talk/memo/default/send', 'inquiry_mark_notified',
  ]);
  assert.equal(f.calls.at(-1)[2].inquiry_no, 'Q-20261206-0001');
  assert.equal(f.calls[1][2].get('client_secret'), 'client-secret');
});

test('카카오가 새 리프레시 토큰을 주면 카톡을 보내기 전에 먼저 저장한다', async () => {
  const f = fakes({ newRefresh: 'new-refresh', sendOk: false });
  const r = await N.handle({ type: 'INSERT', record: RECORD }, f.deps);
  assert.equal(r.status, 502, '카톡 보내기는 실패');
  const save = f.calls.find((c) => c[1] === 'kakao_token_save');
  assert.deepEqual(save?.[2], { token: 'new-refresh' }, '그래도 새 토큰은 저장됐다');
  assert.ok(!f.calls.some((c) => c[1] === 'inquiry_mark_notified'), '실패한 문의에는 알림 시각을 찍지 않는다');
});

test('매주 토큰 갱신(KEEPALIVE)은 카톡을 보내지 않는다', async () => {
  const f = fakes({ newRefresh: 'new-refresh' });
  const r = await N.handle({ type: 'KEEPALIVE' }, f.deps);
  assert.equal(r.status, 200);
  assert.ok(!f.calls.some((c) => c[0] === 'fetch' && c[1].includes('/talk/memo/')));
  assert.ok(f.calls.some((c) => c[1] === 'kakao_token_save'));
});

test('모르는 호출은 무시하고, 토큰이 없으면 무엇을 할지 알려 준다', async () => {
  assert.equal((await N.handle({ type: 'DELETE' }, fakes().deps)).status, 400);
  assert.equal((await N.handle({ type: 'INSERT', record: {} }, fakes().deps)).status, 400);
  const none = await N.handle({ type: 'KEEPALIVE' }, fakes({ token: null }).deps);
  assert.match(none.body.reason, /npm run kakao-token/);
  const denied = await N.handle({ type: 'KEEPALIVE' }, fakes({ tokenError: 'permission denied' }).deps);
  assert.match(denied.body.reason, /permission denied/);
});

test('실패 기록(로그)에는 접수 번호만 남고 고객 정보는 남지 않는다', async () => {
  const lines = [];
  const orig = console.error;
  console.error = (...a) => lines.push(a.join(' '));
  try {
    await N.handle({ type: 'INSERT', record: RECORD }, fakes({ sendOk: false }).deps);
  } finally {
    console.error = orig;
  }
  const log = lines.join('\n');
  assert.match(log, /Q-20261206-0001/);
  for (const s of ['시험상사', '010-0000-0000', '알루미늄']) assert.ok(!log.includes(s), s);
});

test('🔒 알림 함수는 비밀 키 확인(auth: secret)으로 감싸고, 토큰·키를 파일에 쓰지 않는다', () => {
  const src = readFileSync(new URL('../supabase/functions/notify-inquiry/index.ts', import.meta.url), 'utf8');
  assert.match(src, /withSupabase\(\{ auth: 'secret' \}/);
  assert.match(src, /Deno\.env\.get/);
  assert.ok(!/sb_secret_|eyJ[A-Za-z0-9_-]{10,}/.test(src));
});

test('🔒 알림 설정 SQL: 실패해도 저장, 서버 전용 함수, Vault, 매주 갱신, 비밀 값 없음', () => {
  const sql = readFileSync(new URL('../supabase/kakao_notify.sql', import.meta.url), 'utf8');
  assert.match(sql, /exception when others then/, '알림 실패가 문의 저장을 막지 않는다');
  for (const f of ['kakao_token_get()', 'kakao_token_save(text)', 'inquiry_mark_notified(text)']) {
    assert.ok(sql.includes(`revoke all on function public.${f}`), `${f} 막기`);
    assert.match(sql, new RegExp(`grant execute on function public\\.${f.replace(/[()]/g, '\\$&')}\\s+to service_role;`), `${f} 서버만`);
  }
  assert.ok(!/grant execute[^;]*kakao[^;]*to anon/.test(sql), '공개 키로는 토큰 함수를 못 부른다');
  assert.match(sql, /vault\.decrypted_secrets where name = 'secret_key'/);
  assert.match(sql, /'kakao-token-refresh', '0 0 \* \* 1'/);
  assert.match(sql, /- 'consent'/);
  assert.ok(!/sb_secret_[A-Za-z0-9]|eyJ[A-Za-z0-9_-]{10,}/.test(sql), '실제 키 값이 들어 있지 않다');
});

test('첫 토큰 받기: 로그인 주소, 메시지 동의 확인, 저장 SQL', async () => {
  const u = new URL(authorizeUrl('rest-key', 'abc'));
  assert.equal(u.origin + u.pathname, 'https://kauth.kakao.com/oauth/authorize');
  assert.equal(u.searchParams.get('scope'), 'talk_message');
  assert.equal(u.searchParams.get('redirect_uri'), REDIRECT_URI);
  assert.equal(u.searchParams.get('state'), 'abc');

  const noScope = async () => json(200, { access_token: 'a', refresh_token: 'r', scope: 'profile_nickname' });
  await assert.rejects(exchangeCode(noScope, { clientId: 'k', code: 'c' }), /카카오톡 메시지 전송/);
  const ok = async () => json(200, { access_token: 'a', refresh_token: 'r', scope: 'talk_message' });
  assert.deepEqual(await exchangeCode(ok, { clientId: 'k', code: 'c' }), { accessToken: 'a', refreshToken: 'r' });

  assert.match(tokenSql("ab'c"), /kakao_token_save\('ab''c'\)/, '작은따옴표가 SQL을 깨지 않는다');
});

test('첫 토큰 파일(private/)과 .env.local은 git에 올라가지 않는다', () => {
  const gi = readFileSync(new URL('../.gitignore', import.meta.url), 'utf8').split('\n');
  assert.ok(gi.includes('private/'));
  assert.ok(gi.includes('.env*'));
});

// ── 14장 도면 ──
const FILES = [
  { seq: 1, path: 'incoming/a/1.pdf', name: '브래킷 도면.pdf', size: 2 * 1024 * 1024 },
  { seq: 2, path: 'incoming/a/2.dxf', name: 'bracket.dxf', size: 40 * 1024 },
];

test('도면 있는 문의: 문의 카톡에 "도면: 2개 (다음 메시지)", 이어서 파일마다 카톡(7일 링크, 접수 번호-순번 이름) → 마지막에 알림 시각', async () => {
  const f = fakes({ drawings: { by_mail: false, files: FILES } });
  const r = await N.handle({ type: 'INSERT', record: RECORD }, f.deps);
  assert.equal(r.status, 200);
  assert.equal(f.sent.length, 3, '문의 1 + 도면 2');
  assert.match(f.sent[0].text, /도면: 2개 \(다음 메시지\)\n/);
  for (const line of f.sent[0].text.split('\n').slice(1, -1)) assert.match(line, /^[가-힣]+: /, line);
  assert.match(f.sent[1].text, /도면 1\/2 · 견적 문의 Q-20261206-0001/);
  assert.match(f.sent[1].text, /파일: 브래킷 도면\.pdf/);
  assert.match(f.sent[1].text, /크기: 2\.0MB/);
  assert.match(f.sent[2].text, /도면 2\/2/);
  assert.match(f.sent[2].text, /크기: 40KB/);
  assert.deepEqual(f.sent[1].buttons.map((b) => b.title), ['도면 내려받기', '홈페이지 열기'], '버튼 2개');
  assert.match(f.sent[1].buttons[0].link.web_url, /incoming\/a\/1\.pdf/);
  const signs = f.calls.filter((c) => c[0] === 'sign');
  assert.deepEqual(signs.map((c) => [c[2], c[3]]), [[7 * 86400, 'Q-20261206-0001-1.pdf'], [7 * 86400, 'Q-20261206-0001-2.dxf']]);
  assert.equal(f.calls.at(-1)[1], 'inquiry_mark_notified', '도면까지 다 보낸 뒤에 알림 시각');
});

test('"업로드 없이 메일로"를 고른 문의는 카톡에 "도면: 메일로 보냄", 도면 설정 전(13장)이면 도면 줄이 없다', async () => {
  const mail = fakes({ drawings: { by_mail: true, files: [] } });
  await N.handle({ type: 'INSERT', record: RECORD }, mail.deps);
  assert.equal(mail.sent.length, 1);
  assert.match(mail.sent[0].text, /도면: 메일로 보냄/);
  const before = fakes(); // inquiry_drawings_get이 없다(data null)
  await N.handle({ type: 'INSERT', record: RECORD }, before.deps);
  assert.equal(before.sent.length, 1);
  assert.doesNotMatch(before.sent[0].text, /도면/);
});

test('내려받는 파일 이름은 접수 번호-순번.형식 — 한글 이름이 깨지지 않게(14장 시험), 형식은 소문자', () => {
  assert.equal(N.downloadName('Q-20261207-0001', 1, 'incoming/a/1.pdf'), 'Q-20261207-0001-1.pdf');
  assert.equal(N.downloadName('Q-20261207-0001', 3, 'incoming/a/3.STEP'), 'Q-20261207-0001-3.step');
  assert.equal(N.downloadName('Q-20261207-0001', 2, 'incoming/a/2'), 'Q-20261207-0001-2');
  for (const n of [N.downloadName('Q-1', 1, 'x/1.dwg')]) assert.match(n, /^[A-Za-z0-9.-]+$/);
});

test('손님 화면에서 도면 올리기가 실패했으면 문의 카톡에 "올리기 실패 N개" — 도면 없는 문의와 구별(14장 D1)', async () => {
  const only = fakes({ drawings: { by_mail: false, failed: 1, files: [] } });
  await N.handle({ type: 'INSERT', record: RECORD }, only.deps);
  assert.equal(only.sent.length, 1);
  assert.match(only.sent[0].text, /도면: 올리기 실패 1개 \(메일로 올 예정\)/);
  const some = fakes({ drawings: { by_mail: false, failed: 1, files: FILES } });
  await N.handle({ type: 'INSERT', record: RECORD }, some.deps);
  assert.equal(some.sent.length, 3);
  assert.match(some.sent[0].text, /도면: 2개 \(다음 메시지\) · 실패 1개/);
  for (const line of some.sent[0].text.split('\n').slice(1, -1)) assert.match(line, /^[가-힣]+: /, line);
});

test('도면 카톡도 200자를 넘지 않고, 긴 파일 이름은 줄인다', () => {
  const m = N.buildDrawingMessage({ no: 'Q-20261206-0001', seq: 3, total: 3, name: `${'가'.repeat(300)}.pdf`, size: 9.9 * 1024 * 1024 }, 'https://x/y', SITE);
  assert.ok(m.text.length <= N.KAKAO_TEXT_MAX);
  assert.match(m.text, /크기: 9\.9MB/);
});

test('매일 도면 정리: 30일 지난 도면과 붙지 않은 파일은 카톡 연결 없이도 지우고, 지운 시각을 적는다', async () => {
  const f = fakes({ token: null, daily: { remind: [], delete: ['incoming/b/1.pdf'], orphans: ['incoming/c/1.png'] } });
  const r = await N.handle({ type: 'DRAWINGS' }, f.deps);
  assert.equal(r.status, 200);
  assert.deepEqual(f.calls.filter((c) => c[0] === 'remove').map((c) => c[1]), [['incoming/b/1.pdf'], ['incoming/c/1.png']]);
  assert.ok(f.calls.some((c) => c[1] === 'drawing_mark' && c[2].what === 'deleted' && c[2].drawing_path === 'incoming/b/1.pdf'));
  assert.ok(!f.calls.some((c) => c[1] === 'kakao_token_get'), '알릴 것이 없으면 카톡 토큰을 쓰지 않는다');
});

test('매일 도면 정리: 27일 지난 도면은 "삭제 3일 전" 카톡(3일 링크)을 보내고 알린 시각을 적는다', async () => {
  const f = fakes({ daily: { remind: [{ inquiry_no: 'Q-20261110-0002', seq: 1, total: 1, path: 'incoming/d/1.pdf', name: 'a.pdf', size: 1000 }], delete: [], orphans: [] } });
  const r = await N.handle({ type: 'DRAWINGS' }, f.deps);
  assert.equal(r.status, 200);
  assert.equal(f.sent.length, 1);
  assert.match(f.sent[0].text, /도면 삭제 3일 전 Q-20261110-0002 \(1\/1\)/);
  assert.deepEqual(f.calls.find((c) => c[0] === 'sign').slice(2), [3 * 86400, 'Q-20261110-0002-1.pdf'], '3일 링크, 같은 이름 규칙');
  assert.ok(f.calls.some((c) => c[1] === 'drawing_mark' && c[2].what === 'reminded'));
});

test('🔒 도면 실패 기록에도 파일 이름·고객 정보는 남지 않는다', async () => {
  const lines = [];
  const orig = console.error;
  console.error = (...a) => lines.push(a.join(' '));
  try {
    await N.handle({ type: 'INSERT', record: RECORD }, fakes({ drawings: { by_mail: false, files: FILES }, sendOk: false }).deps);
  } finally {
    console.error = orig;
  }
  const log = lines.join('\n');
  assert.match(log, /Q-20261206-0001/);
  for (const s of ['브래킷 도면', '시험상사', '010-0000-0000']) assert.ok(!log.includes(s), s);
});

test('🔒 도면 설정 SQL: 비공개 보관함, 방문자는 올리기만, 형식·크기·개수는 양식 설정(site.json)과 같다', async () => {
  const sql = readFileSync(new URL('../supabase/drawings.sql', import.meta.url), 'utf8');
  const site = JSON.parse(readFileSync(new URL('../content/site.json', import.meta.url), 'utf8'));
  // 시작 템플릿은 도면을 꺼 둔다(14장 4단계에서 켠다). 켜기 전에는 책의 값과 맞는지 본다
  const d = site.inquiry.drawings ?? { maxFiles: 3, maxMB: 10, keepDays: 30, types: ['pdf', 'dwg', 'dxf', 'step', 'stp', 'igs', 'iges', 'jpg', 'jpeg', 'png'] };
  assert.match(sql, /values \('drawings', 'drawings', false, (\d+)\)/);
  assert.equal(Number(sql.match(/values \('drawings', 'drawings', false, (\d+)\)/)[1]), d.maxMB * 1024 * 1024, '크기 제한이 같다');
  const ext = sql.match(/\[1-(\d)\]\\\.\(([a-z|]+)\)\$/);
  assert.ok(ext, '올리기 규칙의 위치·형식 검사');
  assert.equal(Number(ext[1]), d.maxFiles, '파일 개수가 같다');
  assert.deepEqual(ext[2].split('|').sort(), [...d.types].sort(), '형식이 같다');
  const policies = sql.match(/create policy[\s\S]*?;/g) ?? [];
  assert.equal(policies.length, 1, '방문자에게 여는 규칙은 하나');
  assert.match(policies[0], /for insert to anon/, '그 하나는 올리기');
  assert.ok(!/for (select|update|delete|all)/.test(sql), '보기·고치기·지우기 규칙은 없다');
  for (const f of ['inquiry_drawings_get(text)', 'drawings_daily_list()', 'drawing_mark(text, text)']) {
    assert.ok(sql.includes(`revoke all on function public.${f}`), `${f} 막기`);
    assert.match(sql, new RegExp(`grant execute on function public\\.${f.replace(/[()]/g, '\\$&')}\\s+to service_role;`), `${f} 서버만`);
  }
  assert.ok(!/delete from storage\.objects/.test(sql), '파일은 SQL로 지우지 않는다(공식 문서)');
  assert.match(sql, /'drawings-daily', '0 0 \* \* \*'/);
  assert.match(sql, /interval '27 days'/);
  assert.match(sql, /interval '30 days'/);
  const schema = readFileSync(new URL('../supabase/schema.sql', import.meta.url), 'utf8');
  assert.match(schema, /k <= 3/, '문의 저장 함수도 3개까지만 붙인다');
  assert.match(schema, /interval '1 hour'/, '방금 올린 파일만 붙인다');
  assert.match(sql, /add column if not exists drawing_failed smallint not null default 0/);
  assert.match(sql, /'failed', coalesce\(/, '알림 함수에 실패 수를 넘긴다');
  assert.match(schema, /payload->>'drawings_failed', ''\) ~ '\^\[1-3\]\$'/, '실패 수는 1~3 숫자만 받는다(공개 키로 부르는 함수)');
});
