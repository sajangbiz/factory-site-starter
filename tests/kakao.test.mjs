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
function fakes({ newRefresh = undefined, sendOk = true, token = 'old-refresh', tokenError = null } = {}) {
  const calls = [];
  const env = { KAKAO_REST_API_KEY: 'rest-key', KAKAO_CLIENT_SECRET: 'client-secret', SITE_URL: SITE };
  return {
    calls,
    deps: {
      env: (k) => env[k],
      rpc: async (name, args) => {
        calls.push(['rpc', name, args]);
        if (name === 'kakao_token_get') return tokenError ? { data: null, error: { message: tokenError } } : { data: token, error: null };
        return { data: null, error: null };
      },
      fetchImpl: async (url, init) => {
        const body = new URLSearchParams(init.body);
        calls.push(['fetch', url, body]);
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
    'kakao_token_get', '/oauth/token', '/v2/api/talk/memo/default/send', 'inquiry_mark_notified',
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
