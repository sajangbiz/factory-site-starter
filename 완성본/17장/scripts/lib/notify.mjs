// 알림 함수(supabase/functions/notify-inquiry/index.ts)를 이 PC의 Node에서 불러온다 (테스트·첫 토큰 받기용).
// 그 파일은 Supabase에 그대로 붙여 넣는 글이라 Supabase 전용 줄(import)이 하나 있다. 그 줄만 바꿔서 읽는다.
// 설치할 라이브러리는 없다.
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const SOURCE = new URL('../../supabase/functions/notify-inquiry/index.ts', import.meta.url);
const SUPABASE_IMPORT = "import { withSupabase } from 'npm:@supabase/server@1';";

export async function loadNotify() {
  const src = readFileSync(SOURCE, 'utf8');
  if (!src.includes(SUPABASE_IMPORT)) throw new Error('알림 함수 파일의 첫 import 줄이 바뀌었습니다 — scripts/lib/notify.mjs도 함께 고쳐 주세요');
  const file = join(mkdtempSync(join(tmpdir(), 'notify-')), 'index.mjs');
  writeFileSync(file, src.replace(SUPABASE_IMPORT, 'const withSupabase = (_options, handler) => handler;'));
  return import(pathToFileURL(file).href);
}
