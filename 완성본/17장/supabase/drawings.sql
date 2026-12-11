-- 도면 받기 설정 (14장). 12장 schema.sql, 13장 kakao_notify.sql을 먼저 실행한 뒤,
-- SQL Editor에 통째로 붙여 넣고 Run을 한 번 누른다. 다시 실행해도 괜찮다.
-- 그다음 schema.sql도 한 번 더 Run한다(문의 저장 함수가 도면을 붙일 줄 알게 된다. 문의 기록은 그대로다).
--
-- 지키는 것
-- 1. 도면 보관함(drawings)은 비공개다. 방문자(공개 키)는 incoming/ 아래에 "올리기"만 할 수 있다.
--    목록 보기·내려받기·덮어쓰기·지우기는 모두 막힌다.
-- 2. 파일은 하나에 10MB까지, 정해진 형식(pdf·dwg·dxf·step·stp·igs·iges·jpg·jpeg·png)만. 하루 90개까지.
-- 3. 문의 한 건에 도면 3개까지. 문의에 붙은 도면은 private.inquiry_drawings에 한 줄씩 남는다.
-- 4. 도면은 30일 뒤 지운다. 지우기 3일 전에 카톡으로 알린다. 문의에 안 붙은 파일은 하루 뒤 지운다.
--    파일 지우기는 SQL로 하면 파일이 남는다(공식 문서). 그래서 매일 예약 작업이 알림 함수를 불러 지운다.
-- 형식이나 크기를 바꾸면 content/site.json의 inquiry.drawings도 같이 바꾼다(npm test가 둘을 맞춰 본다).

-- 도면 보관함: 비공개, 파일 하나 10MB
insert into storage.buckets (id, name, public, file_size_limit)
values ('drawings', 'drawings', false, 10485760)
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit;

-- 문의에 붙은 도면. 파일 하나가 한 줄
create table if not exists private.inquiry_drawings (
  id           bigint generated always as identity primary key,
  inquiry_no   text not null references private.inquiries(no) on delete cascade,
  seq          int  not null check (seq between 1 and 3),  -- 몇 번째 도면
  path         text unique not null,                        -- 보관함 안 위치 incoming/…/1.pdf
  name         text not null,                               -- 고객이 올린 원래 파일 이름
  size         bigint not null,                             -- 바이트
  created_at   timestamptz not null default now(),
  reminded_at  timestamptz,                                 -- 3일 전 알림을 보낸 시각
  deleted_at   timestamptz                                  -- 지운 시각
);
alter table private.inquiry_drawings enable row level security;
revoke all on private.inquiry_drawings from anon, authenticated;

-- "업로드 없이 메일로 보낼게요"를 골랐는지
alter table private.inquiries add column if not exists drawing_by_mail boolean not null default false;
-- 손님 화면에서 올리기에 실패한 도면 수(인터넷 끊김 등). 손님은 메일로 보내라는 안내를 받는다
alter table private.inquiries add column if not exists drawing_failed smallint not null default 0;

-- 방문자 올리기 하루 90개(문의 30건 × 3). 올리기 규칙 안에서 부른다. 숫자 하나만 돌려준다
create or replace function public.drawing_upload_ok()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select count(*) < 90 from storage.objects
  where bucket_id = 'drawings' and created_at > now() - interval '1 day'
$$;
revoke all on function public.drawing_upload_ok() from public;
grant execute on function public.drawing_upload_ok() to anon;

-- 올리기 규칙 (방문자에게 여는 것은 이것 하나). 위치는 incoming/임의번호/1~3.형식 꼴만
drop policy if exists "drawings: 방문자는 올리기만" on storage.objects;
create policy "drawings: 방문자는 올리기만"
on storage.objects for insert to anon
with check (
  bucket_id = 'drawings'
  and name ~ '^incoming/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[1-3]\.(pdf|dwg|dxf|step|stp|igs|iges|jpg|jpeg|png)$'
  and public.drawing_upload_ok()
);

-- 알림 함수가 쓰는 서버 전용 함수 3개 (13장과 같은 방식: 서버만 실행)
-- 1) 문의 한 건의 도면, "메일로 보냄" 여부, 올리기 실패 수
create or replace function public.inquiry_drawings_get(inquiry_no text)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'by_mail', coalesce((select i.drawing_by_mail from private.inquiries i where i.no = inquiry_no), false),
    'failed', coalesce((select i.drawing_failed from private.inquiries i where i.no = inquiry_no), 0),
    'files', coalesce((
      select jsonb_agg(jsonb_build_object('seq', d.seq, 'path', d.path, 'name', d.name, 'size', d.size) order by d.seq)
      from private.inquiry_drawings d where d.inquiry_no = inquiry_drawings_get.inquiry_no and d.deleted_at is null
    ), '[]'::jsonb)
  )
$$;

-- 2) 매일 할 일: 3일 전 알림(27일 지남), 지우기(30일 지남), 문의에 안 붙은 파일(하루 지남)
create or replace function public.drawings_daily_list()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select jsonb_build_object(
    'remind', coalesce((
      select jsonb_agg(jsonb_build_object(
        'inquiry_no', d.inquiry_no, 'seq', d.seq, 'path', d.path, 'name', d.name, 'size', d.size,
        'total', (select count(*) from private.inquiry_drawings t where t.inquiry_no = d.inquiry_no)
      ) order by d.inquiry_no, d.seq)
      from private.inquiry_drawings d
      where d.deleted_at is null and d.reminded_at is null
        and d.created_at <= now() - interval '27 days' and d.created_at > now() - interval '30 days'
    ), '[]'::jsonb),
    'delete', coalesce((
      select jsonb_agg(d.path) from private.inquiry_drawings d
      where d.deleted_at is null and d.created_at <= now() - interval '30 days'
    ), '[]'::jsonb),
    'orphans', coalesce((
      select jsonb_agg(o.name) from (
        select name from storage.objects
        where bucket_id = 'drawings' and created_at <= now() - interval '1 day'
          and name not in (select path from private.inquiry_drawings)
        limit 200
      ) o
    ), '[]'::jsonb)
  )
$$;

-- 3) 알림·지우기를 했다고 적기 (what = 'reminded' 또는 'deleted')
create or replace function public.drawing_mark(drawing_path text, what text)
returns void
language sql
security definer
set search_path = ''
as $$
  update private.inquiry_drawings
     set reminded_at = case when what = 'reminded' then now() else reminded_at end,
         deleted_at  = case when what = 'deleted'  then now() else deleted_at  end
   where path = drawing_path
$$;

revoke all on function public.inquiry_drawings_get(text)  from public, anon, authenticated;
revoke all on function public.drawings_daily_list()       from public, anon, authenticated;
revoke all on function public.drawing_mark(text, text)    from public, anon, authenticated;
grant execute on function public.inquiry_drawings_get(text) to service_role;
grant execute on function public.drawings_daily_list()      to service_role;
grant execute on function public.drawing_mark(text, text)   to service_role;

-- 매일 UTC 0시(한국 오전 9시): 3일 전 알림, 30일 지난 도면 지우기, 붙지 않은 파일 정리
select cron.unschedule('drawings-daily') where exists (select 1 from cron.job where jobname = 'drawings-daily');
select cron.schedule('drawings-daily', '0 0 * * *', $$ select private.call_notify('{"type":"DRAWINGS"}'::jsonb) $$);

-- 지금 바로 한 번 돌려 보려면 (14장 시험):
-- select private.call_notify('{"type":"DRAWINGS"}'::jsonb);
