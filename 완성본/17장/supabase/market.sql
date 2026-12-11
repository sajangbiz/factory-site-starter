-- 소재 가격·환율 자동 갱신 (15장). 13장 kakao_notify.sql을 먼저 실행한 뒤,
-- SQL Editor에 통째로 붙여 넣고 Run을 한 번 누른다. 다시 실행해도 괜찮다.
--
-- 하는 일
-- 1. 평일 한국 오전 11시 50분(수출입은행 환율이 나온 뒤)에 알림 함수를 부른다(type MARKET).
-- 2. 알림 함수가 한국은행 ECOS(철강·알루미늄 생산자물가)와 한국수출입은행(달러 환율)에서 값을 받아
--    이 표(public.market_data)에 한 항목 한 줄로 저장한다. 실패하면 카톡으로 "갱신 실패"를 알린다.
-- 3. 홈페이지 문의 페이지가 공개 키로 이 표를 읽어 "견적 전에 참고하세요" 상자에 보여 준다.
--
-- 지키는 것
-- 1. 이 표는 공개 숫자만 담는다(고객 정보 없음). 방문자(공개 키)는 읽기만 된다. 쓰기·고치기·지우기는 막힌다.
-- 2. 두 기관의 인증키는 이 파일이 아니라 알림 함수 Secrets(ECOS_API_KEY, KOREAEXIM_API_KEY)에 사장님이 직접 넣는다.
-- 3. 받아 오기에 실패하면 옛 값을 그대로 두고 기준일도 그대로다. 홈페이지가 "갱신이 늦어지고 있습니다"를 띄운다.

create table if not exists public.market_data (
  key        text primary key,          -- steel, aluminum, usd
  name       text not null,             -- 화면에 보일 이름
  value      numeric not null,          -- 최신 값
  prev       numeric,                   -- 바로 전 값(전월, 전 영업일)
  year_ago   numeric,                   -- 1년 전 같은 달 값(물가만)
  as_of      date not null,             -- 기준일(물가는 그달 1일, 환율은 그날)
  unit       text not null,             -- 2020=100, 원
  source     text not null,             -- 출처
  fetched_at timestamptz not null default now()  -- 받아 온 시각
);
alter table public.market_data enable row level security;

-- 방문자는 읽기만
revoke all on public.market_data from anon, authenticated;
grant select on public.market_data to anon;
drop policy if exists "market_data: 누구나 읽기" on public.market_data;
create policy "market_data: 누구나 읽기" on public.market_data for select to anon using (true);

-- 알림 함수(서버)만 저장할 수 있다. rows = [{ key, name, value, prev, year_ago, as_of, unit, source }, …]
create or replace function public.market_save(rows jsonb)
returns void
language sql
security definer
set search_path = ''
as $$
  insert into public.market_data (key, name, value, prev, year_ago, as_of, unit, source, fetched_at)
  select r->>'key', r->>'name', (r->>'value')::numeric, (r->>'prev')::numeric, (r->>'year_ago')::numeric,
         (r->>'as_of')::date, r->>'unit', r->>'source', now()
  from jsonb_array_elements(rows) r
  on conflict (key) do update set
    name = excluded.name, value = excluded.value, prev = excluded.prev, year_ago = excluded.year_ago,
    as_of = excluded.as_of, unit = excluded.unit, source = excluded.source, fetched_at = now();
$$;
revoke all on function public.market_save(jsonb) from public, anon, authenticated;
grant execute on function public.market_save(jsonb) to service_role;

-- 평일 UTC 2시 50분(한국 오전 11시 50분). 수출입은행 환율은 영업일 오전 11시쯤 나온다.
-- 11시 30분에는 이틀 연속 수출입은행 서버에 연결되지 않았다(2026-12-08·09). 11시 40분에는 됐다. 그래서 11시 50분
select cron.unschedule('market-daily') where exists (select 1 from cron.job where jobname = 'market-daily');
select cron.schedule('market-daily', '50 2 * * 1-5', $$ select private.call_notify('{"type":"MARKET"}'::jsonb) $$);

-- 지금 바로 한 번 돌려 보려면 (15장 시험):
-- select private.call_notify('{"type":"MARKET"}'::jsonb);
-- 저장된 값 보기:
-- select key, value, prev, year_ago, as_of, fetched_at from public.market_data order by key;
