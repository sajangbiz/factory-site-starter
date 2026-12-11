-- 문의 저장 설정 (12장). Supabase 화면의 SQL Editor에 통째로 붙여 넣고 Run을 한 번 누른다.
-- 다시 실행해도 괜찮다(이미 있으면 건너뛰거나 새로 고친다).
--
-- 지키는 것
-- 1. 문의 표는 홈페이지에서 바로 보이지 않는 곳(private)에 둔다. 공개 키로는 읽을 수도, 쓸 수도 없다.
-- 2. 홈페이지는 검사 함수(submit_inquiry) 하나만 부를 수 있다. 함수가 칸을 검사한 뒤에만 저장한다.
-- 3. 스팸 막기: 사람 눈에 안 보이는 칸(website)이 채워지면 거절, 하루 30건, 같은 연락처 24시간 3건.
-- 4. 사장님은 Supabase 관리 화면(Table Editor → 스키마 private → inquiries)에서 본다.

create schema if not exists private;

create table if not exists private.inquiries (
  id          bigint generated always as identity primary key,
  no          text unique not null,                 -- 접수 번호 Q-20261202-0001
  created_at  timestamptz not null default now(),
  name        text not null,                        -- 이름 (필수)
  phone       text,                                 -- 전화 (전화·이메일 중 하나는 필수)
  email       text,                                 -- 이메일
  item        text not null,                        -- 품목 (필수)
  company     text,                                 -- 회사명 (선택)
  quantity    text,                                 -- 수량 (선택)
  due         text,                                 -- 희망 납기 (선택)
  memo        text,                                 -- 내용 (선택)
  consent     boolean not null                      -- 개인정보 수집·이용 동의
);

create table if not exists private.inquiry_counters (
  day  date primary key,
  seq  int  not null
);

-- private 스키마는 홈페이지(Data API)에 열려 있지 않지만, 한 겹 더: 행 수준 보안을 켜고 정책은 만들지 않는다
alter table private.inquiries        enable row level security;
alter table private.inquiry_counters enable row level security;
revoke all on schema private from anon, authenticated;
revoke all on all tables in schema private from anon, authenticated;

create or replace function public.submit_inquiry(payload jsonb)
returns text
language plpgsql
security definer          -- 방문자는 표에 못 들어가므로, 검사를 마친 이 함수만 대신 저장한다
set search_path = ''      -- 함수 안에서는 이름을 모두 private.… 처럼 전부 적는다
as $$
declare
  today   date := (now() at time zone 'Asia/Seoul')::date;
  n       int;
  v_no    text;
  d       record;
  v_name  text := trim(coalesce(payload->>'name', ''));
  v_phone text := nullif(trim(coalesce(payload->>'phone', '')), '');
  v_email text := nullif(lower(trim(coalesce(payload->>'email', ''))), '');
  v_item  text := trim(coalesce(payload->>'item', ''));
begin
  -- 숨은 칸(허니팟): 사람은 안 보여서 비워 둔다. 채워져 있으면 자동 프로그램으로 본다
  if coalesce(payload->>'website', '') <> '' then
    raise exception '접수할 수 없는 요청입니다';
  end if;
  if coalesce((payload->>'consent')::boolean, false) is not true then
    raise exception '개인정보 수집·이용에 동의해 주세요';
  end if;
  if v_name = '' or v_item = '' or (v_phone is null and v_email is null) then
    raise exception '이름, 품목, 연락처(전화 또는 이메일)를 적어 주세요';
  end if;
  -- 공개 키로 부르는 함수라 모든 칸의 길이를 제한한다
  if length(v_name) > 50 or length(coalesce(v_phone, '')) > 20 or length(coalesce(v_email, '')) > 254
     or length(v_item) > 100
     or length(coalesce(payload->>'company', '')) > 100
     or length(coalesce(payload->>'quantity', '')) > 50
     or length(coalesce(payload->>'due', '')) > 50
     or length(coalesce(payload->>'memo', '')) > 1000 then
    raise exception '입력한 글이 너무 깁니다';
  end if;
  if v_phone is not null and v_phone !~ '^[0-9+\-\s()]{7,20}$' then
    raise exception '전화번호 형식을 확인해 주세요';
  end if;
  if v_email is not null and v_email !~ '^[^\s@]+@[^\s@]+\.[^\s@]+$' then
    raise exception '이메일 형식을 확인해 주세요';
  end if;

  -- 하루 전체 30건 (알림 폭주 방지). 걸리면 화면이 전화·메일로 안내한다
  select seq into n from private.inquiry_counters where day = today;
  if coalesce(n, 0) >= 30 then
    raise exception '오늘 접수가 많아 온라인 접수를 잠시 멈췄습니다';
  end if;
  -- 같은 연락처는 24시간에 3건까지
  select count(*) into n from private.inquiries
   where created_at > now() - interval '1 day'
     and ((v_phone is not null and phone = v_phone) or (v_email is not null and email = v_email));
  if n >= 3 then
    raise exception '같은 연락처로 오늘 이미 여러 번 접수되었습니다';
  end if;

  insert into private.inquiry_counters(day, seq) values (today, 1)
  on conflict (day) do update set seq = private.inquiry_counters.seq + 1
  returning seq into n;

  v_no := 'Q-' || to_char(today, 'YYYYMMDD') || '-' || lpad(n::text, 4, '0');

  insert into private.inquiries(no, name, phone, email, item, company, quantity, due, memo, consent)
  values (v_no, v_name, v_phone, v_email, v_item,
          nullif(trim(coalesce(payload->>'company', '')), ''),
          nullif(trim(coalesce(payload->>'quantity', '')), ''),
          nullif(trim(coalesce(payload->>'due', '')), ''),
          nullif(trim(coalesce(payload->>'memo', '')), ''),
          true);

  -- 14장 도면: 양식이 방금 보관함(drawings)에 올린 파일을 이 문의에 붙인다.
  -- 도면 칸이 없으면(12·13장) 이 부분은 건너뛴다. 맞지 않는 파일은 오류 없이 빼고 문의는 저장한다.
  if coalesce((payload->>'drawing_by_mail')::boolean, false) then
    update private.inquiries set drawing_by_mail = true where no = v_no;
  end if;
  if coalesce(payload->>'drawings_failed', '') ~ '^[1-3]$' then  -- 손님 화면에서 올리기 실패한 수(1~3)
    update private.inquiries set drawing_failed = (payload->>'drawings_failed')::smallint where no = v_no;
  end if;
  if jsonb_typeof(payload->'drawings') = 'array' then
    for d in
      select x->>'path' as path, left(trim(coalesce(x->>'name', '')), 200) as name, o.metadata->>'size' as size
      from jsonb_array_elements(payload->'drawings') with ordinality as a(x, k)
      join storage.objects o on o.bucket_id = 'drawings' and o.name = x->>'path'
      where k <= 3                                                -- 3개까지
        and o.created_at > now() - interval '1 hour'              -- 방금 올린 파일만
        and not exists (select 1 from private.inquiry_drawings t where t.path = x->>'path')  -- 남의 문의에 붙은 파일은 안 됨
      order by k
    loop
      insert into private.inquiry_drawings(inquiry_no, seq, path, name, size)
      values (v_no,
              (select count(*) + 1 from private.inquiry_drawings t where t.inquiry_no = v_no),
              d.path,
              coalesce(nullif(d.name, ''), regexp_replace(d.path, '^.*/', '')),
              coalesce(d.size::bigint, 0))
      on conflict (path) do nothing;                                -- 같은 파일을 두 번 보내도 한 번만
    end loop;
  end if;
  return v_no;
end;
$$;

-- 새 함수는 누구나 부를 수 있게 만들어지므로, 먼저 모두 막고 방문자(anon)에게만 연다
revoke all on function public.submit_inquiry(jsonb) from public;
grant execute on function public.submit_inquiry(jsonb) to anon;

-- 무료 프로젝트가 오래 쉬면 멈춘다. 매일 GitHub Actions가 이 함수를 불러 깨운다. 어떤 표도 읽지 않는다
create or replace function public.ping()
returns int
language sql
stable
set search_path = ''
as $$ select 1 $$;

revoke all on function public.ping() from public;
grant execute on function public.ping() to anon;

-- 보관 기간: 처리방침에 적은 기간(예: 1년)이 지난 문의는 지운다. 17장 ⑥ 한 달 점검에서 Claude에게 기간을 읽혀 세는 SQL → 지우는 SQL 순서로 실행한다(자동 삭제 아님).
-- delete from private.inquiries where created_at < now() - interval '1 year';
