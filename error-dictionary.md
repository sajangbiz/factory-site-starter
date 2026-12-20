# 오류 사전 (내려받기 자료)

> 책 본문에는 "증상 → 먼저 볼 곳 → Claude에게 보낼 말"만 둔다. 붙여 넣을 SQL과 원인별 표는 여기 모은다. 도구 화면이 바뀌면 이 파일을 먼저 고친다.
> 번호는 `장-순번`이다. 본문에서 "오류 사전 13-1"처럼 부른다.
> 모든 SQL은 Supabase **SQL Editor**에서 새 쿼리에 붙여 넣고 **Run**한다. 표에 보이는 시각은 세계 표준시(UTC)다. 한국 시각은 9시간을 더한다.

---

## 13-1. 문의는 됐는데 카톡이 안 온다 — 알림 장치 기록 보기
**언제:** 문의함 `inquiries`의 `notified_at`이 비어 있을 때 (13장 🔧 **안 될 때**)
**주의:** 이 기록은 **6시간쯤만** 남는다. 카톡이 안 온 날 바로 본다.

```sql
select id, status_code, left(content::text, 120) as 내용, created
from net._http_response order by created desc limit 5;
```

맨 위 줄을 보고 고친다.

| 보이는 것 | 고칠 곳 |
|---|---|
| 404, NOT_FOUND | Vault `notify_url` 주소가 틀렸다 (13장 3단계) |
| 401, Invalid API key | Vault `secret_key`가 `default` 비밀 키가 아니다 (13장 3단계) |
| 401, legacy | 함수 Settings의 JWT 스위치가 켜져 있다 → OFF (13장 3단계) |
| 500, "카카오 토큰이 없습니다" | 13장 4단계 8번(토큰 SQL 실행)을 안 했다 |
| 502, "카카오 토큰 갱신 실패 (… invalid_grant …)" | 카톡 연결이 끊겼다 → 13장 4단계를 다시 한다 |

- 함수 **Logs** 화면은 맨 아래 줄(토큰)만 보여 준다. 주소나 비밀 키가 틀리면 Logs에는 아무것도 남지 않으니, 위 SQL 결과로 가린다.
- 고친 뒤에는 13-2로 못 간 알림을 다시 보낸다.

위 표의 404·401·502는 저자가 시험 환경에서 일부러 고장을 내어 본 결과다.

---

## 13-2. 못 간 알림 다시 보내기
**언제:** 13-1에서 원인을 고친 뒤, 또는 17장 주간 점검에서 `카톡감`이 `false`인 문의가 있을 때
**하는 일:** 최근 3일 동안 알림이 안 간 문의만 골라 카톡을 다시 보낸다.

```sql
select private.call_notify(
  jsonb_build_object(
    'type', 'INSERT', 'record', to_jsonb(i) - 'consent'
  )
)
from private.inquiries i
where notified_at is null
  and created_at > now() - interval '3 days';
```

- **한 번만** Run하고 카톡과 문의함의 `notified_at`(알림 시각)이 채워지는지 본다. 보내기는 바로 끝나지 않아서, 처리되기 전에 다시 누르면 같은 카톡이 두 번 갈 수 있다.
- 다시 보낸 카톡은 처음 카톡과 똑같이 생겼다. 문의함의 `created_at`과 `notified_at`이 몇 분 이상 벌어져 있으면 다시 보낸 것이다.
- **이미 알림이 간 문의를 다시 받고 싶을 때**(예: 14장 3단계 전에 받은 도면 카톡): 이 SQL은 `notified_at`이 빈 문의만 고른다. 먼저 그 문의의 알림 시각을 비운다(접수 번호는 그 문의의 것으로).
```sql
update private.inquiries
set notified_at = null
where no = 'Q-20261207-0005';
```
  그다음 위 SQL을 Run한다.
