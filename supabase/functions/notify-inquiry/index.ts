// 문의 카톡 알림 함수 (13장) — 새 문의가 오면 사장님 카카오톡 "나와의 채팅"으로 알린다.
//
// 올리는 법: Supabase 관리 화면 → Edge Functions → 새 함수 → 편집기에 이 파일을 통째로 붙여 넣고 Deploy.
//            함수 설정에서 JWT 검증(Verify JWT)은 끈다. 대신 이 함수가 비밀 키를 직접 확인한다.
// 함수 Secrets(사장님이 직접 넣는다): KAKAO_REST_API_KEY, KAKAO_CLIENT_SECRET, SITE_URL
// 부르는 곳: supabase/kakao_notify.sql의 트리거(새 문의)와 매주 예약 작업(토큰만 갱신).
//
// 🔒 비밀 키가 맞지 않으면 아무것도 하지 않는다. 함수 주소가 알려져도 남이 카톡을 보낼 수 없다.
// 🔒 고객 정보는 기록(로그)에 남기지 않는다. 실패하면 접수 번호만 남긴다.
// 이 파일은 타입 표기 없이 쓴다. 그래야 설치 없이 시작 템플릿의 테스트(npm test)로도 검사할 수 있다.
import { withSupabase } from 'npm:@supabase/server@1';

const TOKEN_URL = 'https://kauth.kakao.com/oauth/token';
const MEMO_URL = 'https://kapi.kakao.com/v2/api/talk/memo/default/send';
const FORM = 'application/x-www-form-urlencoded;charset=utf-8';

/** 카카오 텍스트 메시지 최대 글자 수 */
export const KAKAO_TEXT_MAX = 200;

const clip = (s, n) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const val = (v) => (typeof v === 'string' ? v.trim() : '');

/** 문의 한 건 → 카톡 메시지. 내용(memo)은 길어서 빼고 "문의함에서 확인"으로 안내한다. */
export function buildMessage(r, siteUrl) {
  const site = siteUrl.replace(/\/+$/, '');
  const qty = val(r.quantity);
  const due = val(r.due);
  const lines = [
    `새 견적 문의 ${r.no}`,
    ...(val(r.company) ? [`회사: ${clip(val(r.company), 30)}`] : []),
    `품목: ${clip(val(r.item), 40)}`,
    ...(qty ? [`수량: ${clip(qty, 20)}`] : []),
    ...(due ? [`납기: ${clip(due, 20)}`] : []),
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

/**
 * 한 번의 호출을 처리한다. deps = { fetchImpl, env(이름), rpc(함수 이름, 인자) → { data, error } }
 * 새 문의(type INSERT)면 토큰 갱신 → 새 토큰 저장 → 카톡 → 알림 시각 찍기. KEEPALIVE면 토큰만 갱신한다.
 */
export async function handle(payload, deps) {
  const record = payload?.type === 'INSERT' && payload.record?.no ? payload.record : null;
  if (!record && payload?.type !== 'KEEPALIVE') return { status: 400, body: { ok: false, reason: 'ignored' } };

  const clientId = deps.env('KAKAO_REST_API_KEY');
  const siteUrl = deps.env('SITE_URL');
  if (!clientId || !siteUrl) return { status: 500, body: { ok: false, reason: '함수 Secrets에 KAKAO_REST_API_KEY / SITE_URL이 없습니다' } };

  const got = await deps.rpc('kakao_token_get', {});
  if (got.error) return { status: 500, body: { ok: false, reason: `토큰을 읽지 못했습니다: ${got.error.message}` } };
  if (!got.data) return { status: 500, body: { ok: false, reason: '카카오 토큰이 없습니다 (13장 3단계: npm run kakao-token)' } };

  try {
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
      await sendToMe(deps.fetchImpl, t.accessToken, buildMessage(record, siteUrl));
      await deps.rpc('inquiry_mark_notified', { inquiry_no: record.no });
    }
    return { status: 200, body: { ok: true } };
  } catch (e) {
    console.error(`notify-inquiry 실패${record ? ` (${record.no})` : ' (토큰 갱신)'}: ${e.message}`);
    return { status: 502, body: { ok: false, error: e.message } };
  }
}

export default {
  fetch: withSupabase({ auth: 'secret' }, async (req, ctx) => {
    const payload = await req.json().catch(() => ({}));
    const r = await handle(payload, {
      fetchImpl: fetch,
      env: (name) => Deno.env.get(name),
      rpc: (name, args) => ctx.supabaseAdmin.rpc(name, args),
    });
    return Response.json(r.body, { status: r.status });
  }),
};
