-- 문의 카톡 알림 설정 (13장). 12장 schema.sql을 먼저 실행한 뒤, SQL Editor에 통째로 붙여 넣고 Run을 한 번 누른다.
-- 다시 실행해도 괜찮다(이미 있으면 건너뛰거나 새로 고친다).
--
-- 지키는 것
-- 1. 알림이 실패해도 문의는 반드시 저장된다. 알림이 간 문의에는 notified_at 시각이 찍힌다(비어 있으면 알림 실패).
-- 2. 카카오 토큰은 바깥에서 안 보이는 곳(private.kakao_tokens)에 둔다. 공개 키로는 읽을 수 없다.
-- 3. 알림 함수는 비밀 키가 맞을 때만 움직인다. 비밀 키와 함수 주소는 이 파일이 아니라 Vault에 사장님이 직접 넣는다.
-- 4. 문의가 한동안 없어도 알림이 끊기지 않게, 매주 월요일 한국 오전 9시에 토큰만 새로 받는다.
--
-- 처음 한 번, 이 파일을 실행한 뒤 Vault에 두 값을 넣는다(13장 2단계. 값은 Claude에게 붙여 넣지 않는다):
--   select vault.create_secret('<알림 함수 주소 https://○○○.supabase.co/functions/v1/○○○>', 'notify_url');
--   select vault.create_secret('<Secret key sb_secret_…>', 'secret_key');
-- 값을 바꿀 때: select vault.update_secret((select id from vault.secrets where name = 'notify_url'), '<새 값>');

create extension if not exists pg_net with schema extensions;
create extension if not exists pg_cron with schema pg_catalog;

-- 카카오 리프레시 토큰 (한 줄만). 알림 함수가 새 토큰을 받으면 덮어쓴다
create table if not exists private.kakao_tokens (
  id            int primary key check (id = 1),
  refresh_token text not null,
  updated_at    timestamptz not null default now()
);
alter table private.kakao_tokens enable row level security;
revoke all on private.kakao_tokens from anon, authenticated;

-- 알림이 간 시각. 비어 있는 문의 = 알림이 안 간 문의 (문의함에서 바로 보인다)
alter table private.inquiries add column if not exists notified_at timestamptz;

-- 알림 함수가 쓰는 서버 전용 함수 3개. private 표는 Data API에 열려 있지 않아서, 이 함수들로만 닿는다.
-- 서버(service_role)만 실행할 수 있다. 공개 키(anon)로는 부를 수 없다.
create or replace function public.kakao_token_get()
returns text
language sql
security definer
set search_path = ''
as $$ select refresh_token from private.kakao_tokens where id = 1 $$;

create or replace function public.kakao_token_save(token text)
returns void
language sql
security definer
set search_path = ''
as $$
  insert into private.kakao_tokens (id, refresh_token, updated_at) values (1, token, now())
  on conflict (id) do update set refresh_token = excluded.refresh_token, updated_at = now();
$$;

create or replace function public.inquiry_mark_notified(inquiry_no text)
returns void
language sql
security definer
set search_path = ''
as $$ update private.inquiries set notified_at = now() where no = inquiry_no $$;

-- 새 함수는 누구나 부를 수 있게 만들어지므로, 모두 막고 서버에만 연다
revoke all on function public.kakao_token_get()               from public, anon, authenticated;
revoke all on function public.kakao_token_save(text)          from public, anon, authenticated;
revoke all on function public.inquiry_mark_notified(text)     from public, anon, authenticated;
grant execute on function public.kakao_token_get()            to service_role;
grant execute on function public.kakao_token_save(text)       to service_role;
grant execute on function public.inquiry_mark_notified(text)  to service_role;

-- 알림 함수 부르기 (Vault의 주소와 비밀 키를 쓴다). 실패해도 오류를 밖으로 내지 않는다
-- 기다리는 시간은 30초. 정하지 않으면 5초인데, 한참 쉬던 함수가 깨어나는 아침 예약 작업이
-- 5초를 넘겨 "시간 초과"로 남았다(14장 시험, 2026-12-07).
create or replace function private.call_notify(body jsonb)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform net.http_post(
    url := (select decrypted_secret from vault.decrypted_secrets where name = 'notify_url'),
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'apikey', (select decrypted_secret from vault.decrypted_secrets where name = 'secret_key')
    ),
    body := body,
    timeout_milliseconds := 30000
  );
exception when others then
  -- Vault 값이 없거나 네트워크 오류여도 문의 저장은 막지 않는다
  raise warning 'call_notify: %', sqlerrm;
end;
$$;
revoke all on function private.call_notify(jsonb) from public, anon, authenticated;

-- 새 문의가 저장되면 알림 함수를 부른다 (동의 여부 칸은 보내지 않는다)
create or replace function private.inquiry_notify()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform private.call_notify(jsonb_build_object('type', 'INSERT', 'record', to_jsonb(new) - 'consent'));
  return new;
end;
$$;

drop trigger if exists inquiry_notify on private.inquiries;
create trigger inquiry_notify
after insert on private.inquiries
for each row execute function private.inquiry_notify();

-- 카카오 리프레시 토큰은 2개월 뒤 끊기고, 남은 기간이 1개월 아래일 때 새로 받을 수 있다.
-- 매주 월요일 UTC 0시(한국 오전 9시)에 토큰만 새로 받는다. 카톡은 보내지 않는다.
select cron.unschedule('kakao-token-refresh') where exists (select 1 from cron.job where jobname = 'kakao-token-refresh');
select cron.schedule('kakao-token-refresh', '0 0 * * 1', $$ select private.call_notify('{"type":"KEEPALIVE"}'::jsonb) $$);

-- 알림이 안 간 문의(최근 3일)에 알림을 다시 보낼 때 (17장):
-- select private.call_notify(jsonb_build_object('type', 'INSERT', 'record', to_jsonb(i) - 'consent'))
--   from private.inquiries i where notified_at is null and created_at > now() - interval '3 days';
