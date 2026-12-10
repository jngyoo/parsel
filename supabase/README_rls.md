# Parsel RLS & Two-Window Query Guide (`README_rls.md`)

실행 순서: `data/schema.sql` → `data/seed_demo.sql` → `supabase/rls.sql` → `supabase/functions.sql` → (`supabase/rls_test.sql`로 검증)

---

## 1. Edge Function 호출 예시 (사용자 JWT만 사용)

Edge Function은 요청 헤더의 사용자 JWT를 그대로 전달해 Supabase 클라이언트를 만듭니다. 권한 상승 키는 사용하지 않으며, `cleared_facts_for`의 필터링은 전적으로 Postgres RLS가 수행합니다.

```ts
import { createClient } from "jsr:@supabase/supabase-js@2";

const supabase = createClient(
  Deno.env.get("SUPABASE_URL")!,
  Deno.env.get("SUPABASE_ANON_KEY")!,
  {
    global: {
      headers: { Authorization: req.headers.get("Authorization")! },
    },
  },
);

// 1) 초안 창구 (Drafting Window): RLS가 Rachel용 7개(또는 VP용 10개)만 반환
const { data: facts, error } = await supabase.rpc("cleared_facts_for", {
  p_recipient: recipientId,
});
if (error) throw error;

// 2) 초안 생성 (AI에는 `facts` 배열만 전달)
const draft = await generateDraft(facts);

// 3) 감사 로그 저장 — 반드시 cleared_facts_for가 반환한 ID 배열을 그대로 기록
await supabase.from("draft_logs").insert({
  recipient_id: recipientId,
  input_fact_ids: facts.map((f) => f.id),
  draft,
});
```

> **주의 (`draft_logs.input_fact_ids`):** 프론트엔드 상태나 별도 쿼리에서 사실 ID를 조합하지 말고, **방금 `cleared_facts_for(p_recipient)`가 반환한 `facts.map((f) => f.id)`를 그대로 저장**하세요. 그래야 화면의 "AI가 실제로 받은 사실 목록"과 DB 보안 경계가 1:1로 일치합니다.

발송 직전 검사 창구(Verification Window) 역시 같은 JWT 클라이언트로 호출합니다:

```ts
const { data: guardedFacts, error: checkErr } = await supabase.rpc(
  "restricted_facts_for",
  { p_recipient: recipientId },
);
// guardedFacts.status === 'restricted' -> block, 'unset' -> hold
```

---

## 2. 데모 슬라이드용 "3초 정책 SQL"

발표 화면에서 *"프롬프트로 부탁하는 게 아니라 Postgres RLS가 막습니다"*를 보여줄 때 아래 블록을 그대로 띄우면 3초 안에 읽힙니다.

```sql
CREATE POLICY facts_recipient_scope ON facts AS RESTRICTIVE FOR SELECT
USING (
  NULLIF(current_setting('app.recipient', true), '') IS NULL
  OR (company_restriction = false AND EXISTS (
    SELECT 1 FROM fact_audience fa
    WHERE fa.fact_id = facts.id
      AND fa.recipient_id = NULLIF(current_setting('app.recipient', true), '')::uuid
      AND fa.status = 'cleared'
  ))
);
```

---

## 3. 철학에 맞춘 설계 판단 근거 (한 줄 요약)

- **`cleared_facts_for` 내부에서 `app.recipient`를 즉시 원복:** `set_config(..., true)`로 트랜잭션 스코프를 걸고 `RETURN QUERY` 직후 이전 값으로 되돌려, 단일 트랜잭션 안의 후속 쿼리에도 수신자 시야가 새어 나가지 않게 했습니다.
- **`restricted_facts_for`를 `SECURITY INVOKER`로 유지:** 검사 창구도 호출자 JWT의 기본 `owner_id = auth.uid()` RLS 안에서만 동작하게 하고, 초안 스코프(`app.recipient` 활성 상태) 중 호출되면 예외를 던져 두 창구를 엄격히 분리했습니다.
- **`fact_audience` 행이 없는 사실은 `unset`으로 fail-closed 처리:** `cleared_facts_for`에서는 제외되고 `restricted_facts_for`에서는 `unset`으로 반환되어, 확인되지 않은 사실이 실수로 나가지 않고 전송 보류(`hold`)됩니다.
- **회사 제한 트리거를 `INSERT`/`UPDATE` + `facts.company_restriction`까지 이중 보호:** 사용자가 `fact_audience.status`를 바꾸거나 새 `cleared` 행을 삽입하거나 `facts.company_restriction`을 `false`로 내리는 우회 경로를 모두 막되, `seed_demo()`의 `DELETE` + `('restricted', 'company')` 재삽입은 허용했습니다.
