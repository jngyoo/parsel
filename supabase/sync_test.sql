-- ============================================================================
-- Parsel supersession & Sync persistence suite (`sync_test.sql`)
--
-- How to run: after schema.sql -> seed_demo.sql -> rls.sql -> functions.sql -> import.sql,
-- run this file in the Supabase SQL Editor (or psql as a superuser).
-- Checks run as `authenticated` with real RLS. apply_sync receives a hand-built
-- extraction, so these checks are deterministic and do not call the model.
-- Any mismatch raises; synthetic users are cleaned up; a PASS table is returned.
-- ============================================================================

CREATE TEMP TABLE IF NOT EXISTS _parsel_sync_test_results (
  test_no int PRIMARY KEY, check_name text NOT NULL, expected text NOT NULL, actual text NOT NULL, result text NOT NULL
);
TRUNCATE TABLE _parsel_sync_test_results;

DO $$
DECLARE
  v_user1 uuid := '33333333-3333-4333-8333-333333333333';
  v_user2 uuid := '44444444-4444-4444-8444-444444444444';
  v_rachel uuid; v_vp uuid; v_m10 uuid; v_user2_m10 uuid;
  v_jan15 uuid; v_jan22 uuid; v_discount uuid; v_legal uuid; v_se uuid;
  v_keys text[]; v_status text; v_by text; v_sugg text; v_cnt int; v_ids_before uuid[]; v_ids_after uuid[];
  v_extract jsonb; v_res jsonb; v_sha text; v_new_discount uuid; v_err text;
  v_results jsonb := '[]'::jsonb; v_row jsonb; v_new_id_untimed uuid;
  v_ma uuid; v_mb uuid; v_mz uuid; v_ta text; v_tb text; v_tz text;
  v_march3 uuid; v_march7 uuid; v_march10 uuid; v_budget uuid; v_hold uuid; v_mb_extract jsonb; v_my uuid;
  v_cp uuid; v_cm uuid; v_k1 uuid; v_k2 uuid; v_f1 uuid; v_f2 uuid; v_g1 uuid; v_g2 uuid; v_conf text; v_m1 uuid; v_m2 uuid; v_m3 uuid; v_t1 uuid; v_t2 uuid; v_t3 uuid; v_sx uuid; v_sa uuid; v_sc uuid; v_cap_x uuid; v_cap_a uuid; v_cap_c uuid; v_raised boolean := false; v_a uuid; v_a2 uuid; v_x uuid; v_tcm text := '[00:00:10] Alex: Budget is 12K.';
BEGIN
  EXECUTE 'SET LOCAL ROLE authenticated';
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_user2, 'role', 'authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub', v_user2::text, true);
  PERFORM public.seed_demo(true);
  SELECT id INTO v_user2_m10 FROM public.meetings WHERE meeting_key = 'meeting_2026_12_10_internal';

  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_user1, 'role', 'authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub', v_user1::text, true);
  PERFORM public.seed_demo(true);
  SELECT id INTO v_rachel FROM public.people WHERE person_key = 'rachel';
  SELECT id INTO v_vp FROM public.people WHERE person_key = 'vp';
  SELECT id INTO v_m10 FROM public.meetings WHERE meeting_key = 'meeting_2026_12_10_internal';
  SELECT id INTO v_jan15 FROM public.facts WHERE fact_key = 'original_go_live_jan_15';
  SELECT id INTO v_jan22 FROM public.facts WHERE fact_key = 'schedule_slip_one_week';
  SELECT id INTO v_discount FROM public.facts WHERE fact_key = 'discount_ceiling';
  SELECT id INTO v_legal FROM public.facts WHERE fact_key = 'legal_hold_license_dispute';
  SELECT id INTO v_se FROM public.facts WHERE fact_key = 'dedicated_se_support_option';

  -- #1 Replacement unset: neither date is drafted; the replacement is flagged for approval.
  UPDATE public.fact_audience SET status = 'unset', decided_by = 'ai_suggested' WHERE fact_id = v_jan22 AND recipient_id = v_rachel;
  SELECT array_agg(fact_key ORDER BY fact_key) INTO v_keys FROM public.cleared_facts_for(v_rachel)
   WHERE fact_key IN ('original_go_live_jan_15', 'schedule_slip_one_week');
  SELECT status INTO v_status FROM public.restricted_facts_for(v_rachel) WHERE id = v_jan22;
  IF v_keys IS NOT NULL OR v_status IS DISTINCT FROM 'unset' THEN
    RAISE EXCEPTION '[Test 1 FAILED] drafted=%, jan22 guard status=%', v_keys, v_status;
  END IF;
  v_results := v_results || jsonb_build_object('test_no', 1, 'check_name', 'Jan 22 supersedes Jan 15, Jan 22 unset for Rachel',
    'expected', 'no date drafted; Jan 22 guarded as unset', 'actual', 'drafted=' || COALESCE(v_keys::text, '{}') || ', guard=' || v_status);

  -- #2 Replacement cleared: Jan 22 drafted (Rachel never heard it), Jan 15 still excluded.
  UPDATE public.fact_audience SET status = 'cleared', decided_by = 'user_confirmed' WHERE fact_id = v_jan22 AND recipient_id = v_rachel;
  SELECT array_agg(fact_key ORDER BY fact_key) INTO v_keys FROM public.cleared_facts_for(v_rachel)
   WHERE fact_key IN ('original_go_live_jan_15', 'schedule_slip_one_week');
  IF v_keys IS DISTINCT FROM ARRAY['schedule_slip_one_week'] OR (SELECT v_rachel = ANY (heard_by) FROM public.facts WHERE id = v_jan22) THEN
    RAISE EXCEPTION '[Test 2 FAILED] drafted=%', v_keys;
  END IF;
  v_results := v_results || jsonb_build_object('test_no', 2, 'check_name', 'Jan 22 cleared for Rachel (not in heard_by)',
    'expected', '{schedule_slip_one_week}', 'actual', v_keys::text);

  -- #3 Replacement restricted: neither date drafted.
  UPDATE public.fact_audience SET status = 'restricted', decided_by = 'user_confirmed' WHERE fact_id = v_jan22 AND recipient_id = v_rachel;
  SELECT array_agg(fact_key) INTO v_keys FROM public.cleared_facts_for(v_rachel)
   WHERE fact_key IN ('original_go_live_jan_15', 'schedule_slip_one_week');
  IF v_keys IS NOT NULL THEN RAISE EXCEPTION '[Test 3 FAILED] drafted=%', v_keys; END IF;
  v_results := v_results || jsonb_build_object('test_no', 3, 'check_name', 'Jan 22 restricted for Rachel',
    'expected', 'no date drafted', 'actual', 'drafted={}');
  UPDATE public.fact_audience SET status = 'cleared', decided_by = 'user_confirmed' WHERE fact_id = v_jan22 AND recipient_id = v_rachel;

  -- #4 Invalid supersession links are rejected.
  v_cnt := 0;
  BEGIN UPDATE public.facts SET supersedes_fact_id = id WHERE id = v_jan15;
  EXCEPTION WHEN check_violation THEN v_cnt := v_cnt + 1; END;
  BEGIN UPDATE public.facts SET supersedes_fact_id = v_jan22 WHERE id = v_jan15;  -- later target / cycle
  EXCEPTION WHEN check_violation THEN v_cnt := v_cnt + 1; END;
  BEGIN
    UPDATE public.facts SET spoken_at = (SELECT spoken_at FROM public.facts WHERE id = v_discount) WHERE id = v_se;
    UPDATE public.facts SET supersedes_fact_id = v_discount WHERE id = v_se;   -- same time: valid
    UPDATE public.facts SET supersedes_fact_id = v_se WHERE id = v_discount;   -- closes a cycle
  EXCEPTION WHEN check_violation THEN
    IF SQLERRM LIKE '%cycle%' THEN v_cnt := v_cnt + 1; END IF;
  END;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_user2, 'role', 'authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub', v_user2::text, true);
  BEGIN UPDATE public.facts SET supersedes_fact_id = v_jan15 WHERE fact_key = 'schedule_slip_one_week';  -- other owner's fact
  EXCEPTION WHEN check_violation THEN v_cnt := v_cnt + 1; END;
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_user1, 'role', 'authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub', v_user1::text, true);
  IF v_cnt <> 4 OR (SELECT supersedes_fact_id FROM public.facts WHERE id = v_discount) IS NOT NULL THEN
    RAISE EXCEPTION '[Test 4 FAILED] rejected % of 4 invalid links', v_cnt;
  END IF;
  v_results := v_results || jsonb_build_object('test_no', 4, 'check_name', 'Self, later-target, cyclic and cross-owner links',
    'expected', '4 of 4 rejected', 'actual', v_cnt || ' of 4 rejected');

  -- Build an extraction of today's meeting with new wording/keys but the same source quotes.
  UPDATE public.fact_audience SET status = 'cleared', decided_by = 'user_confirmed' WHERE fact_id = v_se AND recipient_id = v_rachel;
  SELECT array_agg(id ORDER BY id) INTO v_ids_before FROM public.facts;
  SELECT jsonb_agg(jsonb_build_object(
      'fact_key', f.fact_key || '_reworded', 'label', f.label, 'text', 'Reworded: ' || f.text, 'speaker', f.speaker,
      'spoken_at', f.spoken_at, 'quote', '  ' || upper(f.quote) || ' ', 'company_restriction', false, 'supersedes_fact_id', NULL,
      'suggestions', jsonb_build_array(
        jsonb_build_object('recipient_id', v_rachel, 'status', 'cleared', 'reason', 'AI thinks so'),
        jsonb_build_object('recipient_id', v_vp, 'status', 'cleared', 'reason', 'AI thinks so'))))
    INTO v_extract
  FROM public.facts f WHERE f.source_meeting_id = v_m10;
  SELECT encode(sha256(convert_to(raw_transcript, 'UTF8')), 'hex') INTO v_sha FROM public.meetings WHERE id = v_m10;

  -- #5 Unchanged meeting synced again: same rows, decisions kept, AI proposals stored separately.
  v_res := public.apply_sync(v_m10, v_sha, v_extract);
  SELECT array_agg(id ORDER BY id) INTO v_ids_after FROM public.facts;
  SELECT status || '/' || decided_by || '/' || suggested_status INTO v_sugg FROM public.fact_audience WHERE fact_id = v_discount AND recipient_id = v_rachel;
  SELECT status || '/' || decided_by INTO v_status FROM public.fact_audience WHERE fact_id = v_legal AND recipient_id = v_rachel;
  SELECT status || '/' || decided_by INTO v_by FROM public.fact_audience WHERE fact_id = v_se AND recipient_id = v_rachel;
  IF v_res->>'status' <> 'synced' OR (v_res->>'kept')::int <> 5 OR (v_res->>'added')::int + (v_res->>'versioned')::int + (v_res->>'removed')::int <> 0
     OR v_ids_after IS DISTINCT FROM v_ids_before
     OR v_sugg <> 'restricted/user_confirmed/cleared' OR v_status <> 'restricted/company' OR v_by <> 'cleared/user_confirmed' THEN
    RAISE EXCEPTION '[Test 5 FAILED] res=% discount=% legal=% se=%', v_res, v_sugg, v_status, v_by;
  END IF;
  v_results := v_results || jsonb_build_object('test_no', 5, 'check_name', 'Re-sync unchanged transcript (reworded extraction)',
    'expected', 'same 11 ids; discount restricted/user_confirmed; legal restricted/company; SE cleared/user_confirmed',
    'actual', v_res::text || '; discount=' || v_sugg || '; legal=' || v_status || '; se=' || v_by);

  -- #6 Repeat for the same transcript is a no-op.
  v_res := public.apply_sync(v_m10, v_sha, v_extract);
  SELECT count(*) INTO v_cnt FROM public.facts;
  IF v_res->>'status' <> 'already_synced' OR v_cnt <> 11 THEN RAISE EXCEPTION '[Test 6 FAILED] res=% facts=%', v_res, v_cnt; END IF;
  v_results := v_results || jsonb_build_object('test_no', 6, 'check_name', 'Repeat apply_sync, same transcript',
    'expected', 'already_synced, 11 facts', 'actual', (v_res->>'status') || ', ' || v_cnt || ' facts');

  -- #7 Customer -> VP -> customer guard windows for the discount fact.
  SELECT string_agg(COALESCE((SELECT status FROM public.restricted_facts_for(r) WHERE id = v_discount), 'not guarded'), ' -> ' ORDER BY o)
    INTO v_err
  FROM unnest(ARRAY[v_rachel, v_vp, v_rachel]) WITH ORDINALITY AS t(r, o);
  IF v_err <> 'restricted -> not guarded -> restricted' THEN RAISE EXCEPTION '[Test 7 FAILED] %', v_err; END IF;
  v_results := v_results || jsonb_build_object('test_no', 7, 'check_name', 'Discount guard: Rachel -> VP -> Rachel',
    'expected', 'restricted -> not guarded -> restricted', 'actual', v_err);

  -- #8 Discount 20% -> 25%: new version needs fresh review; old one kept but never drafted.
  UPDATE public.meetings
  SET raw_transcript = replace(raw_transcript, 'twenty percent off list to close this in Q4, which gets us down to one forty-four K',
                                               'twenty-five percent off list to close this in Q4, which gets us down to one thirty-five K')
  WHERE id = v_m10;
  BEGIN
    PERFORM public.apply_sync(v_m10, v_sha, v_extract);
    v_err := 'no error';
  EXCEPTION WHEN serialization_failure THEN v_err := 'stale transcript rejected';
  END;
  SELECT encode(sha256(convert_to(raw_transcript, 'UTF8')), 'hex') INTO v_sha FROM public.meetings WHERE id = v_m10;
  SELECT jsonb_agg(CASE WHEN e->>'fact_key' = 'discount_ceiling_reworded'
           THEN e || jsonb_build_object('fact_key', 'discount_ceiling', 'text', 'Finance approved up to 25% off list ($135K).',
                    'quote', 'If procurement pushes back tomorrow, finance signed off on going up to twenty-five percent off list to close this in Q4, which gets us down to one thirty-five K, though I''d open closer to ten percent.')
           ELSE e END)
    INTO v_extract FROM jsonb_array_elements(v_extract) e;
  v_res := public.apply_sync(v_m10, v_sha, v_extract);
  SELECT id INTO v_new_discount FROM public.facts WHERE supersedes_fact_id = v_discount;
  SELECT string_agg(status || '/' || decided_by, ',' ORDER BY recipient_id = v_rachel) INTO v_status FROM public.fact_audience WHERE fact_id = v_new_discount;
  SELECT count(*) INTO v_cnt FROM public.cleared_facts_for(v_vp) WHERE id IN (v_discount, v_new_discount);
  IF v_err <> 'stale transcript rejected' OR (v_res->>'versioned')::int <> 1 OR (v_res->>'kept')::int <> 4 OR v_new_discount IS NULL
     OR v_status <> 'unset/ai_suggested,unset/ai_suggested' OR v_cnt <> 0
     OR NOT EXISTS (SELECT 1 FROM public.facts WHERE id = v_discount)
     OR (SELECT status FROM public.restricted_facts_for(v_rachel) WHERE id = v_new_discount) IS DISTINCT FROM 'unset' THEN
    RAISE EXCEPTION '[Test 8 FAILED] err=% res=% new audience=% vp drafted=%', v_err, v_res, v_status, v_cnt;
  END IF;
  v_results := v_results || jsonb_build_object('test_no', 8, 'check_name', 'Discount 20% -> 25% re-sync',
    'expected', 'stale sha rejected; versioned=1; new fact unset/ai_suggested for VP and Rachel; neither version drafted for VP; 20% row kept',
    'actual', v_err || '; ' || v_res::text || '; new=' || v_status || '; vp drafted=' || v_cnt);

  -- #11 The 25% utterance is deleted from the transcript: both versions go; the hidden 20% row is not revived.
  UPDATE public.meetings
  SET raw_transcript = replace(raw_transcript,
        'finance signed off on going up to twenty-five percent off list to close this in Q4, which gets us down to one thirty-five K, though I''d open closer to ten percent.',
        'we will talk pricing tomorrow.')
  WHERE id = v_m10;
  SELECT encode(sha256(convert_to(raw_transcript, 'UTF8')), 'hex') INTO v_sha FROM public.meetings WHERE id = v_m10;
  SELECT jsonb_agg(e) INTO v_extract FROM jsonb_array_elements(v_extract) e WHERE e->>'fact_key' <> 'discount_ceiling';
  v_res := public.apply_sync(v_m10, v_sha, v_extract);
  SELECT count(*) INTO v_cnt FROM public.facts WHERE id IN (v_discount, v_new_discount);
  SELECT count(*) + v_cnt INTO v_cnt FROM public.cleared_facts_for(v_vp) WHERE fact_key LIKE 'discount_ceiling%';
  IF (v_res->>'removed')::int <> 2 OR v_cnt <> 0 THEN
    RAISE EXCEPTION '[Test 11 FAILED] res=% remaining+drafted=%', v_res, v_cnt;
  END IF;
  v_results := v_results || jsonb_build_object('test_no', 11, 'check_name', 'Discount utterance removed after 20% -> 25%',
    'expected', 'removed=2; no discount version left or drafted for VP', 'actual', v_res::text || '; remaining+drafted=' || v_cnt);

  -- #12 A new utterance takes the SE fact's old timestamp and is processed first: SE keeps its row and approval.
  UPDATE public.meetings SET raw_transcript = raw_transcript || E'\n[00:09:00] Speaker 2: A brand new remark.' WHERE id = v_m10;
  SELECT encode(sha256(convert_to(raw_transcript, 'UTF8')), 'hex') INTO v_sha FROM public.meetings WHERE id = v_m10;
  SELECT jsonb_build_array(jsonb_build_object(
      'fact_key', 'brand_new_remark', 'label', 'New remark', 'text', 'A brand new remark.', 'speaker', 'Speaker 2',
      'spoken_at', f.spoken_at, 'quote', 'A brand new remark.', 'company_restriction', false, 'supersedes_fact_id', NULL,
      'suggestions', '[]'::jsonb))
    || (SELECT jsonb_agg(CASE WHEN normalize_quote(e->>'quote') = normalize_quote(f.quote)
                              THEN e || jsonb_build_object('spoken_at', f.spoken_at + interval '1 minute') ELSE e END)
        FROM jsonb_array_elements(v_extract) e)
    INTO v_extract FROM public.facts f WHERE f.id = v_se;
  v_res := public.apply_sync(v_m10, v_sha, v_extract);
  SELECT status || '/' || decided_by INTO v_by FROM public.fact_audience WHERE fact_id = v_se AND recipient_id = v_rachel;
  IF (v_res->>'added')::int <> 1 OR (v_res->>'versioned')::int <> 0 OR public.fact_is_superseded(v_se)
     OR v_by IS DISTINCT FROM 'cleared/user_confirmed' THEN
    RAISE EXCEPTION '[Test 12 FAILED] res=% se=%', v_res, v_by;
  END IF;
  v_results := v_results || jsonb_build_object('test_no', 12, 'check_name', 'Retimed transcript: new utterance at SE fact''s old time',
    'expected', 'added=1, versioned=0; SE row kept, cleared/user_confirmed', 'actual', v_res::text || '; se=' || v_by);

  -- #13 The retimed SE utterance is then edited at its new time: versioned against the SE fact, not added unlinked.
  UPDATE public.meetings SET raw_transcript = replace(raw_transcript, 'engineer for the first thirty days', 'engineer for the first sixty days')
  WHERE id = v_m10;
  SELECT encode(sha256(convert_to(raw_transcript, 'UTF8')), 'hex') INTO v_sha FROM public.meetings WHERE id = v_m10;
  SELECT jsonb_agg(CASE WHEN normalize_quote(e->>'quote') = normalize_quote(f.quote)
                        THEN e || jsonb_build_object('quote', replace(f.quote, 'thirty days', 'sixty days')) ELSE e END)
    INTO v_extract FROM jsonb_array_elements(v_extract) e, public.facts f WHERE f.id = v_se;
  v_res := public.apply_sync(v_m10, v_sha, v_extract);
  SELECT id INTO v_new_discount FROM public.facts WHERE supersedes_fact_id = v_se;
  SELECT string_agg(status || '/' || decided_by, ',') INTO v_status FROM public.fact_audience WHERE fact_id = v_new_discount;
  IF (v_res->>'versioned')::int <> 1 OR (v_res->>'added')::int <> 0 OR v_new_discount IS NULL
     OR NOT EXISTS (SELECT 1 FROM public.facts WHERE id = v_se)
     OR v_status <> 'unset/ai_suggested,unset/ai_suggested' THEN
    RAISE EXCEPTION '[Test 13 FAILED] res=% new=%', v_res, v_status;
  END IF;
  v_results := v_results || jsonb_build_object('test_no', 13, 'check_name', 'Retimed SE utterance edited at its new time',
    'expected', 'versioned=1, added=0; new fact supersedes SE, unset/ai_suggested; SE row kept',
    'actual', v_res::text || '; new=' || v_status);

  -- #14 The model omits the timestamp of a kept fact: its known source time is not overwritten.
  SELECT spoken_at::text INTO v_err FROM public.facts WHERE id = v_jan22;
  UPDATE public.meetings SET raw_transcript = raw_transcript || E'\n[00:09:30] Speaker 1: Thanks all.' WHERE id = v_m10;
  SELECT encode(sha256(convert_to(raw_transcript, 'UTF8')), 'hex') INTO v_sha FROM public.meetings WHERE id = v_m10;
  SELECT jsonb_agg(CASE WHEN normalize_quote(e->>'quote') = normalize_quote(f.quote)
                        THEN e || jsonb_build_object('spoken_at', NULL) ELSE e END)
    INTO v_extract FROM jsonb_array_elements(v_extract) e, public.facts f WHERE f.id = v_jan22;
  v_res := public.apply_sync(v_m10, v_sha, v_extract);
  IF (v_res->>'added')::int + (v_res->>'versioned')::int <> 0 OR public.fact_is_superseded(v_jan22)
     OR (SELECT spoken_at::text FROM public.facts WHERE id = v_jan22) IS DISTINCT FROM v_err THEN
    RAISE EXCEPTION '[Test 14 FAILED] res=% before=% after=%', v_res, v_err, (SELECT spoken_at FROM public.facts WHERE id = v_jan22);
  END IF;
  v_results := v_results || jsonb_build_object('test_no', 14, 'check_name', 'Kept fact extracted without a timestamp',
    'expected', 'kept; spoken_at unchanged', 'actual', v_res::text || '; spoken_at=' || v_err);

  -- #15 An untimed utterance is added, then edited, both times without a timestamp: the edit is versioned, not unlinked.
  UPDATE public.meetings SET raw_transcript = raw_transcript || E'\nSpeaker 2: Untimed remark one.' WHERE id = v_m10;
  SELECT encode(sha256(convert_to(raw_transcript, 'UTF8')), 'hex') INTO v_sha FROM public.meetings WHERE id = v_m10;
  v_extract := v_extract || jsonb_build_array(jsonb_build_object(
    'fact_key', 'untimed_remark', 'label', 'Untimed', 'text', 'Untimed remark.', 'speaker', 'Speaker 2', 'spoken_at', NULL,
    'quote', 'Untimed remark one.', 'company_restriction', false, 'supersedes_fact_id', NULL, 'suggestions', '[]'::jsonb));
  v_res := public.apply_sync(v_m10, v_sha, v_extract);
  SELECT id INTO v_new_id_untimed FROM public.facts WHERE fact_key = 'untimed_remark';
  UPDATE public.meetings SET raw_transcript = replace(raw_transcript, 'Untimed remark one.', 'Untimed remark two.') WHERE id = v_m10;
  SELECT encode(sha256(convert_to(raw_transcript, 'UTF8')), 'hex') INTO v_sha FROM public.meetings WHERE id = v_m10;
  SELECT jsonb_agg(CASE WHEN e->>'fact_key' = 'untimed_remark' THEN e || jsonb_build_object('quote', 'Untimed remark two.') ELSE e END)
    INTO v_extract FROM jsonb_array_elements(v_extract) e;
  v_res := public.apply_sync(v_m10, v_sha, v_extract);
  IF v_new_id_untimed IS NULL OR (v_res->>'versioned')::int <> 1 OR (v_res->>'added')::int <> 0
     OR NOT EXISTS (SELECT 1 FROM public.facts WHERE supersedes_fact_id = v_new_id_untimed) THEN
    RAISE EXCEPTION '[Test 15 FAILED] res=%', v_res;
  END IF;
  v_results := v_results || jsonb_build_object('test_no', 15, 'check_name', 'Untimed utterance edited without a timestamp',
    'expected', 'versioned=1, added=0; new fact supersedes the untimed one', 'actual', v_res::text);

  -- #9 Company restriction survives Sync and cannot be cleared by the user.
  BEGIN
    UPDATE public.fact_audience SET status = 'cleared', decided_by = 'user_confirmed' WHERE fact_id = v_legal AND recipient_id = v_vp;
    v_err := 'cleared';
  EXCEPTION WHEN insufficient_privilege THEN v_err := 'rejected';
  END;
  IF v_err <> 'rejected' OR NOT (SELECT company_restriction FROM public.facts WHERE id = v_legal) THEN
    RAISE EXCEPTION '[Test 9 FAILED] %', v_err;
  END IF;
  v_results := v_results || jsonb_build_object('test_no', 9, 'check_name', 'Clear legal hold after Sync',
    'expected', 'rejected', 'actual', v_err);

  -- #16 Older meeting imported after a later one was synced: chronology, not import order.
  v_tb := E'[00:00:10] Alex: Launch moves to March 10.\n[00:00:20] Alex: Budget is 50K.\n[00:00:30] Legal: Legal hold on pricing.';
  INSERT INTO public.meetings (title, held_at, source, external_id, raw_transcript)
  VALUES ('Follow-up', '2026-12-20T01:00:00Z', 'granola', 'bf-b', v_tb) RETURNING id INTO v_mb;
  v_mb_extract := jsonb_build_array(
    jsonb_build_object('fact_key', 'bf_launch', 'label', 'Launch March 10', 'text', 'Launch is March 10.', 'speaker', 'Alex',
      'spoken_at', '2026-12-20T01:00:10Z', 'quote', 'Launch moves to March 10.', 'company_restriction', false,
      'supersedes_fact_id', NULL, 'suggestions', jsonb_build_array(jsonb_build_object('recipient_id', v_rachel, 'status', 'cleared', 'reason', 't'))),
    jsonb_build_object('fact_key', 'bf_budget', 'label', 'Budget', 'text', 'Budget is 50K.', 'speaker', 'Alex',
      'spoken_at', '2026-12-20T01:00:20Z', 'quote', 'Budget is 50K.', 'company_restriction', false,
      'supersedes_fact_id', NULL, 'suggestions', jsonb_build_array(jsonb_build_object('recipient_id', v_rachel, 'status', 'cleared', 'reason', 't'))),
    jsonb_build_object('fact_key', 'bf_hold', 'label', 'Legal hold', 'text', 'Pricing is under legal hold.', 'speaker', 'Legal',
      'spoken_at', '2026-12-20T01:00:30Z', 'quote', 'Legal hold on pricing.', 'company_restriction', true,
      'supersedes_fact_id', NULL, 'suggestions', jsonb_build_array(jsonb_build_object('recipient_id', v_rachel, 'status', 'restricted', 'reason', 't'))));
  PERFORM public.apply_sync(v_mb, encode(sha256(convert_to(v_tb, 'UTF8')), 'hex'), v_mb_extract);
  SELECT id INTO v_march10 FROM public.facts WHERE quote = 'Launch moves to March 10.';
  SELECT id INTO v_budget FROM public.facts WHERE quote = 'Budget is 50K.';
  SELECT id INTO v_hold FROM public.facts WHERE quote = 'Legal hold on pricing.';
  UPDATE public.fact_audience SET status = 'cleared', decided_by = 'user_confirmed' WHERE fact_id = v_march10 AND recipient_id = v_rachel;
  UPDATE public.fact_audience SET status = 'restricted', decided_by = 'user_confirmed' WHERE fact_id = v_budget AND recipient_id = v_rachel;

  v_ta := '[00:00:10] Alex: Launch is March 3.';
  INSERT INTO public.meetings (title, held_at, source, external_id, raw_transcript)
  VALUES ('Kickoff', '2026-12-15T01:00:00Z', 'wispr', 'bf-a', v_ta) RETURNING id INTO v_ma;
  PERFORM public.apply_sync(v_ma, encode(sha256(convert_to(v_ta, 'UTF8')), 'hex'), jsonb_build_array(
    jsonb_build_object('fact_key', 'bf_launch', 'label', 'Launch March 3', 'text', 'Launch is March 3.', 'speaker', 'Alex',
      'spoken_at', '2026-12-15T01:00:10Z', 'quote', 'Launch is March 3.', 'company_restriction', false,
      'supersedes_fact_id', NULL, 'suggestions', '[]'::jsonb)));
  SELECT id INTO v_march3 FROM public.facts WHERE quote = 'Launch is March 3.';
  -- Even an approved older fact stays out of drafts while the later meeting is waiting to be re-read,
  -- and the approved March 10 too: the two launch dates conflict until they are linked.
  INSERT INTO public.fact_audience (fact_id, recipient_id, status, decided_by) VALUES (v_march3, v_rachel, 'cleared', 'user_confirmed');
  SELECT array_agg(id) INTO v_ids_before FROM public.cleared_facts_for(v_rachel) WHERE id IN (v_march3, v_march10);
  SELECT sync_status || '/' || needs_reprocess || '/' || (synced_transcript_sha256 IS NULL) INTO v_status FROM public.meetings WHERE id = v_mb;
  IF v_status <> 'pending/true/true' OR v_ids_before IS NOT NULL THEN
    RAISE EXCEPTION '[Test 16 FAILED] later meeting=% drafted=%', v_status, v_ids_before;
  END IF;

  -- Re-read of the later meeting: same utterances, now linked to the older fact.
  v_mb_extract := jsonb_set(v_mb_extract, '{0,supersedes_fact_id}', to_jsonb(v_march3));
  v_res := public.apply_sync(v_mb, encode(sha256(convert_to(v_tb, 'UTF8')), 'hex'), v_mb_extract);
  SELECT array_agg(id) INTO v_ids_after FROM public.cleared_facts_for(v_rachel) WHERE id IN (v_march3, v_march10);
  SELECT string_agg(fa.status || '/' || fa.decided_by, ',' ORDER BY f.spoken_at) INTO v_by
  FROM public.fact_audience fa JOIN public.facts f ON f.id = fa.fact_id
  WHERE fa.recipient_id = v_rachel AND f.source_meeting_id = v_mb;
  IF (v_res->>'kept')::int <> 3 OR (v_res->>'relinked')::int <> 1
     OR (SELECT supersedes_fact_id FROM public.facts WHERE id = v_march10) IS DISTINCT FROM v_march3
     OR (SELECT needs_reprocess FROM public.meetings WHERE id = v_mb)
     OR v_by <> 'cleared/user_confirmed,restricted/user_confirmed,restricted/company'
     OR v_ids_after IS DISTINCT FROM ARRAY[v_march10] THEN
    RAISE EXCEPTION '[Test 16 FAILED] % decisions=% drafted=%', v_res, v_by, v_ids_after;
  END IF;
  v_results := v_results || jsonb_build_object('test_no', 16, 'check_name', 'Older meeting synced after a later one',
    'expected', 'later meeting queued; neither conflicting launch date drafted; re-read keeps 3 rows and decisions, links March 10 -> March 3',
    'actual', 'queued=' || v_status || '; drafted before=' || COALESCE(v_ids_before::text, 'none') || '; ' || v_res::text || '; ' || v_by);

  -- #17 A meeting between them, not linked by the model: re-read hands the old link down so
  --     March 3 never becomes current again.
  v_tz := '[00:00:10] Alex: Launch is March 7.';
  INSERT INTO public.meetings (title, held_at, source, external_id, raw_transcript)
  VALUES ('Mid check-in', '2026-12-17T01:00:00Z', 'granola', 'bf-z', v_tz) RETURNING id INTO v_mz;
  PERFORM public.apply_sync(v_mz, encode(sha256(convert_to(v_tz, 'UTF8')), 'hex'), jsonb_build_array(
    jsonb_build_object('fact_key', 'bf_launch', 'label', 'Launch March 7', 'text', 'Launch is March 7.', 'speaker', 'Alex',
      'spoken_at', '2026-12-17T01:00:10Z', 'quote', 'Launch is March 7.', 'company_restriction', false,
      'supersedes_fact_id', NULL, 'suggestions', '[]'::jsonb)));
  SELECT id INTO v_march7 FROM public.facts WHERE quote = 'Launch is March 7.';
  v_mb_extract := jsonb_set(v_mb_extract, '{0,supersedes_fact_id}', to_jsonb(v_march7));
  v_res := public.apply_sync(v_mb, encode(sha256(convert_to(v_tb, 'UTF8')), 'hex'), v_mb_extract);
  IF (SELECT supersedes_fact_id FROM public.facts WHERE id = v_march10) IS DISTINCT FROM v_march7
     OR (SELECT supersedes_fact_id FROM public.facts WHERE id = v_march7) IS DISTINCT FROM v_march3
     OR (SELECT status FROM public.fact_audience WHERE fact_id = v_march10 AND recipient_id = v_rachel) <> 'cleared' THEN
    RAISE EXCEPTION '[Test 17 FAILED] %', v_res;
  END IF;
  v_results := v_results || jsonb_build_object('test_no', 17, 'check_name', 'Unlinked middle meeting, later meeting re-read',
    'expected', 'March 10 -> March 7 -> March 3; March 10 still cleared',
    'actual', v_res::text);

  -- #18 An even older meeting queues all three; re-reading the middle meeting keeps its fact
  --     (already replaced by the newest meeting) instead of copying it as a new current fact.
  INSERT INTO public.meetings (title, held_at, source, external_id, raw_transcript)
  VALUES ('Intro', '2026-12-12T01:00:00Z', 'granola', 'bf-y', '[00:00:10] Alex: Pilot is in Seoul.') RETURNING id INTO v_my;
  PERFORM public.apply_sync(v_my, encode(sha256(convert_to('[00:00:10] Alex: Pilot is in Seoul.', 'UTF8')), 'hex'), jsonb_build_array(
    jsonb_build_object('fact_key', 'bf_pilot', 'label', 'Pilot', 'text', 'Pilot is in Seoul.', 'speaker', 'Alex',
      'spoken_at', '2026-12-12T01:00:10Z', 'quote', 'Pilot is in Seoul.', 'company_restriction', false,
      'supersedes_fact_id', NULL, 'suggestions', '[]'::jsonb)));
  SELECT count(*) INTO v_cnt FROM public.meetings WHERE id IN (v_ma, v_mz, v_mb) AND needs_reprocess;
  v_res := public.apply_sync(v_mz, encode(sha256(convert_to(v_tz, 'UTF8')), 'hex'), jsonb_build_array(
    jsonb_build_object('fact_key', 'bf_launch', 'label', 'Launch March 7', 'text', 'Launch is March 7.', 'speaker', 'Alex',
      'spoken_at', '2026-12-17T01:00:10Z', 'quote', 'Launch is March 7.', 'company_restriction', false,
      'supersedes_fact_id', v_march3, 'suggestions', '[]'::jsonb)));
  IF v_cnt <> 3 OR (v_res->>'kept')::int <> 1 OR (v_res->>'added')::int <> 0
     OR (SELECT count(*) FROM public.facts WHERE quote = 'Launch is March 7.') <> 1
     OR NOT public.fact_is_superseded(v_march7) THEN
    RAISE EXCEPTION '[Test 18 FAILED] queued=% %', v_cnt, v_res;
  END IF;
  v_results := v_results || jsonb_build_object('test_no', 18, 'check_name', 'Re-read a meeting whose fact a later meeting replaced',
    'expected', '3 meetings queued; kept=1, added=0; one March 7 row, still superseded by March 10',
    'actual', 'queued=' || v_cnt || '; ' || v_res::text);

  -- #19 Re-reading a later meeting whose model names a same-time root ancestor (A) of its current
  --     predecessor (edited version A2) keeps the link instead of failing on a cycle.
  INSERT INTO public.meetings (title, held_at, source, external_id, raw_transcript)
  VALUES ('Budget 1', '2026-12-21T01:00:00Z', 'granola', 'cy-p', '[00:00:10] Alex: Budget is 10K.') RETURNING id INTO v_cp;
  PERFORM public.apply_sync(v_cp, encode(sha256(convert_to('[00:00:10] Alex: Budget is 10K.', 'UTF8')), 'hex'), jsonb_build_array(
    jsonb_build_object('fact_key', 'cy_budget', 'label', 'Budget', 'text', 'Budget is 10K.', 'speaker', 'Alex',
      'spoken_at', '2026-12-21T01:00:10Z', 'quote', 'Budget is 10K.', 'company_restriction', false,
      'supersedes_fact_id', NULL, 'suggestions', '[]'::jsonb)));
  SELECT id INTO v_a FROM public.facts WHERE quote = 'Budget is 10K.';
  INSERT INTO public.meetings (title, held_at, source, external_id, raw_transcript)
  VALUES ('Budget 2', '2026-12-22T01:00:00Z', 'granola', 'cy-m', v_tcm) RETURNING id INTO v_cm;
  PERFORM public.apply_sync(v_cm, encode(sha256(convert_to(v_tcm, 'UTF8')), 'hex'), jsonb_build_array(
    jsonb_build_object('fact_key', 'cy_budget', 'label', 'Budget', 'text', 'Budget is 12K.', 'speaker', 'Alex',
      'spoken_at', '2026-12-22T01:00:10Z', 'quote', 'Budget is 12K.', 'company_restriction', false,
      'supersedes_fact_id', v_a, 'suggestions', '[]'::jsonb)));
  SELECT id INTO v_x FROM public.facts WHERE quote = 'Budget is 12K.';
  -- The earlier utterance is edited (same time): A2 versions A, and the later meeting is queued.
  UPDATE public.meetings SET raw_transcript = '[00:00:10] Alex: Budget is 11K.' WHERE id = v_cp;
  PERFORM public.apply_sync(v_cp, encode(sha256(convert_to('[00:00:10] Alex: Budget is 11K.', 'UTF8')), 'hex'), jsonb_build_array(
    jsonb_build_object('fact_key', 'cy_budget', 'label', 'Budget', 'text', 'Budget is 11K.', 'speaker', 'Alex',
      'spoken_at', '2026-12-21T01:00:10Z', 'quote', 'Budget is 11K.', 'company_restriction', false,
      'supersedes_fact_id', NULL, 'suggestions', '[]'::jsonb)));
  SELECT id INTO v_a2 FROM public.facts WHERE quote = 'Budget is 11K.';
  -- Re-read 1 names A2: X moves to A2.
  PERFORM public.apply_sync(v_cm, encode(sha256(convert_to(v_tcm, 'UTF8')), 'hex'), jsonb_build_array(
    jsonb_build_object('fact_key', 'cy_budget', 'label', 'Budget', 'text', 'Budget is 12K.', 'speaker', 'Alex',
      'spoken_at', '2026-12-22T01:00:10Z', 'quote', 'Budget is 12K.', 'company_restriction', false,
      'supersedes_fact_id', v_a2, 'suggestions', '[]'::jsonb)));
  -- Re-read 2 names the root A.
  UPDATE public.meetings SET synced_transcript_sha256 = NULL WHERE id = v_cm;
  v_res := public.apply_sync(v_cm, encode(sha256(convert_to(v_tcm, 'UTF8')), 'hex'), jsonb_build_array(
    jsonb_build_object('fact_key', 'cy_budget', 'label', 'Budget', 'text', 'Budget is 12K.', 'speaker', 'Alex',
      'spoken_at', '2026-12-22T01:00:10Z', 'quote', 'Budget is 12K.', 'company_restriction', false,
      'supersedes_fact_id', v_a, 'suggestions', '[]'::jsonb)));
  IF v_a2 IS NULL OR (SELECT supersedes_fact_id FROM public.facts WHERE id = v_a2) IS DISTINCT FROM v_a
     OR (SELECT supersedes_fact_id FROM public.facts WHERE id = v_x) IS DISTINCT FROM v_a2
     OR (SELECT supersedes_fact_id FROM public.facts WHERE id = v_a) IS NOT NULL
     OR (v_res->>'kept')::int <> 1 THEN
    RAISE EXCEPTION '[Test 19 FAILED] %', v_res;
  END IF;
  v_results := v_results || jsonb_build_object('test_no', 19, 'check_name', 'Re-read naming a same-time root ancestor',
    'expected', 'no error; chain stays 12K -> 11K -> 10K; kept=1', 'actual', v_res::text);

  -- #20 Two meetings state different values on one topic with no supersession link: both stay out
  --     of drafts even when approved, until the user resolves it (replace, or both current).
  INSERT INTO public.meetings (title, held_at, source, external_id, raw_transcript)
  VALUES ('Ship 1', '2026-12-23T01:00:00Z', 'granola', 'cf-1', E'[00:00:10] Alex: Ship on April 1.\n[00:00:20] Alex: Region is Seoul.') RETURNING id INTO v_k1;
  INSERT INTO public.meetings (title, held_at, source, external_id, raw_transcript)
  VALUES ('Ship 2', '2026-12-24T01:00:00Z', 'granola', 'cf-2', E'[00:00:10] Alex: Ship on April 8.\n[00:00:20] Alex: Region is Tokyo too.') RETURNING id INTO v_k2;
  PERFORM public.apply_sync(v_k1, encode(sha256(convert_to(E'[00:00:10] Alex: Ship on April 1.\n[00:00:20] Alex: Region is Seoul.', 'UTF8')), 'hex'), jsonb_build_array(
    jsonb_build_object('fact_key', 'cf_ship', 'label', 'Ship April 1', 'text', 'Ship on April 1.', 'speaker', 'Alex',
      'spoken_at', '2026-12-23T01:00:10Z', 'quote', 'Ship on April 1.', 'company_restriction', false, 'supersedes_fact_id', NULL, 'suggestions', '[]'::jsonb),
    jsonb_build_object('fact_key', 'cf_region', 'label', 'Region Seoul', 'text', 'Region is Seoul.', 'speaker', 'Alex',
      'spoken_at', '2026-12-23T01:00:20Z', 'quote', 'Region is Seoul.', 'company_restriction', false, 'supersedes_fact_id', NULL, 'suggestions', '[]'::jsonb)));
  PERFORM public.apply_sync(v_k2, encode(sha256(convert_to(E'[00:00:10] Alex: Ship on April 8.\n[00:00:20] Alex: Region is Tokyo too.', 'UTF8')), 'hex'), jsonb_build_array(
    jsonb_build_object('fact_key', 'cf_ship', 'label', 'Ship April 8', 'text', 'Ship on April 8.', 'speaker', 'Alex',
      'spoken_at', '2026-12-24T01:00:10Z', 'quote', 'Ship on April 8.', 'company_restriction', false, 'supersedes_fact_id', NULL, 'suggestions', '[]'::jsonb),
    jsonb_build_object('fact_key', 'cf_region', 'label', 'Region Tokyo', 'text', 'Region is Tokyo too.', 'speaker', 'Alex',
      'spoken_at', '2026-12-24T01:00:20Z', 'quote', 'Region is Tokyo too.', 'company_restriction', false, 'supersedes_fact_id', NULL, 'suggestions', '[]'::jsonb)));
  SELECT id INTO v_f1 FROM public.facts WHERE quote = 'Ship on April 1.';
  SELECT id INTO v_f2 FROM public.facts WHERE quote = 'Ship on April 8.';
  SELECT id INTO v_g1 FROM public.facts WHERE quote = 'Region is Seoul.';
  SELECT id INTO v_g2 FROM public.facts WHERE quote = 'Region is Tokyo too.';
  INSERT INTO public.fact_audience (fact_id, recipient_id, status, decided_by)
  SELECT x, v_rachel, 'cleared', 'user_confirmed' FROM unnest(ARRAY[v_f1, v_f2, v_g1, v_g2]) AS x
  ON CONFLICT (fact_id, recipient_id) DO UPDATE SET status = 'cleared', decided_by = 'user_confirmed';
  SELECT count(*) INTO v_cnt FROM public.cleared_facts_for(v_rachel) WHERE id IN (v_f1, v_f2, v_g1, v_g2);
  v_conf := 'approved, unresolved: ' || v_cnt;
  PERFORM public.resolve_fact_conflict(v_f1, v_f2, true);
  PERFORM public.resolve_fact_conflict(v_g2, v_g1, false);
  SELECT array_agg(id ORDER BY spoken_at) INTO v_ids_after FROM public.cleared_facts_for(v_rachel) WHERE id IN (v_f1, v_f2, v_g1, v_g2);
  IF v_cnt <> 0 OR (SELECT supersedes_fact_id FROM public.facts WHERE id = v_f2) IS DISTINCT FROM v_f1
     OR v_ids_after IS DISTINCT FROM ARRAY[v_g1, v_f2, v_g2] THEN
    RAISE EXCEPTION '[Test 20 FAILED] % after=%', v_conf, v_ids_after;
  END IF;
  v_results := v_results || jsonb_build_object('test_no', 20, 'check_name', 'Unlinked same-topic facts conflict until resolved',
    'expected', 'approved but unresolved: 0 drafted; April 8 replaces April 1; both regions current: Seoul, April 8, Tokyo',
    'actual', v_conf || '; after: ' || array_length(v_ids_after, 1) || ' drafted');

  -- #21 "Both are current" clears one pair only; replacing inserts into an existing chain.
  INSERT INTO public.meetings (title, held_at, source, external_id, raw_transcript)
  VALUES ('Tier 1', '2026-12-25T01:00:00Z', 'manual', 'tg-1', 'x') RETURNING id INTO v_m1;
  INSERT INTO public.meetings (title, held_at, source, external_id, raw_transcript)
  VALUES ('Tier 2', '2026-12-26T01:00:00Z', 'manual', 'tg-2', 'x') RETURNING id INTO v_m2;
  INSERT INTO public.meetings (title, held_at, source, external_id, raw_transcript)
  VALUES ('Tier 3', '2026-12-27T01:00:00Z', 'manual', 'tg-3', 'x') RETURNING id INTO v_m3;
  INSERT INTO public.facts (fact_key, topic, label, text, source_meeting_id, speaker, spoken_at, quote) VALUES
    ('tg_tier', 'tg_tier', 'Gold', 'Gold.', v_m1, 'A', '2026-12-25T01:00:10Z', 'Gold.') RETURNING id INTO v_t1;
  INSERT INTO public.facts (fact_key, topic, label, text, source_meeting_id, speaker, spoken_at, quote) VALUES
    ('tg_tier_2', 'tg_tier', 'Silver', 'Silver.', v_m2, 'A', '2026-12-26T01:00:10Z', 'Silver.') RETURNING id INTO v_t2;
  INSERT INTO public.facts (fact_key, topic, label, text, source_meeting_id, speaker, spoken_at, quote) VALUES
    ('tg_tier_3', 'tg_tier', 'Bronze', 'Bronze.', v_m3, 'A', '2026-12-27T01:00:10Z', 'Bronze.') RETURNING id INTO v_t3;
  PERFORM public.resolve_fact_conflict(v_t1, v_t2, false);
  PERFORM public.resolve_fact_conflict(v_t3, v_t1, false);
  v_conf := 'conflicts after clearing 1-2 and 1-3: ' || public.fact_in_conflict(v_t1) || '/' || public.fact_in_conflict(v_t2) || '/' || public.fact_in_conflict(v_t3);
  -- Seats: the model linked the Dec 27 value to Dec 25 but not the Dec 26 one.
  INSERT INTO public.facts (fact_key, topic, label, text, source_meeting_id, speaker, spoken_at, quote) VALUES
    ('tg_seats', 'tg_seats', 'Seats 10', 'Seats 10.', v_m1, 'A', '2026-12-25T01:00:20Z', 'Seats 10.') RETURNING id INTO v_sx;
  INSERT INTO public.facts (fact_key, topic, label, text, source_meeting_id, speaker, spoken_at, quote) VALUES
    ('tg_seats_2', 'tg_seats', 'Seats 20', 'Seats 20.', v_m2, 'A', '2026-12-26T01:00:20Z', 'Seats 20.') RETURNING id INTO v_sa;
  INSERT INTO public.facts (fact_key, topic, label, text, source_meeting_id, speaker, spoken_at, quote, supersedes_fact_id) VALUES
    ('tg_seats_3', 'tg_seats', 'Seats 30', 'Seats 30.', v_m3, 'A', '2026-12-27T01:00:20Z', 'Seats 30.', v_sx) RETURNING id INTO v_sc;
  PERFORM public.resolve_fact_conflict(v_sa, v_sc, true);
  -- Placing a fact under another fact from its own meeting would look like a transcript edit: refused.
  INSERT INTO public.facts (fact_key, topic, label, text, source_meeting_id, speaker, spoken_at, quote) VALUES
    ('tg_cap', 'tg_cap', 'Cap 1', 'Cap 1.', v_m1, 'A', '2026-12-25T01:00:30Z', 'Cap 1.') RETURNING id INTO v_cap_x;
  INSERT INTO public.facts (fact_key, topic, label, text, source_meeting_id, speaker, spoken_at, quote) VALUES
    ('tg_cap_2', 'tg_cap', 'Cap 2', 'Cap 2.', v_m1, 'A', '2026-12-25T01:00:40Z', 'Cap 2.') RETURNING id INTO v_cap_a;
  INSERT INTO public.facts (fact_key, topic, label, text, source_meeting_id, speaker, spoken_at, quote, supersedes_fact_id) VALUES
    ('tg_cap_3', 'tg_cap', 'Cap 3', 'Cap 3.', v_m3, 'A', '2026-12-27T01:00:30Z', 'Cap 3.', v_cap_x) RETURNING id INTO v_cap_c;
  BEGIN
    PERFORM public.resolve_fact_conflict(v_cap_a, v_cap_c, true);
  EXCEPTION WHEN invalid_parameter_value THEN
    v_raised := true;
  END;
  v_conf := v_conf || '; same-meeting link refused: ' || v_raised;
  IF v_conf <> 'conflicts after clearing 1-2 and 1-3: false/true/true; same-meeting link refused: true'
     OR (SELECT supersedes_fact_id FROM public.facts WHERE id = v_sc) IS DISTINCT FROM v_sa
     OR (SELECT supersedes_fact_id FROM public.facts WHERE id = v_sa) IS DISTINCT FROM v_sx
     OR public.fact_in_conflict(v_sc) THEN
    RAISE EXCEPTION '[Test 21 FAILED] %', v_conf;
  END IF;
  v_results := v_results || jsonb_build_object('test_no', 21, 'check_name', 'Conflict resolution is per pair and keeps chains',
    'expected', 'Silver/Bronze still conflict; Seats 30 -> Seats 20 -> Seats 10',
    'actual', v_conf || '; chain ok');

  -- #10 Another user cannot Sync into, or read, this user's meeting.
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_user2, 'role', 'authenticated')::text, true);
  PERFORM set_config('request.jwt.claim.sub', v_user2::text, true);
  BEGIN
    PERFORM public.apply_sync(v_m10, v_sha, v_extract);
    v_err := 'accepted';
  EXCEPTION WHEN insufficient_privilege THEN v_err := 'rejected';
  END;
  SELECT count(*) INTO v_cnt FROM public.facts WHERE source_meeting_id = v_m10;
  IF v_err <> 'rejected' OR v_cnt <> 0 THEN RAISE EXCEPTION '[Test 10 FAILED] % visible=%', v_err, v_cnt; END IF;
  v_results := v_results || jsonb_build_object('test_no', 10, 'check_name', 'User 2 apply_sync on User 1 meeting',
    'expected', 'rejected, 0 rows visible', 'actual', v_err || ', ' || v_cnt || ' rows visible');

  EXECUTE 'RESET ROLE';
  DELETE FROM public.draft_logs    WHERE owner_id IN (v_user1, v_user2);
  DELETE FROM public.fact_audience WHERE owner_id IN (v_user1, v_user2);
  DELETE FROM public.facts         WHERE owner_id IN (v_user1, v_user2);
  DELETE FROM public.meetings      WHERE owner_id IN (v_user1, v_user2);
  DELETE FROM public.people        WHERE owner_id IN (v_user1, v_user2);

  FOR v_row IN SELECT * FROM jsonb_array_elements(v_results) LOOP
    INSERT INTO _parsel_sync_test_results
    VALUES ((v_row->>'test_no')::int, v_row->>'check_name', v_row->>'expected', v_row->>'actual', 'PASS');
  END LOOP;
END;
$$;

SELECT test_no, check_name, expected, actual, result FROM _parsel_sync_test_results ORDER BY test_no;
