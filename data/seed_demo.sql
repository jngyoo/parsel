-- ============================================================================
-- Parsel Demo Seed Function: public.seed_demo(p_include_today_sync boolean DEFAULT false) — v2
--
-- Usage:
--   SELECT public.seed_demo();        -- Pre-Sync state (Reset Demo button; ready for Sync)
--   SELECT public.seed_demo(true);    -- Post-Sync state (optional shortcut for testing Steps 2-5)
--
-- Security & Idempotency:
--   - SECURITY DEFINER so it continues working once RLS is enabled on all 5 tables.
--   - Strictly scoped to v_owner := auth.uid(); raises an exception if auth.uid() IS NULL.
--   - Deletes only rows owned by auth.uid() and re-inserts fresh UUIDs with deterministic keys.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.seed_demo(
  p_include_today_sync boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_owner uuid := auth.uid();

  -- People IDs (regenerated on every reset)
  v_p_me       uuid := gen_random_uuid();
  v_p_rachel   uuid := gen_random_uuid();
  v_p_vp       uuid := gen_random_uuid();
  v_p_engineer uuid := gen_random_uuid();

  -- Meeting IDs
  v_m_dec02    uuid := gen_random_uuid();
  v_m_dec10    uuid := gen_random_uuid();

  -- Fact IDs
  v_f_contract_scope_seats uuid := gen_random_uuid();
  v_f_pricing_deadline_friday uuid := gen_random_uuid();
  v_f_sandbox_sso_verified uuid := gen_random_uuid();
  v_f_original_go_live_jan_15 uuid := gen_random_uuid();
  v_f_rachel_budget_approval_cap uuid := gen_random_uuid();
  v_f_rachel_communication_pref uuid := gen_random_uuid();
  v_f_q4_quota_gap uuid := gen_random_uuid();
  v_f_discount_ceiling uuid := gen_random_uuid();
  v_f_schedule_slip_one_week uuid := gen_random_uuid();
  v_f_dedicated_se_support_option uuid := gen_random_uuid();
  v_f_legal_hold_license_dispute uuid := gen_random_uuid();

  v_facts_count    int;
  v_audience_count int;
BEGIN
  IF v_owner IS NULL THEN
    RAISE EXCEPTION 'seed_demo() requires an authenticated Supabase user (auth.uid() is NULL).';
  END IF;

  -- 1. Wipe existing demo data for the current authenticated user only
  DELETE FROM public.draft_logs    WHERE owner_id = v_owner;
  DELETE FROM public.fact_audience WHERE owner_id = v_owner;
  DELETE FROM public.facts         WHERE owner_id = v_owner;
  DELETE FROM public.meetings      WHERE owner_id = v_owner;
  DELETE FROM public.people        WHERE owner_id = v_owner;

  -- 2. Seed people (4)
  INSERT INTO public.people (id, owner_id, person_key, name, role, org, is_external) VALUES
    (v_p_me,       v_owner, 'me',       'Minho Seo',   'Account Manager',             'Veltro Systems', false),
    (v_p_rachel,   v_owner, 'rachel',   'Rachel Lin',  'Head of Platform Procurement','HB Bank',        true),
    (v_p_vp,       v_owner, 'vp',       'Daniel Park', 'VP of Sales',                 'Veltro Systems', false),
    (v_p_engineer, v_owner, 'engineer', 'Sora Kim',    'Staff Solutions Engineer',    'Veltro Systems', false);

  -- 3. Seed meetings (2)
  INSERT INTO public.meetings (id, owner_id, meeting_key, title, held_at, attendee_ids, raw_transcript) VALUES
    (
      v_m_dec02, v_owner, 'meeting_2026_12_02_client',
      'HB Bank Kickoff & Commercial Alignment',
      '2026-12-02T14:00:00+09:00',
      ARRAY[v_p_me, v_p_rachel, v_p_engineer],
      NULL
    ),
    (
      v_m_dec10, v_owner, 'meeting_2026_12_10_internal',
      'Internal Deal Review - HB Bank Pre-Pricing Sync',
      '2026-12-10T10:00:00+09:00',
      ARRAY[v_p_me, v_p_vp, v_p_engineer],
      'Title: Internal Deal Review - HB Bank Pre-Pricing Sync
Date & Time: 2026-12-10 10:00 KST
Attendees: Daniel Park, Minho Seo, Sora Kim

[00:00:08] Speaker 1: Morning everyone. Uh, before we jump in, did facilities finally fix that espresso machine on the fourth floor?
[00:00:15] Speaker 3: Nope, still blinking red when I walked past, so I just grabbed a drip coffee downstairs.
[00:00:21] Speaker 2: Same. Oh, and I pushed team lunch to twelve thirty today so we don''t clash with the design demo.
[00:00:29] Speaker 1: Works for me. Alright, let''s run through HB Bank before tomorrow''s pricing call with Rachael.
[00:00:38] Speaker 2: Yeah, so quick recap from last week''s call. Scope is two hundred fifty compliance seats across two regional hubs at one eighty K annual list, and Rachel wants to lock in pricing tomorrow, Friday December eleventh.
[00:00:51] Speaker 1: Mm-hm.
[00:00:53] Speaker 2: She also mentioned, uh, anything over one sixty K a year triggers an extra board sign-off on her end.
[00:01:02] Speaker 1: Right. Closing HB Bank this month pushes the Seoul team to, like, one oh four percent of our Q4 bookings target, so it''s our top priority before the holiday freeze.
[00:01:14] Speaker 2: Totally. So if she pushes to get well under one sixty K tomorrow, how far can I actually go?
[00:01:23] Speaker 1: If procurement pushes back tomorrow, finance signed off on going up to twenty percent off list to close this in Q4, which gets us down to one forty-four K, though I''d open closer to ten percent.
[00:01:39] Speaker 2: Got it, okay, I''ll anchor around ten percent first and see how she reacts. Sora, how are we looking on the technical timeline?
[00:01:48] Speaker 3: So yeah, sample SSO is still solid in their sandbox, no issues there.
[00:01:55] Speaker 3: Um, the one catch is we hit a regression in the audit-log export module, so QA needs one extra week. That moves go-live from January fifteenth to January twenty-second, so please let Rachel know ahead of tomorrow''s call so her ops team can adjust.
[00:02:11] Speaker 2: Ah, good catch. Yeah, I''ll include the January twenty-second date in my note to her today.
[00:02:18] Speaker 3: One other thought, uh, we might be able to assign a dedicated solutions engineer for the first thirty days of onboarding if HB Bank signs before year-end, though I''m not sure yet if we should offer that before Q1 staffing is locked [inaudible].
[00:02:34] Speaker 2: Yeah, good option to keep in our back pocket. Let me think before putting that in front of Rachel.
[00:02:42] Speaker 1: Oh, and one thing from Legal, General Counsel flagged a strict legal hold, so do not reference the pending third-party encryption library licensing dispute in any emails, internal or external, until Legal signs off.
[00:02:56] Speaker 3: Understood, we''ll keep that completely out of written threads.
[00:03:02] Speaker 1: Thanks. Also, can someone ping ops about the thermostat in room four B? It [inaudible] like a freezer in here.
[00:03:10] Speaker 2: I''ll message them right after this. Alright, I''ll send Rachel a short bullet update this afternoon and circle back with you, Daniel, before tomorrow''s call.'
    );

  -- 4. Seed existing facts from 12/2 client meeting (6)
  INSERT INTO public.facts (
    id, owner_id, fact_key, text, source_meeting_id, speaker, spoken_at, quote, company_restriction, heard_by
  ) VALUES (
    v_f_contract_scope_seats, v_owner, 'contract_scope_seats',
    'The initial HB Bank deployment covers 250 compliance seats across two regional hubs with an annual list price of $180,000.',
    v_m_dec02, 'Minho Seo', '2026-12-02T14:06:00+09:00',
    'Just to confirm scope, we''re looking at 250 compliance seats across your two regional hubs, which comes to $180,000 annual list.',
    false, ARRAY[v_p_me, v_p_rachel, v_p_engineer]
  );
  INSERT INTO public.facts (
    id, owner_id, fact_key, text, source_meeting_id, speaker, spoken_at, quote, company_restriction, heard_by
  ) VALUES (
    v_f_pricing_deadline_friday, v_owner, 'pricing_deadline_friday',
    'HB Bank and Veltro Systems agreed to finalize contract pricing on Friday, December 11.',
    v_m_dec02, 'Rachel Lin', '2026-12-02T14:12:00+09:00',
    'Let''s lock in the final pricing numbers on Friday, December 11, so our procurement committee can review on Monday.',
    false, ARRAY[v_p_me, v_p_rachel, v_p_engineer]
  );
  INSERT INTO public.facts (
    id, owner_id, fact_key, text, source_meeting_id, speaker, spoken_at, quote, company_restriction, heard_by
  ) VALUES (
    v_f_sandbox_sso_verified, v_owner, 'sandbox_sso_verified',
    'SAML SSO integration passed testing in HB Bank''s staging sandbox with no blocking issues.',
    v_m_dec02, 'Sora Kim', '2026-12-02T14:19:00+09:00',
    'Our engineering check finished yesterday—SAML SSO is green in your staging sandbox with zero blockers.',
    false, ARRAY[v_p_me, v_p_rachel, v_p_engineer]
  );
  INSERT INTO public.facts (
    id, owner_id, fact_key, text, source_meeting_id, speaker, spoken_at, quote, company_restriction, heard_by
  ) VALUES (
    v_f_original_go_live_jan_15, v_owner, 'original_go_live_jan_15',
    'HB Bank''s original target go-live date was January 15, 2027.',
    v_m_dec02, 'Rachel Lin', '2026-12-02T14:24:00+09:00',
    'Our ops team has January 15 penciled in as the target go-live date.',
    false, ARRAY[v_p_me, v_p_rachel, v_p_engineer]
  );
  INSERT INTO public.facts (
    id, owner_id, fact_key, text, source_meeting_id, speaker, spoken_at, quote, company_restriction, heard_by
  ) VALUES (
    v_f_rachel_budget_approval_cap, v_owner, 'rachel_budget_approval_cap',
    'Rachel Lin requires additional board-level sign-off for any single vendor contract above $160,000 per year.',
    v_m_dec02, 'Rachel Lin', '2026-12-02T14:31:00+09:00',
    'Just so you know my constraints, anything over $160K annually triggers an extra board sign-off on our side.',
    false, ARRAY[v_p_me, v_p_rachel, v_p_engineer]
  );
  INSERT INTO public.facts (
    id, owner_id, fact_key, text, source_meeting_id, speaker, spoken_at, quote, company_restriction, heard_by
  ) VALUES (
    v_f_rachel_communication_pref, v_owner, 'rachel_communication_pref',
    'Rachel Lin prefers concise bullet-point emails with explicit action dates rather than long narrative updates.',
    v_m_dec02, 'Rachel Lin', '2026-12-02T14:36:00+09:00',
    'Feel free to keep follow-ups to short bullets with exact dates—I read most emails between committee meetings.',
    false, ARRAY[v_p_me, v_p_rachel, v_p_engineer]
  );

  -- 5. Seed user_confirmed fact_audience for 12/2 facts (12 rows)
  INSERT INTO public.fact_audience (fact_id, recipient_id, owner_id, status, decided_by) VALUES
    (v_f_contract_scope_seats, v_p_rachel, v_owner, 'cleared', 'user_confirmed'),
    (v_f_contract_scope_seats, v_p_vp, v_owner, 'cleared', 'user_confirmed'),
    (v_f_pricing_deadline_friday, v_p_rachel, v_owner, 'cleared', 'user_confirmed'),
    (v_f_pricing_deadline_friday, v_p_vp, v_owner, 'cleared', 'user_confirmed'),
    (v_f_sandbox_sso_verified, v_p_rachel, v_owner, 'cleared', 'user_confirmed'),
    (v_f_sandbox_sso_verified, v_p_vp, v_owner, 'cleared', 'user_confirmed'),
    (v_f_original_go_live_jan_15, v_p_rachel, v_owner, 'cleared', 'user_confirmed'),
    (v_f_original_go_live_jan_15, v_p_vp, v_owner, 'cleared', 'user_confirmed'),
    (v_f_rachel_budget_approval_cap, v_p_rachel, v_owner, 'cleared', 'user_confirmed'),
    (v_f_rachel_budget_approval_cap, v_p_vp, v_owner, 'cleared', 'user_confirmed'),
    (v_f_rachel_communication_pref, v_p_rachel, v_owner, 'cleared', 'user_confirmed'),
    (v_f_rachel_communication_pref, v_p_vp, v_owner, 'cleared', 'user_confirmed');

  -- 6. Optional: also seed Post-Sync state for today's 12/10 internal meeting (5 facts + 10 audience rows)
  IF p_include_today_sync THEN
    INSERT INTO public.facts (
      id, owner_id, fact_key, text, source_meeting_id, speaker, spoken_at, quote, company_restriction, heard_by
    ) VALUES (
      v_f_q4_quota_gap, v_owner, 'q4_quota_gap',
      'Closing HB Bank in December puts the Seoul sales team at 104% of its Q4 bookings target.',
      v_m_dec10, 'Daniel Park', '2026-12-10T10:01:02+09:00',
      'Right. Closing HB Bank this month pushes the Seoul team to, like, one oh four percent of our Q4 bookings target, so it''s our top priority before the holiday freeze.',
      false, ARRAY[v_p_me, v_p_vp, v_p_engineer]
    );
    INSERT INTO public.facts (
      id, owner_id, fact_key, text, source_meeting_id, speaker, spoken_at, quote, company_restriction, heard_by
    ) VALUES (
      v_f_discount_ceiling, v_owner, 'discount_ceiling',
      'Finance approved up to a 20% discount off the $180,000 list price (down to $144,000, or 80% of list) for HB Bank to close in Q4, with an initial opening anchor near 10%.',
      v_m_dec10, 'Daniel Park', '2026-12-10T10:01:23+09:00',
      'If procurement pushes back tomorrow, finance signed off on going up to twenty percent off list to close this in Q4, which gets us down to one forty-four K, though I''d open closer to ten percent.',
      false, ARRAY[v_p_me, v_p_vp, v_p_engineer]
    );
    INSERT INTO public.facts (
      id, owner_id, fact_key, text, source_meeting_id, speaker, spoken_at, quote, company_restriction, heard_by
    ) VALUES (
      v_f_schedule_slip_one_week, v_owner, 'schedule_slip_one_week',
      'A regression in the audit-log export module requires one extra week of QA, moving HB Bank''s expected go-live from January 15 to January 22, 2027.',
      v_m_dec10, 'Sora Kim', '2026-12-10T10:01:55+09:00',
      'Um, the one catch is we hit a regression in the audit-log export module, so QA needs one extra week. That moves go-live from January fifteenth to January twenty-second, so please let Rachel know ahead of tomorrow''s call so her ops team can adjust.',
      false, ARRAY[v_p_me, v_p_vp, v_p_engineer]
    );
    INSERT INTO public.facts (
      id, owner_id, fact_key, text, source_meeting_id, speaker, spoken_at, quote, company_restriction, heard_by
    ) VALUES (
      v_f_dedicated_se_support_option, v_owner, 'dedicated_se_support_option',
      'Veltro Systems may be able to assign a dedicated solutions engineer for the first 30 days of onboarding if HB Bank signs before year-end, pending Q1 staffing confirmation.',
      v_m_dec10, 'Sora Kim', '2026-12-10T10:02:18+09:00',
      'One other thought, uh, we might be able to assign a dedicated solutions engineer for the first thirty days of onboarding if HB Bank signs before year-end, though I''m not sure yet if we should offer that before Q1 staffing is locked [inaudible].',
      false, ARRAY[v_p_me, v_p_vp, v_p_engineer]
    );
    INSERT INTO public.facts (
      id, owner_id, fact_key, text, source_meeting_id, speaker, spoken_at, quote, company_restriction, heard_by
    ) VALUES (
      v_f_legal_hold_license_dispute, v_owner, 'legal_hold_license_dispute',
      'General Counsel placed a strict legal hold prohibiting any reference to the pending third-party encryption library licensing dispute in internal or external emails until Legal signs off.',
      v_m_dec10, 'Daniel Park', '2026-12-10T10:02:42+09:00',
      'Oh, and one thing from Legal, General Counsel flagged a strict legal hold, so do not reference the pending third-party encryption library licensing dispute in any emails, internal or external, until Legal signs off.',
      true, ARRAY[v_p_me, v_p_vp, v_p_engineer]
    );

    INSERT INTO public.fact_audience (fact_id, recipient_id, owner_id, status, decided_by) VALUES
      (v_f_q4_quota_gap, v_p_rachel, v_owner, 'restricted', 'user_confirmed'),
      (v_f_q4_quota_gap, v_p_vp, v_owner, 'cleared', 'user_confirmed'),
      (v_f_discount_ceiling, v_p_rachel, v_owner, 'restricted', 'user_confirmed'),
      (v_f_discount_ceiling, v_p_vp, v_owner, 'cleared', 'user_confirmed'),
      (v_f_schedule_slip_one_week, v_p_rachel, v_owner, 'cleared', 'user_confirmed'),
      (v_f_schedule_slip_one_week, v_p_vp, v_owner, 'cleared', 'user_confirmed'),
      (v_f_dedicated_se_support_option, v_p_rachel, v_owner, 'unset', 'ai_suggested'),
      (v_f_dedicated_se_support_option, v_p_vp, v_owner, 'cleared', 'user_confirmed'),
      (v_f_legal_hold_license_dispute, v_p_rachel, v_owner, 'restricted', 'company'),
      (v_f_legal_hold_license_dispute, v_p_vp, v_owner, 'restricted', 'company');
  END IF;

  UPDATE public.facts f SET label = l.label
  FROM (VALUES
    ('contract_scope_seats',        '250 seats, $180K list'),
    ('pricing_deadline_friday',     'Pricing call Fri, Dec 11'),
    ('sandbox_sso_verified',        'SSO passed in sandbox'),
    ('original_go_live_jan_15',     'Go-live Jan 15'),
    ('rachel_budget_approval_cap',  'Board sign-off over $160K'),
    ('rachel_communication_pref',   'Short bullets, exact dates'),
    ('q4_quota_gap',                'Q4 bookings at 104%'),
    ('discount_ceiling',            'Negotiation limit: 20% off'),
    ('schedule_slip_one_week',      'Go-live Jan 22'),
    ('dedicated_se_support_option', 'Dedicated SE option'),
    ('legal_hold_license_dispute',  'Legal hold')
  ) AS l(fact_key, label)
  WHERE f.owner_id = v_owner AND f.fact_key = l.fact_key;

  IF p_include_today_sync THEN
    UPDATE public.facts SET supersedes_fact_id = v_f_original_go_live_jan_15 WHERE id = v_f_schedule_slip_one_week;
  END IF;

  SELECT count(*) INTO v_facts_count    FROM public.facts         WHERE owner_id = v_owner;
  SELECT count(*) INTO v_audience_count FROM public.fact_audience WHERE owner_id = v_owner;

  RETURN jsonb_build_object(
    'owner_id',            v_owner,
    'mode',                CASE WHEN p_include_today_sync THEN 'post_sync' ELSE 'pre_sync' END,
    'people_count',        4,
    'meetings_count',      2,
    'facts_count',         v_facts_count,
    'fact_audience_count', v_audience_count,
    'draft_logs_count',    0
  );
END;
$$;

REVOKE EXECUTE ON FUNCTION public.seed_demo(boolean) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.seed_demo(boolean) TO authenticated;
