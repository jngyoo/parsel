-- ============================================================================
-- Parsel RLS & Two-Window Verification Suite (`rls_test.sql`)
--
-- How to run:
--   1. Execute schema.sql -> seed_demo.sql -> rls.sql -> functions.sql -> import.sql
--   2. Paste this entire file into Supabase SQL Editor and click Run.
--   3. All 16 checks run under `SET LOCAL ROLE authenticated` or `anon` (real RLS active).
--      Any mismatch raises an immediate exception; on success, synthetic test
--      users are cleaned up and a 16-row PASS table is returned.
-- ============================================================================

CREATE TEMP TABLE IF NOT EXISTS _parsel_rls_test_results (
  test_no    int PRIMARY KEY,
  check_name text NOT NULL,
  expected   text NOT NULL,
  actual     text NOT NULL,
  result     text NOT NULL
);

TRUNCATE TABLE _parsel_rls_test_results;

DO $$
DECLARE
  -- Two synthetic test users (cleaned up at the end of this script)
  v_user1 uuid := '11111111-1111-4111-8111-111111111111';
  v_user2 uuid := '22222222-2222-4222-8222-222222222222';

  v_rachel_id        uuid;
  v_vp_id            uuid;
  v_user2_rachel_id  uuid;
  v_user1_fact_ids   uuid[];
  v_legal_fact_id    uuid;
  v_se_fact_id       uuid;

  v_cnt              int;
  v_has_discount     boolean;
  v_has_legal        boolean;
  v_keys             text[];
  v_se_status        text;
  v_legal_status     text;
  v_legal_comp       boolean;
  v_caught           boolean;
  v_err_msg          text;
  v_token            text;
  v_token2           text;
  v_import           jsonb;

  -- Accumulate pass rows so we only write to temp table after RESET ROLE
  v_results jsonb := '[]'::jsonb;
  v_row     jsonb;
BEGIN
  -- --------------------------------------------------------------------------
  -- Switch to `authenticated` role as User 1 (real RLS enforced)
  -- --------------------------------------------------------------------------
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claim.sub', v_user1::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_user1, 'role', 'authenticated')::text, true);

  -- ==========================================================================
  -- #1: 사용자 1이 seed_demo(true) 실행
  -- 기대값: 사실 11개
  -- ==========================================================================
  PERFORM public.seed_demo(true);

  SELECT count(*) INTO v_cnt FROM public.facts;
  IF v_cnt <> 11 THEN
    RAISE EXCEPTION '[Test 1 FAILED] Expected 11 facts after seed_demo(true), got %', v_cnt;
  END IF;

  SELECT id INTO v_rachel_id FROM public.people WHERE person_key = 'rachel';
  SELECT id INTO v_vp_id     FROM public.people WHERE person_key = 'vp';
  SELECT array_agg(id) INTO v_user1_fact_ids FROM public.facts;
  SELECT id INTO v_legal_fact_id FROM public.facts WHERE fact_key = 'legal_hold_license_dispute';
  SELECT id INTO v_se_fact_id    FROM public.facts WHERE fact_key = 'dedicated_se_support_option';

  v_results := v_results || jsonb_build_object(
    'test_no', 1, 'check_name', 'User 1 seed_demo(true)',
    'expected', '11 facts', 'actual', v_cnt || ' facts', 'result', 'PASS'
  );

  -- ==========================================================================
  -- #2: cleared_facts_for(rachel)
  -- 기대값: 6개, discount_ceiling 없음, superseded original_go_live_jan_15 없음
  -- ==========================================================================
  SELECT count(*), COALESCE(bool_or(fact_key IN ('discount_ceiling', 'original_go_live_jan_15')), false)
    INTO v_cnt, v_has_discount
    FROM public.cleared_facts_for(v_rachel_id);

  IF v_cnt <> 6 OR v_has_discount THEN
    RAISE EXCEPTION '[Test 2 FAILED] Expected 6 facts without discount_ceiling/original_go_live_jan_15, got count=%, has_excluded=%', v_cnt, v_has_discount;
  END IF;

  v_results := v_results || jsonb_build_object(
    'test_no', 2, 'check_name', 'cleared_facts_for(rachel)',
    'expected', '6 facts, no discount_ceiling, no superseded Jan 15',
    'actual', v_cnt || ' facts, has_excluded=' || v_has_discount, 'result', 'PASS'
  );

  -- ==========================================================================
  -- #3: cleared_facts_for(vp)
  -- 기대값: 9개, discount_ceiling 있음, legal_hold_license_dispute·superseded Jan 15 없음
  -- ==========================================================================
  SELECT count(*),
         COALESCE(bool_or(fact_key = 'discount_ceiling'), false),
         COALESCE(bool_or(fact_key IN ('legal_hold_license_dispute', 'original_go_live_jan_15')), false)
    INTO v_cnt, v_has_discount, v_has_legal
    FROM public.cleared_facts_for(v_vp_id);

  IF v_cnt <> 9 OR NOT v_has_discount OR v_has_legal THEN
    RAISE EXCEPTION '[Test 3 FAILED] Expected 9 facts (discount=true, legal/jan15=false), got count=%, discount=%, legal/jan15=%', v_cnt, v_has_discount, v_has_legal;
  END IF;

  v_results := v_results || jsonb_build_object(
    'test_no', 3, 'check_name', 'cleared_facts_for(vp)',
    'expected', '9 facts, discount=true, legal=false, jan15=false',
    'actual', v_cnt || ' facts, discount=' || v_has_discount || ', legal=' || v_has_legal, 'result', 'PASS'
  );

  -- ==========================================================================
  -- #4: restricted_facts_for(rachel)
  -- 기대값: 4개 (discount_ceiling, q4_quota_gap, legal_hold_license_dispute, dedicated_se_support_option은 unset)
  -- ==========================================================================
  SELECT count(*), array_agg(fact_key ORDER BY fact_key)
    INTO v_cnt, v_keys
    FROM public.restricted_facts_for(v_rachel_id);

  SELECT status INTO v_se_status
    FROM public.restricted_facts_for(v_rachel_id)
   WHERE fact_key = 'dedicated_se_support_option';

  IF v_cnt <> 4
     OR v_keys <> ARRAY['dedicated_se_support_option', 'discount_ceiling', 'legal_hold_license_dispute', 'q4_quota_gap']
     OR v_se_status <> 'unset'
  THEN
    RAISE EXCEPTION '[Test 4 FAILED] Expected 4 restricted/unset facts with dedicated_se=unset, got count=%, keys=%, se_status=%', v_cnt, v_keys, v_se_status;
  END IF;

  v_results := v_results || jsonb_build_object(
    'test_no', 4, 'check_name', 'restricted_facts_for(rachel)',
    'expected', '4 facts (dedicated_se_support_option=unset)',
    'actual', v_cnt || ' facts (dedicated_se=' || v_se_status || ')', 'result', 'PASS'
  );

  -- ==========================================================================
  -- #5: restricted_facts_for(vp)
  -- 기대값: 1개 (legal_hold_license_dispute)
  -- ==========================================================================
  SELECT count(*), array_agg(fact_key), max(status), bool_and(company_restriction)
    INTO v_cnt, v_keys, v_legal_status, v_legal_comp
    FROM public.restricted_facts_for(v_vp_id);

  IF v_cnt <> 1 OR v_keys <> ARRAY['legal_hold_license_dispute'] OR v_legal_status <> 'restricted' OR NOT v_legal_comp THEN
    RAISE EXCEPTION '[Test 5 FAILED] Expected 1 company-restricted fact (legal_hold_license_dispute), got count=%, keys=%, status=%, company=%', v_cnt, v_keys, v_legal_status, v_legal_comp;
  END IF;

  v_results := v_results || jsonb_build_object(
    'test_no', 5, 'check_name', 'restricted_facts_for(vp)',
    'expected', '1 fact (legal_hold_license_dispute)',
    'actual', v_cnt || ' fact (' || v_keys[1] || ')', 'result', 'PASS'
  );

  -- ==========================================================================
  -- #6: 함수 호출이 끝난 뒤 같은 세션에서 select count(*) from facts
  -- 기대값: 11개 (수신자 설정이 새어 나오지 않음)
  -- ==========================================================================
  PERFORM * FROM public.cleared_facts_for(v_rachel_id);
  SELECT count(*) INTO v_cnt FROM public.facts;

  IF v_cnt <> 11 OR NULLIF(current_setting('app.recipient', true), '') IS NOT NULL THEN
    RAISE EXCEPTION '[Test 6 FAILED] Expected 11 facts and empty app.recipient after cleared_facts_for(), got count=%, guc=%',
      v_cnt, current_setting('app.recipient', true);
  END IF;

  v_results := v_results || jsonb_build_object(
    'test_no', 6, 'check_name', 'Post-RPC select count(*) from facts (same session)',
    'expected', '11 facts (no app.recipient leak)',
    'actual', v_cnt || ' facts (app.recipient cleared)', 'result', 'PASS'
  );

  -- ==========================================================================
  -- #7: app.recipient를 설정한 상태에서 select * from meetings
  -- 기대값: 0행
  -- ==========================================================================
  PERFORM set_config('app.recipient', v_rachel_id::text, true);
  SELECT count(*) INTO v_cnt FROM public.meetings;
  PERFORM set_config('app.recipient', '', true);

  IF v_cnt <> 0 THEN
    RAISE EXCEPTION '[Test 7 FAILED] Expected 0 meetings when app.recipient is set, got %', v_cnt;
  END IF;

  v_results := v_results || jsonb_build_object(
    'test_no', 7, 'check_name', 'select * from meetings with app.recipient set',
    'expected', '0 rows', 'actual', v_cnt || ' rows', 'result', 'PASS'
  );

  -- ==========================================================================
  -- #8: 사용자 2의 people ID로 cleared_facts_for 호출
  -- 기대값: 예외
  -- ==========================================================================
  -- Seed User 2 to obtain a real User 2 person ID
  PERFORM set_config('request.jwt.claim.sub', v_user2::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_user2, 'role', 'authenticated')::text, true);
  PERFORM public.seed_demo(true);
  SELECT id INTO v_user2_rachel_id FROM public.people WHERE person_key = 'rachel';

  -- Switch back to User 1 and attempt to query using User 2's recipient ID
  PERFORM set_config('request.jwt.claim.sub', v_user1::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_user1, 'role', 'authenticated')::text, true);

  v_caught := false;
  v_err_msg := '';
  BEGIN
    PERFORM * FROM public.cleared_facts_for(v_user2_rachel_id);
  EXCEPTION
    WHEN OTHERS THEN
      v_caught := true;
      v_err_msg := SQLERRM;
  END;

  IF NOT v_caught THEN
    RAISE EXCEPTION '[Test 8 FAILED] Expected exception when calling cleared_facts_for() with User 2 person ID';
  END IF;

  v_results := v_results || jsonb_build_object(
    'test_no', 8, 'check_name', 'cleared_facts_for(user2_person_id) as User 1',
    'expected', 'Exception raised', 'actual', 'Exception: ' || v_err_msg, 'result', 'PASS'
  );

  -- ==========================================================================
  -- #9: 사용자 2가 사용자 1의 facts 조회
  -- 기대값: 0행
  -- ==========================================================================
  PERFORM set_config('request.jwt.claim.sub', v_user2::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_user2, 'role', 'authenticated')::text, true);

  SELECT count(*) INTO v_cnt
    FROM public.facts
   WHERE id = ANY(v_user1_fact_ids);

  IF v_cnt <> 0 THEN
    RAISE EXCEPTION '[Test 9 FAILED] Expected User 2 to see 0 of User 1 facts, got %', v_cnt;
  END IF;

  v_results := v_results || jsonb_build_object(
    'test_no', 9, 'check_name', 'User 2 querying User 1 facts',
    'expected', '0 rows', 'actual', v_cnt || ' rows', 'result', 'PASS'
  );

  -- ==========================================================================
  -- #10: 회사 제한 행의 status를 cleared로 update
  -- 기대값: 예외
  -- ==========================================================================
  PERFORM set_config('request.jwt.claim.sub', v_user1::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_user1, 'role', 'authenticated')::text, true);

  v_caught := false;
  v_err_msg := '';
  BEGIN
    UPDATE public.fact_audience
       SET status = 'cleared'
     WHERE fact_id = v_legal_fact_id
       AND recipient_id = v_rachel_id;
  EXCEPTION
    WHEN OTHERS THEN
      v_caught := true;
      v_err_msg := SQLERRM;
  END;

  IF NOT v_caught THEN
    RAISE EXCEPTION '[Test 10 FAILED] Expected exception when updating company-restricted fact_audience row to cleared';
  END IF;

  v_results := v_results || jsonb_build_object(
    'test_no', 10, 'check_name', 'UPDATE company-restricted fact_audience to cleared',
    'expected', 'Exception raised', 'actual', 'Exception: ' || v_err_msg, 'result', 'PASS'
  );

  -- ==========================================================================
  -- #11: dedicated_se_support_option을 rachel에게 cleared로 update
  -- 기대값: 성공, 이후 cleared_facts_for(rachel) = 7개
  -- ==========================================================================
  UPDATE public.fact_audience
     SET status = 'cleared',
         decided_by = 'user_confirmed',
         updated_at = now()
   WHERE fact_id = v_se_fact_id
     AND recipient_id = v_rachel_id;

  SELECT count(*) INTO v_cnt FROM public.cleared_facts_for(v_rachel_id);
  IF v_cnt <> 7 THEN
    RAISE EXCEPTION '[Test 11 FAILED] Expected 7 cleared facts for Rachel after confirming dedicated_se_support_option, got %', v_cnt;
  END IF;

  v_results := v_results || jsonb_build_object(
    'test_no', 11, 'check_name', 'Confirm dedicated_se_support_option -> cleared for Rachel',
    'expected', 'Success, cleared_facts_for(rachel) = 7',
    'actual', 'Success, count = ' || v_cnt, 'result', 'PASS'
  );

  -- ==========================================================================
  -- #12: seed_demo() 재실행
  -- 기대값: 에러 없이 초기화 (Pre-Sync 6 facts; 연속 2회 실행 idempotency 포함)
  -- ==========================================================================
  PERFORM public.seed_demo();
  PERFORM public.seed_demo();

  SELECT count(*) INTO v_cnt FROM public.facts;
  IF v_cnt <> 6 THEN
    RAISE EXCEPTION '[Test 12 FAILED] Expected 6 pre-sync facts after re-running seed_demo(), got %', v_cnt;
  END IF;

  v_results := v_results || jsonb_build_object(
    'test_no', 12, 'check_name', 'Re-run seed_demo() twice (idempotent reset under RLS)',
    'expected', 'Clean reset without error (6 pre-sync facts)',
    'actual', 'Clean reset (' || v_cnt || ' facts)', 'result', 'PASS'
  );

  -- ==========================================================================
  -- #13-16: import keys and import_meeting (My workspace)
  -- ==========================================================================
  -- Both users already have a 'me' person from seed_demo.
  v_token := public.create_import_token();

  -- #13 A wrong key is rejected.
  v_caught := false;
  BEGIN
    PERFORM public.import_meeting('prsl_wrong', 'granola', 'ext-1', 'Kickoff', now(), ARRAY['Minho Seo'], 'hello');
  EXCEPTION WHEN invalid_authorization_specification THEN v_caught := true;
  END;
  IF NOT v_caught THEN RAISE EXCEPTION '[Test 13 FAILED] import_meeting accepted a wrong key'; END IF;
  v_results := v_results || jsonb_build_object(
    'test_no', 13, 'check_name', 'import_meeting with a wrong key',
    'expected', 'Exception (28000)', 'actual', 'Rejected', 'result', 'PASS');

  -- #14 As anon with the right key: imported once, then already_imported; attendees mapped by name.
  EXECUTE 'SET LOCAL ROLE anon';
  PERFORM set_config('request.jwt.claim.sub', '', true);
  PERFORM set_config('request.jwt.claims', json_build_object('role', 'anon')::text, true);
  v_import := public.import_meeting(v_token, 'granola', 'ext-1', 'Kickoff', now(), ARRAY['minho SEO', 'Alex Kim', 'Alex Kim'], 'hello');
  v_err_msg := public.import_meeting(v_token, 'granola', 'ext-1', 'Kickoff', now(), ARRAY['Alex Kim'], 'hello') ->> 'status';
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claim.sub', v_user1::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_user1, 'role', 'authenticated')::text, true);
  SELECT count(*) INTO v_cnt FROM public.meetings WHERE external_id = 'ext-1' AND sync_status = 'pending'
    AND attendee_ids = ARRAY[(SELECT id FROM public.people WHERE person_key = 'me'), (SELECT id FROM public.people WHERE name = 'Alex Kim' AND is_external)];
  IF v_import ->> 'status' <> 'imported' OR v_err_msg <> 'already_imported' OR v_cnt <> 1
     OR (SELECT count(*) FROM public.people WHERE name = 'Alex Kim') <> 1 THEN
    RAISE EXCEPTION '[Test 14 FAILED] first=%, second=%, matching meetings=%', v_import, v_err_msg, v_cnt;
  END IF;
  v_results := v_results || jsonb_build_object(
    'test_no', 14, 'check_name', 'import_meeting twice as anon',
    'expected', 'imported, then already_imported; 1 meeting; me matched, 1 new external person',
    'actual', (v_import ->> 'status') || ', ' || v_err_msg || '; ' || v_cnt || ' meeting', 'result', 'PASS');

  -- #15 User 2's key writes only into User 2's data, even when User 1 calls it with the same external_id.
  PERFORM set_config('request.jwt.claim.sub', v_user2::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_user2, 'role', 'authenticated')::text, true);
  v_token2 := public.create_import_token();
  PERFORM set_config('request.jwt.claim.sub', v_user1::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_user1, 'role', 'authenticated')::text, true);
  v_import := public.import_meeting(v_token2, 'granola', 'ext-1', 'Other kickoff', now(), ARRAY['Minho Seo'], 'hi');
  SELECT count(*) INTO v_cnt FROM public.meetings WHERE external_id = 'ext-1';
  IF v_import ->> 'status' <> 'imported' OR v_cnt <> 1
     OR (SELECT owner_id FROM public.meetings WHERE id = (v_import ->> 'meeting_id')::uuid) IS NOT NULL THEN
    RAISE EXCEPTION '[Test 15 FAILED] import=%, user1 ext-1 meetings=%', v_import, v_cnt;
  END IF;
  v_results := v_results || jsonb_build_object(
    'test_no', 15, 'check_name', 'User 1 imports with User 2''s key',
    'expected', 'Meeting owned by User 2, invisible to User 1', 'actual', (v_import ->> 'status') || '; User 1 sees ' || v_cnt || ' ext-1 meeting', 'result', 'PASS');

  -- #16 import_tokens rows are readable only by their owner; anon cannot read the table.
  SELECT count(*) INTO v_cnt FROM public.import_tokens;
  v_caught := false;
  EXECUTE 'SET LOCAL ROLE anon';
  BEGIN
    PERFORM 1 FROM public.import_tokens;
  EXCEPTION WHEN insufficient_privilege THEN v_caught := true;
  END;
  EXECUTE 'SET LOCAL ROLE authenticated';
  IF v_cnt <> 1 OR (SELECT owner_id FROM public.import_tokens) <> v_user1 OR NOT v_caught THEN
    RAISE EXCEPTION '[Test 16 FAILED] user1 sees % token rows, anon denied=%', v_cnt, v_caught;
  END IF;
  v_results := v_results || jsonb_build_object(
    'test_no', 16, 'check_name', 'Read import_tokens across owners',
    'expected', 'User 1 sees only own row; anon denied', 'actual', v_cnt || ' row; anon denied', 'result', 'PASS');

  -- --------------------------------------------------------------------------
  -- Reset role back to SQL Editor user, clean up synthetic test users, log PASS table
  -- --------------------------------------------------------------------------
  EXECUTE 'RESET ROLE';

  DELETE FROM public.draft_logs    WHERE owner_id IN (v_user1, v_user2);
  DELETE FROM public.fact_audience WHERE owner_id IN (v_user1, v_user2);
  DELETE FROM public.facts         WHERE owner_id IN (v_user1, v_user2);
  DELETE FROM public.meetings      WHERE owner_id IN (v_user1, v_user2);
  DELETE FROM public.people        WHERE owner_id IN (v_user1, v_user2);
  DELETE FROM public.import_tokens WHERE owner_id IN (v_user1, v_user2);

  FOR v_row IN SELECT * FROM jsonb_array_elements(v_results)
  LOOP
    INSERT INTO _parsel_rls_test_results (test_no, check_name, expected, actual, result)
    VALUES (
      (v_row ->> 'test_no')::int,
      v_row ->> 'check_name',
      v_row ->> 'expected',
      v_row ->> 'actual',
      v_row ->> 'result'
    );
  END LOOP;
END;
$$;

SELECT test_no, check_name, expected, actual, result
  FROM _parsel_rls_test_results
 ORDER BY test_no;
