// 카카오톡 알림용 첫 토큰 받기 (13장 4단계). 처음 한 번, 또는 알림이 두 달 넘게 끊겼을 때만 한다.
// 실행: npm run kakao-token
//
// 준비: 이 폴더의 .env.local 파일에 사장님이 직접 적는다(Claude에게 값을 붙여 넣지 않는다. git에 올라가지 않는다).
//   KAKAO_REST_API_KEY=카카오 앱의 REST API 키
//   KAKAO_CLIENT_SECRET=카카오 앱의 Client Secret
//
// 하는 일
// 1. 카카오 로그인 주소를 보여 준다 → 사장님이 이 PC 브라우저에서 직접 로그인·동의한다(비밀번호는 이 코드가 모른다).
// 2. 돌아오면 카톡 "나와의 채팅"으로 연결 확인 메시지를 보낸다.
// 3. private/kakao-token.sql 파일을 만든다 → 메모장으로 열어 Supabase SQL Editor에서 실행한 뒤 파일을 지운다.
// 토큰 값은 화면에 보여 주지 않는다.
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';
import { loadNotify } from './lib/notify.mjs';

/** 카카오 앱 [카카오 로그인] > [Redirect URI]에 같은 값을 등록한다 */
export const REDIRECT_URI = 'http://localhost:8787/callback';
const WAIT_MINUTES = 10;

export function authorizeUrl(clientId, state) {
  const q = new URLSearchParams({ response_type: 'code', client_id: clientId, redirect_uri: REDIRECT_URI, scope: 'talk_message', state });
  return `https://kauth.kakao.com/oauth/authorize?${q}`;
}

export async function exchangeCode(fetchImpl, { clientId, clientSecret, code }) {
  const body = new URLSearchParams({ grant_type: 'authorization_code', client_id: clientId, redirect_uri: REDIRECT_URI, code });
  if (clientSecret) body.set('client_secret', clientSecret);
  const res = await fetchImpl('https://kauth.kakao.com/oauth/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=utf-8' },
    body: body.toString(),
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok || typeof j.access_token !== 'string' || typeof j.refresh_token !== 'string') {
    throw new Error(`토큰 받기 실패 (${res.status} ${j.error ?? ''} ${j.error_description ?? ''})`.trim());
  }
  if (typeof j.scope === 'string' && !j.scope.split(' ').includes('talk_message')) {
    throw new Error('"카카오톡 메시지 전송" 동의가 없습니다 — 카카오 앱 [동의항목]에서 켜고, 동의 화면에서 허용해 주세요');
  }
  return { accessToken: j.access_token, refreshToken: j.refresh_token };
}

/** SQL Editor에 붙여 넣을 글 (private/ 폴더에만 저장한다. git에 올라가지 않는다) */
export function tokenSql(refreshToken) {
  const v = refreshToken.replace(/'/g, "''");
  return [
    '-- 카카오 토큰 저장 (13장). Supabase SQL Editor에서 Run 한 뒤 이 파일은 지운다.',
    `select public.kakao_token_save('${v}');`,
    "select count(*) as \"1이면 성공\" from private.kakao_tokens;",
    '',
  ].join('\n');
}

function main() {
  const envFile = new URL('../.env.local', import.meta.url);
  if (existsSync(envFile)) process.loadEnvFile(envFile);
  const clientId = process.env.KAKAO_REST_API_KEY;
  const clientSecret = process.env.KAKAO_CLIENT_SECRET || undefined;
  const site = JSON.parse(readFileSync(new URL('../content/site.json', import.meta.url), 'utf8'));
  if (!clientId) {
    console.error('✘ .env.local에 KAKAO_REST_API_KEY가 없습니다. 이 폴더의 .env.local 파일에 직접 적어 주세요 (13장 4단계).');
    process.exit(1);
  }
  const state = randomBytes(16).toString('hex');
  const { port, pathname } = new URL(REDIRECT_URI);

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', REDIRECT_URI);
    if (url.pathname !== pathname) return void res.writeHead(404).end();
    const reply = (msg) => res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' }).end(msg);
    try {
      if (url.searchParams.get('state') !== state) throw new Error('확인 값이 맞지 않습니다 — 다시 실행해 주세요');
      const err = url.searchParams.get('error');
      if (err) throw new Error(`로그인을 취소했거나 실패했습니다: ${err}`);
      const code = url.searchParams.get('code');
      if (!code) throw new Error('카카오에서 받은 값이 없습니다 — 다시 실행해 주세요');
      const t = await exchangeCode(fetch, { clientId, clientSecret, code });
      const { sendToMe } = await loadNotify();
      const link = `${site.url.replace(/\/+$/, '')}/`;
      await sendToMe(fetch, t.accessToken, {
        object_type: 'text',
        text: `카카오톡 알림이 연결되었습니다. ${site.company?.name ?? '홈페이지'}에 새 견적 문의가 오면 이 채팅으로 알려 드립니다.`,
        link: { web_url: link, mobile_web_url: link }, // 카카오 앱 [웹 도메인]에 등록한 주소여야 버튼이 열린다
        button_title: '홈페이지 열기',
      });
      mkdirSync(new URL('../private/', import.meta.url), { recursive: true });
      writeFileSync(new URL('../private/kakao-token.sql', import.meta.url), tokenSql(t.refreshToken));
      reply('연결 완료 — 카카오톡 "나와의 채팅"을 확인하고 이 창을 닫으세요.');
      console.log('✔ 카톡 "나와의 채팅"으로 연결 확인 메시지를 보냈습니다.');
      console.log('✔ private/kakao-token.sql 을 만들었습니다 → 메모장으로 열어 전체 복사 → Supabase SQL Editor에 붙여 넣고 Run → 결과가 1이면 이 파일을 지우세요.');
    } catch (e) {
      reply(`실패: ${e.message}`);
      console.error(`✘ ${e.message}`);
      process.exitCode = 1;
    } finally {
      clearTimeout(timer);
      server.close();
    }
  });

  const timer = setTimeout(() => {
    console.error(`✘ ${WAIT_MINUTES}분 동안 로그인이 끝나지 않아 멈췄습니다. 다시 실행해 주세요.`);
    process.exitCode = 1;
    server.close();
  }, WAIT_MINUTES * 60_000);

  server.listen(Number(port), '127.0.0.1', () => {
    console.log('아래 주소를 이 PC의 브라우저에서 열어 카카오 로그인과 "카카오톡 메시지 전송" 동의를 해 주세요:\n');
    console.log(authorizeUrl(clientId, state));
    console.log(`\n(로그인을 마치면 이 창에 결과가 나옵니다. ${WAIT_MINUTES}분 안에 해 주세요)`);
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
