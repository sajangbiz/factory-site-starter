// 문의 카톡 알림 함수 (13장, 14장 도면) — 새 문의가 오면 사장님 카카오톡 "나와의 채팅"으로 알린다.
// 14장: 도면이 있으면 파일마다 카톡을 한 개씩 더 보낸다([도면 내려받기], 7일 동안 열림).
//       매일 한 번(DRAWINGS) 30일 지난 도면을 지우고, 지우기 3일 전에 알리고, 문의에 안 붙은 파일을 정리한다.
//
// 올리는 법: Supabase 관리 화면 → Edge Functions → 새 함수 → 편집기에 이 파일을 통째로 붙여 넣고 Deploy.
//            함수 설정에서 JWT 검증(Verify JWT)은 끈다. 대신 이 함수가 비밀 키를 직접 확인한다.
// 함수 Secrets(사장님이 직접 넣는다): KAKAO_REST_API_KEY, KAKAO_CLIENT_SECRET, SITE_URL
// 부르는 곳: supabase/kakao_notify.sql의 트리거(새 문의)와 매주 예약 작업(토큰만 갱신),
//          supabase/drawings.sql의 매일 예약 작업(도면 정리). drawings.sql을 안 했어도(13장까지) 그대로 동작한다.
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

/**
 * 한 번의 호출을 처리한다. deps = { fetchImpl, env(이름), rpc(함수 이름, 인자) → { data, error },
 *   signUrl(위치, 초, 파일 이름) → 내려받기 주소, removeFiles(위치 목록) }
 * INSERT: 토큰 갱신 → 새 토큰 저장 → 문의 카톡 → 도면마다 카톡 → 알림 시각 찍기
 * KEEPALIVE: 토큰만 갱신. DRAWINGS: 도면 지우기·정리 → (있으면) 3일 전 알림
 */
export async function handle(payload, deps) {
  const type = payload?.type;
  const record = type === 'INSERT' && payload.record?.no ? payload.record : null;
  if (!record && type !== 'KEEPALIVE' && type !== 'DRAWINGS') return { status: 400, body: { ok: false, reason: 'ignored' } };

  const clientId = deps.env('KAKAO_REST_API_KEY');
  const siteUrl = deps.env('SITE_URL');
  if (!clientId || !siteUrl) return { status: 500, body: { ok: false, reason: '함수 Secrets에 KAKAO_REST_API_KEY / SITE_URL이 없습니다' } };
  const label = record ? ` (${record.no})` : type === 'DRAWINGS' ? ' (도면 정리)' : ' (토큰 갱신)';

  try {
    let reminders = [];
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
    return { status: 200, body: { ok: true } };
  } catch (e) {
    console.error(`notify-inquiry 실패${label}: ${e.message}`);
    return { status: 502, body: { ok: false, error: e.message } };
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
