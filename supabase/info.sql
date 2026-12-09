-- 시장 정보 페이지 (16장). 15장 market.sql을 먼저 실행한 뒤,
-- SQL Editor에 통째로 붙여 넣고 Run을 한 번 누른다. 다시 실행해도 괜찮다.
--
-- 하는 일
-- 1. 평일 한국 오전 11시 40분(15장 갱신 10분 뒤)에 알림 함수를 부른다(type INFO).
-- 2. 알림 함수가 받아 오는 것
--    - 철강·알루미늄·구리·냉연강판 생산자물가 최근 12달 흐름(그래프) → market_data.series
--    - 엔(100엔)·위안 환율 → market_data에 한 줄씩(jpy, cny)
-- 3. 홈페이지 시장 정보 페이지가 공개 키로 market_data 표를 읽어 보여 준다. 실패하면 카톡으로 "시장 정보 갱신 실패"가 온다.
--
-- 지키는 것
-- 1. 표는 공개 정보만 담는다(고객 정보 없음). 방문자(공개 키)는 읽기만 된다(15장 market.sql).
-- 2. 인증키는 15장에서 넣은 함수 Secrets를 그대로 쓴다. 새로 넣을 키는 없다.

-- 소재값 흐름 칸을 더한다(15장 표에 칸 하나)
alter table public.market_data add column if not exists series jsonb;

-- 저장 함수를 흐름 칸까지 받게 바꾼다. 15장 갱신(MARKET)은 흐름을 보내지 않으므로 그때는 있던 흐름을 그대로 둔다
create or replace function public.market_save(rows jsonb)
returns void
language sql
security definer
set search_path = ''
as $$
  insert into public.market_data (key, name, value, prev, year_ago, as_of, unit, source, series, fetched_at)
  select r->>'key', r->>'name', (r->>'value')::numeric, (r->>'prev')::numeric, (r->>'year_ago')::numeric,
         (r->>'as_of')::date, r->>'unit', r->>'source', r->'series', now()
  from jsonb_array_elements(rows) r
  on conflict (key) do update set
    name = excluded.name, value = excluded.value, prev = excluded.prev, year_ago = excluded.year_ago,
    as_of = excluded.as_of, unit = excluded.unit, source = excluded.source,
    series = coalesce(excluded.series, public.market_data.series), fetched_at = now();
$$;
revoke all on function public.market_save(jsonb) from public, anon, authenticated;
grant execute on function public.market_save(jsonb) to service_role;

-- 평일 UTC 2시 40분(한국 오전 11시 40분). 15장 market-daily(11시 50분)와 따로 돈다
select cron.unschedule('info-daily') where exists (select 1 from cron.job where jobname = 'info-daily');
select cron.schedule('info-daily', '40 2 * * 1-5', $$ select private.call_notify('{"type":"INFO"}'::jsonb) $$);

-- 지금 바로 한 번 돌려 보려면 (16장 시험):
-- select private.call_notify('{"type":"INFO"}'::jsonb);
-- 저장된 값 보기:
-- select key, value, as_of, jsonb_array_length(series) as months from public.market_data order by key;
