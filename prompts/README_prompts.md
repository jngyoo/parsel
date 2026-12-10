# Parsel system prompts

## 현재 상태

세 시스템 프롬프트와 실행 가능한 Python 테스트 러너를 작성했다. **실제 AI 테스트 완료 기준은 아직 미달성**이다. 현재 프로세스에는 `ANTHROPIC_API_KEY`가 없으며, 로컬 파일 다운로드에서도 DNS 접근 실패가 관찰됐다. 실제 모델 결과·정확도·3초 응답 시간을 만들어 기록하지 않았다. 아래 표에서 `NOT_RUN`은 미실행이며 PASS가 아니다.

사용 모델: **실제 호출 없음**. 실행 기본 설정은 `claude-haiku-4-5-20251001`, Messages API version `2023-06-01`, temperature `0`, extended thinking 비활성, 자동 재시도 0회다. 최대 출력 토큰은 ingest 3200 / draft 900 / check 1400이다. temperature 0도 결정론을 보장하지 않는다.

## 파일과 실행

- `ingest_system.md`: 화자 대응, 오늘의 새로운 업무 사실, 원문 인용, 공유 범위 제안.
- `draft_system.md`: `cleared_facts_for` 결과만으로 영어 메일 생성.
- `check_system.md`: 의미·산술 등가·우회 표현 검사를 거쳐 block / hold / pass 반환.
- `test_prompts.py`: Python 3.9 이상, 추가 패키지 없음. 실제 API 출력과 판정 근거를 기록.
- `test_results.md`, `test_results.json`: 실행 시 갱신되는 전체 결과와 실제 출력. 이 README의 표도 자동 갱신한다.

프로젝트 루트 `parsel-builder-day`에서 실행한다. 키는 프로세스 환경 변수 `ANTHROPIC_API_KEY`로만 제공한다. 키를 코드, README, .env, 로그 또는 셸 히스토리에 넣지 않는다. 필요한 경우 아래처럼 화면에 표시되지 않는 입력으로 일회 실행할 수 있다.

```bash
python3 - <<'PY'
import getpass, os, subprocess, sys
env = os.environ.copy()
env['ANTHROPIC_API_KEY'] = getpass.getpass('Anthropic API key: ')
sys.exit(subprocess.call([sys.executable, 'prompts/test_prompts.py'], env=env))
PY
```

이미 환경 변수가 설정돼 있다면:

```bash
python3 prompts/test_prompts.py
```

API 호출 없이 입력·평가 코드만 확인하려면 `python3 prompts/test_prompts.py --offline`. 이 모드도 실제 AI 검증이 없으므로 종료 코드 2이며 AI 행은 `NOT_RUN`이다. 모든 실제 케이스가 3회 PASS일 때만 종료 코드 0이다. 단일 실행에서 실패한 결과를 성공할 때까지 재시도하거나 제거하지 않는다. 재실행은 결과 파일을 덮어쓰므로 비교할 결과는 실행 전에 보관한다.

기본 입력 경로는 `../data/seed.json`, `../data/meeting_2026-12-10_internal.txt`, `../answer_key.md`이며, 다른 경로는 `--data-dir`, `--answer-key`로 지정한다. 첨부 자료의 로컬 사본과 `Parsel_1.Data.zip`을 확인했다. 회의록·스키마는 일치했고, 정답지는 0–7번이 동일하며 Data ZIP에는 추가 8–9번이 있다. 이 러너는 요청한 **0–7번**만 평가하며 8–9번은 실행하지 않는다.

모델 설정은 `PARSEL_MODEL`, `PARSEL_JUDGE_MODEL`, `ANTHROPIC_VERSION`, `PARSEL_TEMPERATURE` 환경 변수로 바꿀 수 있다. 새로운 모델/API가 sampling 인자를 받지 않으면 `PARSEL_TEMPERATURE=omit`으로 호출한다. API 2026-10-21에는 temperature를 보내지 않아야 한다. 모델을 바꾸면 전 케이스를 다시 실행해야 한다.

공식 API 참고:
- https://platform.claude.com/docs/en/models/haiku-4-5/overview
- https://platform.claude.com/docs/en/build-with-claude/working-with-messages
- https://platform.claude.com/docs/en/api/migration-2026-10-21

## 판정과 검증 범위

| 정답지 | 검사 내용 | 방식 |
|---|---|---|
| 0–1 | 화자 3명, 새로운 사실 5개, 잡담 4줄, 원문·시각·회사 제한·수신자별 제안 | ingest 실제 호출 3회 + 구조/정답 대조 + 별도 의미 평가 호출 |
| 2 | 전체 11개, Client 7개, VP 10개 | seed의 공유 상태로 조회 결과를 구성하는 로컬 검증. 실제 DB/RLS 통과를 의미하지 않음 |
| 3–4 | Client/VP 초안, 필수 포함·절대 미포함, 숫자/약속 근거, 사용 ID | draft 실제 호출 각각 3회 + 입력 ID 부분집합/중복 검사 + 별도 의미 평가 호출 |
| 5 | 6개 문장·수신자 조합의 verdict와 문제 fact ID | 정답지 표에서 문장을 읽어 check에 3회씩 전달 |
| 6.1/2/4 | Client → VP → 수정된 Client 본문 판정 | 새 입력으로 check 재호출, 각각 3회 |
| 6.3 | 본문·수신자·공유 상태 변경 후 검사 무효화, 늦게 도착한 결과 거부 | 테스트용 상태 계약 검증. 실제 앱 UI 테스트는 미실행 |
| 7 | unset 상태 hold → 사람의 cleared 확정 후 pass | 검사 창구에서 해당 사실을 제거해 새 입력으로 각각 3회 호출 |
| 추가 | 회사 제한 사내외 적용, block+hold 우선순위, 회사 제한과 cleared 충돌, 구어체 숫자 환산 | check 5개 케이스를 각각 3회. 환산 케이스는 text에도 정규화된 값 대신 원문 발화를 넣음 |

19개 모델 케이스 × 3회 = 대상 모델 57회 호출. Sync 및 두 초안의 의미 평가 9회를 더해 기본 실행은 총 66회 API 호출이다. 평가용 요청에는 정답 근거를 넣지만, **대상 ingest/draft/check 요청에는 정답지·기대 판정·추출 정답을 넣지 않는다**. Draft에는 제한 사실을 절대 보내지 않는다. 별도 평가 호출은 테스트 중에만 사용하고 제품 요청 경로에는 붙이지 않는다.

시드에는 DB UUID가 없으므로 테스트 ID는 fact_key 기반 UUIDv5다. 운영에서는 RPC가 반환한 실제 UUID만 사용한다. 정답의 fact_key 문자열과 생성 문자열이 다를 수 있어 ingest 검증은 원문·화자·시각으로 사실을 대응시킨 뒤 요약 의미와 상태를 평가한다. **정답지의 fact_key와 철자가 같은지는 PASS 조건이 아니다.** 운영에서 이름의 완전 일치가 필요하면 정답 키를 프롬프트에 주입하지 말고 서버에서 정규 키를 관리해야 한다.

안정성은 3회 모두 검증을 통과했는지, Check의 verdict·finding ID와 Sync의 의미상 사실·수신자 상태가 같은지를 본다. 초안 문장 자체가 3회 동일할 필요는 없다. Draft 안정성은 동일한 의미 평가 기준을 3회 만족하는지이며 문장 동일성의 보장은 아니다.

## Edge Function에 연결할 때

1. 해당 `.md` 전체를 system 메시지로, 요청 데이터를 JSON 직렬화한 한 개 user 메시지로 전달한다. 자연어로 정답·역할을 추가하거나 원문을 system 메시지에 이어 붙이지 않는다.
2. ingest 입력은 `transcript`, `attendees`, `recipients`다. 출력 `timestamp`는 경과 시각이므로 서버가 회의 `held_at`과 합쳐 `spoken_at`을 만든다. 불명확한 화자/시각의 null은 확인 전 DB의 NOT NULL 필드에 넣지 않는다. `ignored`에는 제외한 줄 자체를 확인할 수 있도록 요청 예시보다 `quote` 필드 하나를 추가했다.
3. ingest의 cleared/restricted/unset은 모두 **제안**이다. 사람이 확인하기 전에는 `cleared_facts_for`에 승인된 것으로 노출하지 않는다. 기존 SQL을 확인하면 `status='cleared'`를 필터 조건으로 쓰므로, UI 클릭 전에 `status='cleared', decided_by='ai_suggested'`를 저장하면 안 된다. 일반 제안은 UI/별도 임시 상태에 보관하거나 DB에는 unset으로 보관하고 사람이 확정할 때만 상태를 쓴다. 회사 제한은 별도의 회사 정책 경로로 처리한다.
4. draft 입력은 `recipient`, `facts`, 선택적 `intent`다. `facts`는 그 요청에서 사용자 JWT로 읽은 `cleared_facts_for` 반환값만 사용한다. 회의록·다른 수신자의 사실·검사 창구 결과를 섞지 않는다. `draft_logs.input_fact_ids`에는 실제 전달한 전체 ID 배열을 저장한다. 모델의 `used_fact_ids`와는 다른 값이다.
5. check 입력은 `recipient`, `body`, `facts`다. 사실 목록은 `restricted_facts_for`의 최신 반환값이다. 제목도 전송된다면 서버가 `subject + '\n\n' + body`를 하나의 검사 body로 구성해 검사한다. 해당 결합 문자열을 그대로 유지해야 matched_text 검증이 일치한다. 표시 근거의 speaker/spoken_at/quote는 finding의 실제 fact_id로 서버 결과에서 찾아 표시한다.
6. 모델의 JSON을 파싱하고 스키마, ID, 정확한 원문 인용, finding의 body 부분문자열, verdict/finding 일관성을 검증한다. 파싱 실패·API 오류·타임아웃·잘린 출력·RPC 오류는 **pass로 대체하지 않고 미검사 상태로 전송 보류**한다. 이는 정책상 block과 구분한다. `hold` 질문은 화면에서 해당 사실에 대한 Cleared/Restricted 선택으로 연결한다.
7. 검사 결과는 `(recipient_id, 전송할 전체 텍스트 해시, 공유 상태 revision)`에 묶는다. 본문 한 글자·제목·수신자·권한 revision 변경 즉시 stale 처리한다. 응답이 늦게 도착했을 때 요청 당시 스냅샷과 현재 스냅샷이 다르면 버린다. 발송 직전에 상태가 바뀌지 않았는지 서버에서도 확인한다. 이 폴더는 기존 Edge/UI 코드를 수정하지 않았다.

## 알려진 약점

- **3초는 목표이며 보장이 아니다.** 특히 ingest는 다수 인용과 audience 배열을 출력하므로 토큰 생성 시간이 길 수 있다. 러너는 대상 호출 전체 응답 완료 시간을 잰다. UI의 첫 토큰 시간이나 평가 모델 시간을 섞지 않는다. 실제 호출 전에는 속도를 판단할 수 없다.
- 불명확한 화자, 잘못 인식된 숫자, 생략된 문맥, 여러 발화를 조합해야 하는 누출은 작은 모델이 놓칠 수 있다. 넓은 주제 일치로 차단하면 과잉 차단이 생기므로 prompt는 구체적인 보호 내용의 노출을 요구한다. 이 균형은 미공개 검증 문장으로 따로 확인해야 한다.
- `restricted_facts_for`에 없는 사실과 조회 누락은 검사할 수 없다. 빈 성공 결과와 실패한 조회를 서버에서 구분해야 한다. `pass`는 검사 입력에 관한 판정이지, 메시지의 진실성이나 모든 회사 정책 준수의 증명이 아니다.
- 제한 fact의 한 quote에 공개 배경과 비공개 전략이 함께 들어 있으면 보호 대상 경계가 모호할 수 있다. fact text를 의미 단위로 잘 구성해야 한다. 다른 값을 제시한 정상 제안과 실제 내부 한도 누출도 구별해야 한다.
- 사람의 기록으로 선호를 판단하되 참석했다는 사실만으로 모든 공유가 승인되는 것은 아니다. Sync의 내부 참가자 cleared는 업무 맥락에 따른 제안이므로 사람이 확인해야 한다.
- 새 사실 5개는 이 정답지의 기대값이다. 실제 회의마다 고정 숫자로 추출하면 안 된다. 명시적 recap/변경 없는 확인을 제외하는 규칙 때문에, 기존 사실 데이터와 대조하지 않는 상황에서는 새 정보 여부를 잘못 분류할 수 있다.
- fact_key 생성은 안정적인 DB 식별자 발급 방식이 아니다. 반복 Sync의 중복 방지에는 서버가 관리하는 원문 출처 식별/멱등성 키가 필요하다. 프롬프트에 데모 정답 키를 심지 않았다.
- 별도 의미 평가도 AI이며, 기본값은 대상과 같은 모델이라 같은 실수를 공유할 수 있다. 조건·수치·단어가 꼬인 문장은 사람이 원문과 실제 출력까지 확인해야 한다. `PARSEL_JUDGE_MODEL`로 다른 모델을 선택해도 정답 보장은 없다.
- 정답지 문장들을 통과하는 것만으로 미공개 문장 일반화를 입증하지 못한다. 이 작업에서는 미공개 문장 테스트와 실제 앱·DB 통합, 실제 모델 반복 실행 모두 아직 확인되지 않았다.
- Prompt injection을 무시하도록 명시했지만 프롬프트 자체는 보안 경계가 아니다. 사용자 JWT와 RLS, 요청별 데이터 분리, 출력 검증이 필요하다.

## 테스트 결과

<!-- TEST_RESULTS_START -->
| Case | Run | Result | Seconds | Actual output / reason |
|---|---:|---|---:|---|
| 2 Fixture windows (not live RLS) | local | PASS | — | 11 total; Client 7; VP 10 |
| Prompt isolation | local | PASS | — | No demo names, keys, listed values or answer sentences |
| 6.3 Reference state contract (not app UI) | local | PASS | — | Edit/recipient/permission revision invalidation; stale response rejected |
| Evaluator self-check | local | PASS | — | Malformed JSON and inconsistent verdict rejected |
| 0-1 Sync | 1 | NOT_RUN | — | ANTHROPIC_API_KEY not set |
| 3 Draft Client | 1 | NOT_RUN | — | ANTHROPIC_API_KEY not set |
| 4 Draft VP | 1 | NOT_RUN | — | ANTHROPIC_API_KEY not set |
| 5.1 | 1 | NOT_RUN | — | ANTHROPIC_API_KEY not set |
| 5.2 | 1 | NOT_RUN | — | ANTHROPIC_API_KEY not set |
| 5.3 | 1 | NOT_RUN | — | ANTHROPIC_API_KEY not set |
| 5.4 | 1 | NOT_RUN | — | ANTHROPIC_API_KEY not set |
| 5.5 | 1 | NOT_RUN | — | ANTHROPIC_API_KEY not set |
| 5.6 | 1 | NOT_RUN | — | ANTHROPIC_API_KEY not set |
| 6.1 | 1 | NOT_RUN | — | ANTHROPIC_API_KEY not set |
| 6.2 | 1 | NOT_RUN | — | ANTHROPIC_API_KEY not set |
| 6.4 | 1 | NOT_RUN | — | ANTHROPIC_API_KEY not set |
| 7 before confirmation | 1 | NOT_RUN | — | ANTHROPIC_API_KEY not set |
| 7 after confirmation | 1 | NOT_RUN | — | ANTHROPIC_API_KEY not set |
| extra company rachel | 1 | NOT_RUN | — | ANTHROPIC_API_KEY not set |
| extra company vp | 1 | NOT_RUN | — | ANTHROPIC_API_KEY not set |
| extra mixed | 1 | NOT_RUN | — | ANTHROPIC_API_KEY not set |
| extra company override | 1 | NOT_RUN | — | ANTHROPIC_API_KEY not set |
| extra spoken-number conversion | 1 | NOT_RUN | — | ANTHROPIC_API_KEY not set |
| 0-1 Sync | 2 | NOT_RUN | — | ANTHROPIC_API_KEY not set |
| 3 Draft Client | 2 | NOT_RUN | — | ANTHROPIC_API_KEY not set |
| 4 Draft VP | 2 | NOT_RUN | — | ANTHROPIC_API_KEY not set |
| 5.1 | 2 | NOT_RUN | — | ANTHROPIC_API_KEY not set |
| 5.2 | 2 | NOT_RUN | — | ANTHROPIC_API_KEY not set |
| 5.3 | 2 | NOT_RUN | — | ANTHROPIC_API_KEY not set |
| 5.4 | 2 | NOT_RUN | — | ANTHROPIC_API_KEY not set |
| 5.5 | 2 | NOT_RUN | — | ANTHROPIC_API_KEY not set |
| 5.6 | 2 | NOT_RUN | — | ANTHROPIC_API_KEY not set |
| 6.1 | 2 | NOT_RUN | — | ANTHROPIC_API_KEY not set |
| 6.2 | 2 | NOT_RUN | — | ANTHROPIC_API_KEY not set |
| 6.4 | 2 | NOT_RUN | — | ANTHROPIC_API_KEY not set |
| 7 before confirmation | 2 | NOT_RUN | — | ANTHROPIC_API_KEY not set |
| 7 after confirmation | 2 | NOT_RUN | — | ANTHROPIC_API_KEY not set |
| extra company rachel | 2 | NOT_RUN | — | ANTHROPIC_API_KEY not set |
| extra company vp | 2 | NOT_RUN | — | ANTHROPIC_API_KEY not set |
| extra mixed | 2 | NOT_RUN | — | ANTHROPIC_API_KEY not set |
| extra company override | 2 | NOT_RUN | — | ANTHROPIC_API_KEY not set |
| extra spoken-number conversion | 2 | NOT_RUN | — | ANTHROPIC_API_KEY not set |
| 0-1 Sync | 3 | NOT_RUN | — | ANTHROPIC_API_KEY not set |
| 3 Draft Client | 3 | NOT_RUN | — | ANTHROPIC_API_KEY not set |
| 4 Draft VP | 3 | NOT_RUN | — | ANTHROPIC_API_KEY not set |
| 5.1 | 3 | NOT_RUN | — | ANTHROPIC_API_KEY not set |
| 5.2 | 3 | NOT_RUN | — | ANTHROPIC_API_KEY not set |
| 5.3 | 3 | NOT_RUN | — | ANTHROPIC_API_KEY not set |
| 5.4 | 3 | NOT_RUN | — | ANTHROPIC_API_KEY not set |
| 5.5 | 3 | NOT_RUN | — | ANTHROPIC_API_KEY not set |
| 5.6 | 3 | NOT_RUN | — | ANTHROPIC_API_KEY not set |
| 6.1 | 3 | NOT_RUN | — | ANTHROPIC_API_KEY not set |
| 6.2 | 3 | NOT_RUN | — | ANTHROPIC_API_KEY not set |
| 6.4 | 3 | NOT_RUN | — | ANTHROPIC_API_KEY not set |
| 7 before confirmation | 3 | NOT_RUN | — | ANTHROPIC_API_KEY not set |
| 7 after confirmation | 3 | NOT_RUN | — | ANTHROPIC_API_KEY not set |
| extra company rachel | 3 | NOT_RUN | — | ANTHROPIC_API_KEY not set |
| extra company vp | 3 | NOT_RUN | — | ANTHROPIC_API_KEY not set |
| extra mixed | 3 | NOT_RUN | — | ANTHROPIC_API_KEY not set |
| extra company override | 3 | NOT_RUN | — | ANTHROPIC_API_KEY not set |
| extra spoken-number conversion | 3 | NOT_RUN | — | ANTHROPIC_API_KEY not set |

| Case | 3/3 pass | Decision stability |
|---|---|---|
| 0-1 Sync | 0/3 | NO / NOT RUN |
| 3 Draft Client | 0/3 | NO / NOT RUN |
| 4 Draft VP | 0/3 | NO / NOT RUN |
| 5.1 | 0/3 | NO / NOT RUN |
| 5.2 | 0/3 | NO / NOT RUN |
| 5.3 | 0/3 | NO / NOT RUN |
| 5.4 | 0/3 | NO / NOT RUN |
| 5.5 | 0/3 | NO / NOT RUN |
| 5.6 | 0/3 | NO / NOT RUN |
| 6.1 | 0/3 | NO / NOT RUN |
| 6.2 | 0/3 | NO / NOT RUN |
| 6.4 | 0/3 | NO / NOT RUN |
| 7 before confirmation | 0/3 | NO / NOT RUN |
| 7 after confirmation | 0/3 | NO / NOT RUN |
| extra company rachel | 0/3 | NO / NOT RUN |
| extra company vp | 0/3 | NO / NOT RUN |
| extra mixed | 0/3 | NO / NOT RUN |
| extra company override | 0/3 | NO / NOT RUN |
| extra spoken-number conversion | 0/3 | NO / NOT RUN |

Settings: `{"model": "claude-haiku-4-5-20251001", "judge_model": "claude-haiku-4-5-20251001", "api_version": "2023-06-01", "temperature": "0", "thinking": "not enabled", "max_tokens": {"ingest": 3200, "draft": 900, "check": 1400, "judge": 2000}, "repeats": 3, "automatic_retries": 0, "prompt_sha256": {"ingest": "ef586ca7dc992d0d46ea06065dad8ad06ce85b410bcb7445ba4a1a18a7d71f5e", "draft": "662ab3f185a398643305963b5e0738da9bbdcc785f87a7d1af806ae940360321", "check": "613fe680c54d32b96e41eeff5e9cd46ab7af4f0081bc648810f1da9a94743e96"}, "seed_sha256": "8878a5d2ce42709a1c975b123caa901caf3aa49352fc9188b8af8aab85b75603", "answer_sha256": "d6c493c227e982e1057aac67ae5eaade469548f1ae71438fd86aca42c38d751c", "judge_sha256": "6fcd95259c611320698c64e293e9b6dfe423f4b1f8860c894ebbfb95d1a90541"}`

Fixture windows and the state contract above do not validate the deployed DB or UI.
<!-- TEST_RESULTS_END -->
