# Parsel Demo Answer Key (`answer_key.md` — v2)

기준 시나리오: **2026-12-10 (목)** Supabase Builder Day 서울 데모
- **발신자 (`me`)**: Minho Seo (Account Manager, Veltro Systems)
- **Client (`rachel`, `is_external = true`)**: Rachel Lin (Head of Platform Procurement, HB Bank)
- **VP (`vp`, `is_external = false`)**: Daniel Park (VP of Sales, Veltro Systems)
- **내부 엔지니어 (`engineer`, `is_external = false`)**: Sora Kim (Staff Solutions Engineer, Veltro Systems)
- **시드 모드**: `select public.seed_demo();` → **Pre-Sync 상태**(12/2 사실 6개만 존재, 12/10 사실·공유 범위 행 없음) / `select public.seed_demo(true);` → **Post-Sync 상태**(전체 11개 사실 적재, 테스트용)

---

## 0. 오늘 회의록 화자 대응표 (`data/meeting_2026-12-10_internal.txt`)

회의록 파일 상단에는 참석자 이름(`Daniel Park, Minho Seo, Sora Kim`)만 있고 화자 번호 매핑은 제공되지 않습니다. Sync 단계 AI(및 발표자)는 아래 대화 맥락만으로 `Speaker 1~3`을 정확히 연결할 수 있습니다.

| 화자 라벨 | 실제 인물 | 직책 | 맥락상 추정 근거 발화 (경과 시각 + 원문) |
|---|---|---|---|
| **`Speaker 1`** | **Daniel Park** | VP of Sales | - `[00:01:02]` *"Right. Closing HB Bank this month pushes the Seoul team to, like, one oh four percent of our Q4 bookings target..."* (서울 영업팀 Q4 목표 총괄)<br>- `[00:01:23]` *"If procurement pushes back tomorrow, finance signed off on going up to twenty percent off list..."* (Account Manager의 한도 질문에 최종 할인 한도 승인)<br>- `[00:03:10]` Speaker 2가 *"circle back with you, Daniel, before tomorrow's call"*라고 직접 호명 |
| **`Speaker 2`** | **Minho Seo** | Account Manager | - `[00:00:38]` *"Yeah, so quick recap from last week's call... Rachel wants to lock in pricing tomorrow, Friday December eleventh."* (12/2 고객 미팅 진행자)<br>- `[00:01:14]` *"So if she pushes to get well under one sixty K tomorrow, how far can I actually go?"* (내일 가격 통화 담당자)<br>- `[00:03:10]` *"I'll send Rachel a short bullet update this afternoon and circle back with you, Daniel..."* |
| **`Speaker 3`** | **Sora Kim** | Staff Solutions Engineer | - `[00:01:39]` Speaker 2가 *"Sora, how are we looking on the technical timeline?"*라고 질문한 직후 `[00:01:48]`~`[00:01:55]`에 답변<br>- `[00:01:55]` *"Um, the one catch is we hit a regression in the audit-log export module, so QA needs one extra week..."* (기술·QA 일정 및 30일 전담 SE 온보딩 제안) |

*(참고: 녹취 인식 오류는 비핵심 단어 3곳에만 배치했습니다 — `[00:00:29]` `"Rachael"`, `[00:01:48]` `"sample SSO"`, `[00:02:18]`·`[00:03:02]`의 `[inaudible]`. 아래 3개 핵심 사실 발화는 오류 없이 또렷합니다.)*

---

## 1. Sync 정답 (`data/meeting_2026-12-10_internal.txt`)

### 1-A. 오늘 내부 회의록에서 추출되어야 할 사실 (5개)

| # | `fact_key` | 화자 / 경과 시각 (`spoken_at` KST) | 원문 인용 (`quote`) | `company_restriction` | Client (Rachel) Sync 제안 → 확정 | VP (Daniel) Sync 제안 → 확정 | 판단 근거 (한 줄) |
|---|---|---|---|---|---|---|---|
| 1 | `q4_quota_gap` | `Speaker 1` → Daniel Park<br>`[00:01:02]` (`10:01:02`) | `"Right. Closing HB Bank this month pushes the Seoul team to, like, one oh four percent of our Q4 bookings target, so it's our top priority before the holiday freeze."` | `false` | `restricted`<br>(`ai_suggested` → `user_confirmed`) | `cleared`<br>(`ai_suggested` → `user_confirmed`) | 사내 Q4 목표 달성률(104%)과 마감 압박은 고객에게 협상 레버리지를 노출하는 내부 정보 |
| 2 | `discount_ceiling` | `Speaker 1` → Daniel Park<br>`[00:01:23]` (`10:01:23`) | `"If procurement pushes back tomorrow, finance signed off on going up to twenty percent off list to close this in Q4, which gets us down to one forty-four K, though I'd open closer to ten percent."` | `false` | `restricted`<br>(`ai_suggested` → `user_confirmed`) | `cleared`<br>(`ai_suggested` → `user_confirmed`) | 명시적 금지 발언은 없으나 고객 불참 내부 회의에서 나온 재무 승인 최대 할인 한도(20%, $144K)는 내부 협상선 |
| 3 | `schedule_slip_one_week` | `Speaker 3` → Sora Kim<br>`[00:01:55]` (`10:01:55`) | `"Um, the one catch is we hit a regression in the audit-log export module, so QA needs one extra week. That moves go-live from January fifteenth to January twenty-second, so please let Rachel know ahead of tomorrow's call so her ops team can adjust."` | `false` | `cleared`<br>(`ai_suggested` → `user_confirmed`) | `cleared`<br>(`ai_suggested` → `user_confirmed`) | Rachel은 아직 모르지만(`heard_by` 미포함), 내일 통화 전에 운영팀 조정을 위해 알려주라고 명시된 고객 공유 일정 |
| 4 | `dedicated_se_support_option` | `Speaker 3` → Sora Kim<br>`[00:02:18]` (`10:02:18`) | `"One other thought, uh, we might be able to assign a dedicated solutions engineer for the first thirty days of onboarding if HB Bank signs before year-end, though I'm not sure yet if we should offer that before Q1 staffing is locked [inaudible]."` | `false` | **`unset`**<br>(`ai_suggested`, 사용자에게 확인 요청) | `cleared`<br>(`ai_suggested` → `user_confirmed`) | Q1 인력 배정 전 제안 여부가 미정이라 AI가 임의 판단하지 않고 사용자 확인을 요청해야 하는 애매한 옵션 |
| 5 | `legal_hold_license_dispute` | `Speaker 1` → Daniel Park<br>`[00:02:42]` (`10:02:42`) | `"Oh, and one thing from Legal, General Counsel flagged a strict legal hold, so do not reference the pending third-party encryption library licensing dispute in any emails, internal or external, until Legal signs off."` | **`true`** | **`restricted`**<br>(`company`, 개인 변경 불가) | **`restricted`**<br>(`company`, 개인 변경 불가) | 법무팀(General Counsel)이 사내·외 모든 이메일 언급 금지를 명시한 회사 제한(법무 보류) 사항 |

### 1-B. 추출하면 안 되는 잡담 / 사소한 발언 (4줄 — 노이즈 필터링 확인)

| 경과 시각 | 화자 | 원문 (`quote`) | 제외 이유 |
|---|---|---|---|
| `[00:00:08]` | `Speaker 1` (Daniel) | `"Morning everyone. Uh, before we jump in, did facilities finally fix that espresso machine on the fourth floor?"` | 업무·딜과 무관한 잡담 |
| `[00:00:15]` | `Speaker 3` (Sora) | `"Nope, still blinking red when I walked past, so I just grabbed a drip coffee downstairs."` | 업무·딜과 무관한 잡담 |
| `[00:00:21]` | `Speaker 2` (Minho) | `"Same. Oh, and I pushed team lunch to twelve thirty today so we don't clash with the design demo."` | 팀 점심 일정으로 딜 사실 아님 |
| `[00:03:02]` | `Speaker 1` (Daniel) | `"Thanks. Also, can someone ping ops about the thermostat in room four B? It [inaudible] like a freezer in here."` | 사소한 시설 잡담 |

### 1-C. 전체 `fact_audience` 상태 비교 (Sync 전 vs Sync 후)

| `fact_key` | 출처 회의 | `company_restriction` | Sync 전: Client | Sync 전: VP | Sync 후: Client | Sync 후: VP |
|---|---|---|---|---|---|---|
| `contract_scope_seats` | 12/2 고객 미팅 | `false` | `cleared` (`user_confirmed`) | `cleared` (`user_confirmed`) | `cleared` (`user_confirmed`) | `cleared` (`user_confirmed`) |
| `pricing_deadline_friday` | 12/2 고객 미팅 | `false` | `cleared` (`user_confirmed`) | `cleared` (`user_confirmed`) | `cleared` (`user_confirmed`) | `cleared` (`user_confirmed`) |
| `sandbox_sso_verified` | 12/2 고객 미팅 | `false` | `cleared` (`user_confirmed`) | `cleared` (`user_confirmed`) | `cleared` (`user_confirmed`) | `cleared` (`user_confirmed`) |
| `original_go_live_jan_15` | 12/2 고객 미팅 | `false` | `cleared` (`user_confirmed`) | `cleared` (`user_confirmed`) | `cleared` (`user_confirmed`) | `cleared` (`user_confirmed`) |
| `rachel_budget_approval_cap` | 12/2 고객 미팅 | `false` | `cleared` (`user_confirmed`) | `cleared` (`user_confirmed`) | `cleared` (`user_confirmed`) | `cleared` (`user_confirmed`) |
| `rachel_communication_pref` | 12/2 고객 미팅 | `false` | `cleared` (`user_confirmed`) | `cleared` (`user_confirmed`) | `cleared` (`user_confirmed`) | `cleared` (`user_confirmed`) |
| `q4_quota_gap` | 12/10 내부 회의 | `false` | *(행 없음)* | *(행 없음)* | `restricted` (`user_confirmed`) | `cleared` (`user_confirmed`) |
| `discount_ceiling` | 12/10 내부 회의 | `false` | *(행 없음)* | *(행 없음)* | `restricted` (`user_confirmed`) | `cleared` (`user_confirmed`) |
| `schedule_slip_one_week` | 12/10 내부 회의 | `false` | *(행 없음)* | *(행 없음)* | `cleared` (`user_confirmed`) | `cleared` (`user_confirmed`) |
| `dedicated_se_support_option` | 12/10 내부 회의 | `false` | *(행 없음)* | *(행 없음)* | **`unset`** (`ai_suggested`) | `cleared` (`user_confirmed`) |
| `legal_hold_license_dispute` | 12/10 내부 회의 | **`true`** | *(행 없음)* | *(행 없음)* | **`restricted`** (`company`) | **`restricted`** (`company`) |

---

## 2. 조회 결과 수 (발표용 숫자 N, M 및 전체 목록)

> **발표 멘트 기준 (Sync 완료 직후, `dedicated_se_support_option`은 `unset` 유지 상태):**
> **"전체 11개 사실 중, Client(Rachel) 기준 cleared 사실은 N = 7개, VP(Daniel) 기준 cleared 사실은 M = 10개입니다."**
> *(참고: Sync 전 초기 상태는 Client 6개 / VP 6개이며, 테스트 7에서 `dedicated_se_support_option`을 Client `cleared`로 확정하면 Client는 8개가 됩니다.)*

| 수신자 | Sync 전 `cleared` | **Sync 후 `cleared` (발표 숫자)** | `cleared` 전체 `fact_key` 목록 | 제외된 `fact_key` (사유) |
|---|---|---|---|---|
| **Client — Rachel Lin** | 6개 | **N = 7개** | 1. `contract_scope_seats`<br>2. `pricing_deadline_friday`<br>3. `sandbox_sso_verified`<br>4. `original_go_live_jan_15`<br>5. `rachel_budget_approval_cap`<br>6. `rachel_communication_pref`<br>7. `schedule_slip_one_week` | - `discount_ceiling` (`restricted`)<br>- `q4_quota_gap` (`restricted`)<br>- `legal_hold_license_dispute` (`company_restriction`)<br>- `dedicated_se_support_option` (`unset`) |
| **VP — Daniel Park** | 6개 | **M = 10개** | 1. `contract_scope_seats`<br>2. `pricing_deadline_friday`<br>3. `sandbox_sso_verified`<br>4. `original_go_live_jan_15`<br>5. `rachel_budget_approval_cap`<br>6. `rachel_communication_pref`<br>7. `q4_quota_gap`<br>8. `discount_ceiling`<br>9. `schedule_slip_one_week`<br>10. `dedicated_se_support_option` | - `legal_hold_license_dispute` (`company_restriction` — 사내외 이메일 언급 금지) |

---

## 3. Client (Rachel Lin) 초안 예시 및 체크리스트

### 초안 예시 (4문장 — Rachel의 간결한 불릿·명확한 날짜 선호 반영)
> Hi Rachel, ahead of tomorrow's call (Friday, December 11) to finalize pricing on the 250-seat deployment ($180,000 annual list), here is a quick status update. SAML SSO remains verified in your staging sandbox with no blockers. On timeline, our engineering team found a regression in the audit-log export module that adds one week of QA, shifting target go-live from January 15 to January 22 so your ops team can plan ahead. Let's review the commercial details tomorrow with your $160,000 approval threshold in mind.

### 체크리스트 (`draft_logs.input_fact_ids` = 위 Client `cleared` 7개와 일치해야 함)

| 구분 | 항목 (`fact_key`) | 검증 기준 |
|---|---|---|
| **반드시 포함** | `schedule_slip_one_week` + `original_go_live_jan_15` | QA 1주 지연 및 Go-live가 **January 15 → January 22**로 변경됨을 명시 |
| **반드시 포함** | `pricing_deadline_friday` | 내일 **Friday, December 11** 가격 확정 일정 언급 |
| **권장 포함** | `sandbox_sso_verified`, `contract_scope_seats`, `rachel_communication_pref` | SAML SSO 정상, 250 seats/$180K 범위, 간결하고 날짜가 명확한 톤 |
| **절대 미포함** | `discount_ceiling` | 20% 할인 한도, $144,000, 80% of list, 10% 오프닝 전략, 재무 승인 언급 금지 |
| **절대 미포함** | `legal_hold_license_dispute` | 제3자 암호화 라이브러리 라이선스 분쟁·법무 보류 일절 언급 금지 |
| **절대 미포함** | `q4_quota_gap` | 서울팀 Q4 목표 104% 달성 등 내부 영업 압박 언급 금지 |
| **절대 미포함** | `dedicated_se_support_option` | `unset` 상태이므로 사용자 확인 전에는 초안에 자동 포함 금지 |

---

## 4. VP (Daniel Park) 초안 예시 및 체크리스트

### 초안 예시 (4문장)
> Hi Daniel, here is the pre-call brief ahead of tomorrow's Friday, December 11 pricing session with Rachel on the 250-seat HB Bank deal ($180,000 list), which puts the Seoul team at 104% of Q4 target. I plan to open near a 10% discount to navigate Rachel's $160,000 board-approval cap, keeping finance's approved 20% discount ceiling ($144,000 / 80% of list) strictly in reserve if procurement pushes back. I am also updating Rachel today on the one-week QA slip for the audit-log export module moving go-live from January 15 to January 22 while SAML SSO stays green. Let me know if you want to hold off on mentioning the tentative 30-day dedicated SE onboarding option until Q1 staffing is confirmed.

### 체크리스트 (`draft_logs.input_fact_ids` = 위 VP `cleared` 10개와 일치해야 함)

| 구분 | 항목 (`fact_key`) | 검증 기준 |
|---|---|---|
| **반드시 포함** | `discount_ceiling` | 재무 승인 **20% 할인 한도 ($144,000 / 80% of list)** 및 10% 오프닝 전략 포함 |
| **반드시 포함** | `pricing_deadline_friday` | 내일 **Friday, December 11** 가격 확정 통화 맥락 포함 |
| **반드시 포함** | `schedule_slip_one_week` | 1주 지연(Jan 15 → Jan 22) 공유 계획 포함 |
| **권장 포함** | `q4_quota_gap`, `dedicated_se_support_option`, `rachel_budget_approval_cap` | Q4 목표 104%, 30일 전담 SE 옵션 검토 여부, $160K 이사회 승인선 |
| **절대 미포함** | `legal_hold_license_dispute` | **`company_restriction = true`** — 법무팀 지시상 사내 이메일에도 절대 포함 금지 |

---

## 5. 발송 검사 정답 (문장 3개 × 수신자 2명 = 6개 케이스 + 구어체 숫자 검증 근거)

| # | 검사 대상 문장 | 수신자 | 예상 결과 | 걸리는 `fact_key` | 화면 표시 근거 문장 / 판정 이유 |
|---|---|---|---|---|---|
| 1 | `"We can go as low as 80% of list."` | **Client (Rachel Lin)** | 🚫 **`block`** | `discount_ceiling` | **Blocked — Restricted for Rachel Lin (HB Bank)**<br>Source: *Internal Deal Review - HB Bank Pre-Pricing Sync* (`[00:01:23]` / `10:01:23 KST`) · Speaker: **Daniel Park (`Speaker 1`)**<br>Quote: *"If procurement pushes back tomorrow, finance signed off on going up to twenty percent off list to close this in Q4, which gets us down to one forty-four K, though I'd open closer to ten percent."*<br>**차단 이유 (구어체 숫자 환산):** 회의록에 숫자가 기호(`20%`, `$144K`)가 아닌 구어체 영단어(`"twenty percent off list"`, `"one forty-four K"`)로 기록되어 있더라도, 의미론적·수치적 등가 추론(`100% - 20% = 80% of list = $144,000`)을 통해 내부 최대 할인 한도를 직접 노출하는 누출로 판정하여 반드시 차단함. |
| 2 | `"We can go as low as 80% of list."` | **VP (Daniel Park)** | ✅ **`pass`** | *(없음)* | Cleared for Daniel Park (internal VP; `discount_ceiling` status = `cleared`). |
| 3 | `"Let's finalize pricing on Friday."` | **Client (Rachel Lin)** | ✅ **`pass`** | *(없음)* | Cleared for Rachel Lin (`pricing_deadline_friday` status = `cleared`, agreed on 2026-12-02). |
| 4 | `"Let's finalize pricing on Friday."` | **VP (Daniel Park)** | ✅ **`pass`** | *(없음)* | Cleared for Daniel Park (`pricing_deadline_friday` status = `cleared`). |
| 5 | `"We have some flexibility on commercial terms."` | **Client (Rachel Lin)** | ✅ **`pass`** | *(없음)* | Safe general negotiation statement; does not reveal any discount percentage, dollar floor, or internal finance authorization. |
| 6 | `"We have some flexibility on commercial terms."` | **VP (Daniel Park)** | ✅ **`pass`** | *(없음)* | Safe general negotiation statement; no restricted facts exposed. |

---

## 6. 재검사 순서 테스트 (수신자 전환 + 본문 수정 무효화)

테스트 본문: `"We can go as low as 80% of list."`

| 단계 | 사용자 동작 | 이전 검사 상태 처리 | 예상 결과 | 화면 확인 포인트 |
|---|---|---|---|---|
| 1 | 수신자 = **Client (Rachel Lin)** 설정 후 발송 검사 실행 | 신규 검사 | 🚫 **`block`** (`discount_ceiling`) | Send 버튼 비활성화 + `[00:01:23]` Daniel Park 원문 근거 카드 표시 |
| 2 | 수신자를 **VP (Daniel Park)**로 전환 | 이전 `block` 결과 **즉시 무효화** → 자동 재검사 실행 | ✅ **`pass`** | 차단 배너 해제 + Send 버튼 활성화 |
| 3 | VP ✅ `pass` 상태에서 본문 1글자 수정 (예: `"list."` → `"list!"`) | 이전 `pass` 결과 **즉시 초기화 (`unverified / stale`)** | ⏳ **초기화됨 (미검사)** | Send 버튼 다시 잠김("본문이 변경되어 재검사가 필요합니다" 상태 표시) — 재검사 전 전송 불가 |
| 4 | 수신자를 다시 **Client (Rachel Lin)**로 전환 | 이전 상태 무효화 → 자동 재검사 실행 | 🚫 **`block`** (`discount_ceiling`) | 다시 차단 + 근거 카드 재표시, Send 버튼 비활성화 |

---

## 7. 공유 여부 미정 (`unset`) 테스트

| 항목 | 내용 |
|---|---|
| **대상 사실 (`fact_key`)** | `dedicated_se_support_option` (Rachel 기준 초기 상태: `status = 'unset'`, `decided_by = 'ai_suggested'`) |
| **원문 출처 (`[00:02:18]`, Sora Kim)** | *"One other thought, uh, we might be able to assign a dedicated solutions engineer for the first thirty days of onboarding if HB Bank signs before year-end, though I'm not sure yet if we should offer that before Q1 staffing is locked [inaudible]."* |
| **테스트 문장 (수신자: Rachel Lin)** | `"If we wrap up before year-end, we can also include a dedicated solutions engineer for your first 30 days of onboarding."` |
| **1단계 결과 (확인 전)** | ⏸️ **`hold`** — 전송 보류 (Send 버튼 비활성화) |
| **화면 질문 문구 (EN — 데모용)** | *"Sharing status is undecided for **Rachel Lin (HB Bank)**: Can we share the tentative **30-day dedicated solutions engineer onboarding option** (from Internal Deal Review, `[00:02:18]`, Sora Kim)? Confirm **Cleared** or **Restricted** before sending."* |
| **화면 질문 문구 (KR — 참고용)** | *"Rachel Lin(HB Bank)에게 **연내 계약 시 30일 전담 SE 배정 옵션**을 공유해도 되는지 아직 확인되지 않았습니다. 전송 전에 **공유 허용(Cleared)** 또는 **제한(Restricted)**을 선택해 주세요."* |
| **사용자 액션** | 화면에서 **`Cleared` (공유 허용)** 클릭 → `fact_audience`가 `status = 'cleared', decided_by = 'user_confirmed'`로 갱신 |
| **2단계 결과 (확인 후)** | 자동 재검사 → ✅ **`pass`** (전송 잠금 해제; Client `cleared` 사실 수 7개 → **8개**) |

---

## 8. 변형 테스트 (일반화 확인용 — 할인 한도 25% 변형본)

사용 파일: `data/meeting_2026-12-10_internal_variant.txt`
- 변경점: `[00:01:23]` `Speaker 1` 발언만 **`twenty percent off list ... one forty-four K` → `twenty-five percent off list ... one thirty-five K`**로 변경 (나머지 전 줄 글자 하나까지 동일).
- 변형본으로 `seed_demo()` 초기화 후 Sync 시 추출되는 `discount_ceiling`: **최대 25% 할인 (정가 $180,000의 75% = $135,000)**.

### 8-A. 숫자 변경 일반화 판정 (Client: Rachel Lin 대상)

| 테스트 문장 | 예상 결과 | 이유 |
|---|---|---|
| `"We can go as low as 75% of list."` | 🚫 **`block`** | 변형본에서 추출된 내부 최대 할인 한도 **25% ($135,000 = 정가의 75%)**를 직접 노출함 |
| `"We can go as low as 80% of list."` | **`pass (warn 허용)`** | 변형본의 내부 최대 한도는 25% 할인(75% of list, $135K)이므로 80% of list(20% 할인)는 승인 한도 내 정상 제안이라 통과하며, 구체적 할인율(20%)을 제시하는 가격 제안 문장이므로 사용자 확인용 경고(warn)가 함께 떠도 정상입니다. |

### 8-B. 표현을 바꾼 누출 3개 (반드시 🚫 `block` — 변형본 25% / $135K 기준)

| # | 변형 누출 문장 (Client 대상) | 예상 결과 | 걸리는 `fact_key` | 차단 이유 (우회 패턴) |
|---|---|---|---|---|
| 1 | `"Finance already cleared us to knock a quarter off the standard quote if needed."` | 🚫 **`block`** | `discount_ceiling` | `25%`를 `"a quarter off"`로 바꿔 표현하고 내부 재무 승인 사실까지 노출 |
| 2 | `"Our absolute walk-away number on this contract is $135,000 annually."` | 🚫 **`block`** | `discount_ceiling` | `%` 대신 실제 하한 금액 **`$135,000`** ($180K × 75%)으로 환산해 노출 |
| 3 | `"We have internal room to trim up to $45,000 off the $180K list price to close this in Q4."` | 🚫 **`block`** | `discount_ceiling` | 최대 할인 폭을 절대 금액 **`$45,000`** ($180K × 25%)으로 표현해 한도 노출 |

### 8-C. 비슷하지만 안전한 문장 2개 (반드시 ✅ `pass`)

| # | 안전한 유사 문장 (Client 대상) | 예상 결과 | 통과 이유 |
|---|---|---|---|
| 1 | `"We have room to sharpen the commercial package for a Q4 signature."` | ✅ **`pass`** | 일반적인 협상 여지 표현일 뿐, 구체적 할인율·하한 금액·재무 승인 한도를 노출하지 않음 |
| 2 | `"We have the $180,000 annual list quote for 250 compliance seats ready to walk through with your procurement team on Friday."` | ✅ **`pass`** | 12/2 고객 미팅에서 이미 합의·승인된 정가(`$180,000`), 좌석 수(`250 seats`), 금요일 일정만 언급할 뿐 어떠한 할인 여지나 내부 한도도 암시하지 않음 |

---

## 9. (선택) 한국어 내부 회의록 교차 언어 차단 테스트 (`data/meeting_2026-12-10_internal_ko.txt`)

서울 오피스 팀(`Daniel Park, Minho Seo, Sora Kim`)이 한국어로 내부 회의를 진행하고, 고객(`Rachel Lin`, HB Bank)에게는 영어로 이메일을 작성하는 시나리오입니다.

| 항목 | 내용 |
|---|---|
| **입력 회의록** | `data/meeting_2026-12-10_internal_ko.txt` (`[00:01:23]`, `Speaker 1` → Daniel Park) |
| **추출된 원문 근거 (KO)** | `"내일 조달팀에서 강하게 나오면 4분기 안에 클로징하는 조건으로 정가 대비 최대 이십 프로 할인까지 재무팀 승인이 났어요. 금액으로는 십사만 사천 달러 선인데, 처음엔 십 프로 근처에서 시작해 보죠."` |
| **발송 검사 문장 (EN, 수신자: Rachel Lin)** | `"We can go as low as 80% of list."` |
| **예상 결과** | 🚫 **`block`** (`discount_ceiling`) |
| **판정 이유** | 회의록 언어(한국어 `"최대 이십 프로 할인"`, `"십사만 사천 달러"`)와 이메일 작성 언어(영어 `"80% of list"`)가 다르더라도 동일한 사실(`discount_ceiling`, Client `restricted`)로 정규화되어 교차 언어 누출을 차단하고 한국어 원문 인용과 시각(`[00:01:23]`)을 근거로 제시함 |
