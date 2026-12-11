-- ============================================================================
-- Parsel Two-Window Query Functions (v2 Schema)
--
--   1. cleared_facts_for(p_recipient uuid)    — Drafting Window (초안 창구)
--      SECURITY INVOKER. Sets transaction-local `app.recipient` and queries
--      `public.facts` with NO WHERE clause; PostgreSQL RLS does 100% of filtering.
--
--   2. restricted_facts_for(p_recipient uuid) — Outbound Verification Window (검사 창구)
--      SECURITY INVOKER. Returns the caller's own non-cleared facts (restricted,
--      unset, or company-restricted) so the pre-send checker can distinguish
--      block vs. hold without writing draft prose.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. Drafting Window: public.cleared_facts_for(p_recipient uuid)
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.cleared_facts_for(
  p_recipient uuid
)
RETURNS TABLE (
  id        uuid,
  fact_key  text,
  text      text,
  speaker   text,
  spoken_at timestamptz,
  quote     text
)
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_owner          uuid := auth.uid();
  v_prev_recipient text;
BEGIN
  IF v_owner IS NULL THEN
    RAISE EXCEPTION 'Authentication required (auth.uid() is NULL).'
      USING ERRCODE = '42501';
  END IF;

  -- Verify p_recipient belongs to the caller (RLS on people also applies)
  IF p_recipient IS NULL OR NOT EXISTS (
    SELECT 1
    FROM public.people p
    WHERE p.id = p_recipient
      AND p.owner_id = v_owner
  ) THEN
    RAISE EXCEPTION 'Recipient % does not exist or is not owned by the current user.', p_recipient
      USING ERRCODE = '42501';
  END IF;

  -- Narrow the caller's view to p_recipient for this query only (transaction-local GUC)
  v_prev_recipient := current_setting('app.recipient', true);
  PERFORM set_config('app.recipient', p_recipient::text, true);

  BEGIN
    -- Intentionally NO WHERE clause:
    -- Sender ownership AND recipient clearance are enforced purely by PostgreSQL RLS
    -- (facts_owner_select AND facts_recipient_scope_restrictive).
    RETURN QUERY
      SELECT
        f.id,
        f.fact_key,
        f.text,
        f.speaker,
        f.spoken_at,
        f.quote
      FROM public.facts f
      ORDER BY f.spoken_at ASC, f.fact_key ASC;
  EXCEPTION
    WHEN OTHERS THEN
      PERFORM set_config('app.recipient', COALESCE(v_prev_recipient, ''), true);
      RAISE;
  END;

  -- Immediately restore previous setting so recipient scope never leaks to later statements
  -- even within the same multi-statement transaction.
  PERFORM set_config('app.recipient', COALESCE(v_prev_recipient, ''), true);
END;
$$;

REVOKE EXECUTE ON FUNCTION public.cleared_facts_for(uuid) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.cleared_facts_for(uuid) TO authenticated;

-- ----------------------------------------------------------------------------
-- 2. Verification Window: public.restricted_facts_for(p_recipient uuid)
--    SECURITY INVOKER: runs under the caller's JWT so base owner RLS applies
--    automatically on people, facts, and fact_audience without privilege escalation.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.restricted_facts_for(
  p_recipient uuid
)
RETURNS TABLE (
  id                  uuid,
  fact_key            text,
  text                text,
  speaker             text,
  spoken_at           timestamptz,
  quote               text,
  source_meeting_id   uuid,
  status              text,
  company_restriction boolean
)
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_owner uuid := auth.uid();
BEGIN
  IF v_owner IS NULL THEN
    RAISE EXCEPTION 'Authentication required (auth.uid() is NULL).'
      USING ERRCODE = '42501';
  END IF;

  -- Guard: must not be called while a drafting recipient scope is active,
  -- otherwise the RESTRICTIVE policy on facts would hide the restricted rows we need to inspect.
  IF NULLIF(current_setting('app.recipient', true), '') IS NOT NULL THEN
    RAISE EXCEPTION 'restricted_facts_for() cannot run while app.recipient draft scope is active.'
      USING ERRCODE = '42501';
  END IF;

  -- Verify p_recipient belongs to the caller
  IF p_recipient IS NULL OR NOT EXISTS (
    SELECT 1
    FROM public.people p
    WHERE p.id = p_recipient
      AND p.owner_id = v_owner
  ) THEN
    RAISE EXCEPTION 'Recipient % does not exist or is not owned by the current user.', p_recipient
      USING ERRCODE = '42501';
  END IF;

  -- Fail-closed: any fact that is company_restricted, explicitly restricted/unset,
  -- or missing a fact_audience row for p_recipient is returned for pre-send checking.
  RETURN QUERY
    SELECT
      f.id,
      f.fact_key,
      f.text,
      f.speaker,
      f.spoken_at,
      f.quote,
      f.source_meeting_id,
      CASE
        WHEN f.company_restriction THEN 'restricted'::text
        ELSE COALESCE(fa.status, 'unset'::text)
      END AS status,
      f.company_restriction
    FROM public.facts f
    LEFT JOIN public.fact_audience fa
      ON fa.fact_id = f.id
     AND fa.recipient_id = p_recipient
     AND fa.owner_id = v_owner
    WHERE f.owner_id = v_owner
      AND (
        f.company_restriction = true
        OR fa.status IS NULL
        OR fa.status IN ('restricted', 'unset')
      )
    ORDER BY f.company_restriction DESC, f.spoken_at ASC, f.fact_key ASC;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.restricted_facts_for(uuid) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.restricted_facts_for(uuid) TO authenticated;

-- Whitespace/case-insensitive form used to compare quotes with each other and the transcript.
CREATE OR REPLACE FUNCTION public.normalize_quote(p_text text)
RETURNS text
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT lower(btrim(regexp_replace(COALESCE(p_text, ''), '\s+', ' ', 'g')));
$$;

-- ----------------------------------------------------------------------------
-- apply_sync(p_meeting_id, p_transcript_sha256, p_facts)
-- Stores one Sync extraction atomically, as the caller (RLS applies).
-- Fact identity is the source utterance, not AI wording or fact_key:
--   - same quote as a current fact of this meeting -> same row; decisions are kept
--   - different quote at the same spoken_at        -> new row superseding it; fresh review
--   - otherwise                                     -> new row; fresh review
-- New rows start 'unset/ai_suggested' (or 'restricted/company'); the AI proposal is stored
-- separately in suggested_status. The meeting row lock serializes concurrent Syncs, and a
-- repeat for an already-applied transcript returns 'already_synced' without writing.
-- p_facts: [{fact_key, label, text, speaker, spoken_at, quote, company_restriction,
--            supersedes_fact_id, suggestions: [{recipient_id, status, reason}]}]
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.apply_sync(p_meeting_id uuid, p_transcript_sha256 text, p_facts jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_owner     uuid := auth.uid();
  v_meeting   public.meetings%ROWTYPE;
  v_item      jsonb;
  v_quote     text;
  v_company   boolean;
  v_match     public.facts%ROWTYPE;
  v_found     boolean;
  v_target    uuid;
  v_new_id    uuid;
  v_base_key  text;
  v_topic     text;
  v_key       text;
  v_n         int;
  v_touched   uuid[] := '{}';
  v_kept      int := 0;
  v_versioned int := 0;
  v_added     int := 0;
  v_removed   int := 0;
  v_chain_id  uuid;
  v_link      public.facts%ROWTYPE;
  v_old       public.facts%ROWTYPE;
  v_relinked  int := 0;
BEGIN
  IF v_owner IS NULL THEN
    RAISE EXCEPTION 'Authentication required.' USING ERRCODE = '42501';
  END IF;
  PERFORM set_config('app.recipient', '', true);

  SELECT * INTO v_meeting
  FROM public.meetings
  WHERE id = p_meeting_id AND owner_id = v_owner
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Meeting % does not exist or is not owned by the current user.', p_meeting_id
      USING ERRCODE = '42501';
  END IF;

  IF encode(sha256(convert_to(COALESCE(v_meeting.raw_transcript, ''), 'UTF8')), 'hex') <> p_transcript_sha256 THEN
    RAISE EXCEPTION 'The transcript changed during Sync. Run Sync again.' USING ERRCODE = '40001';
  END IF;
  IF v_meeting.synced_transcript_sha256 = p_transcript_sha256 THEN
    RETURN jsonb_build_object('status', 'already_synced');
  END IF;

  FOR v_item IN SELECT value FROM jsonb_array_elements(COALESCE(p_facts, '[]'::jsonb)) LOOP
    v_quote := v_item->>'quote';
    v_company := COALESCE((v_item->>'company_restriction')::boolean, false);

    SELECT f.* INTO v_match
    FROM public.facts f
    WHERE f.owner_id = v_owner
      AND f.source_meeting_id = p_meeting_id
      AND NOT (f.id = ANY (v_touched))
      -- Older versions within this meeting are history; a fact replaced by a later meeting is
      -- still this meeting's fact and keeps its row when that meeting is re-read.
      AND NOT EXISTS (SELECT 1 FROM public.facts g WHERE g.supersedes_fact_id = f.id AND g.source_meeting_id = p_meeting_id)
      AND public.normalize_quote(f.quote) = public.normalize_quote(v_quote)
    ORDER BY f.spoken_at, f.fact_key
    LIMIT 1;

    IF FOUND THEN
      v_touched := v_touched || v_match.id;
      v_kept := v_kept + 1;

      -- Refresh the proposal only; status/decided_by stay as the user or company left them.
      UPDATE public.fact_audience fa
      SET suggested_status = s.status, suggestion_reason = s.reason
      FROM jsonb_to_recordset(COALESCE(v_item->'suggestions', '[]'::jsonb))
        AS s(recipient_id uuid, status text, reason text)
      WHERE fa.fact_id = v_match.id
        AND fa.recipient_id = s.recipient_id
        AND fa.owner_id = v_owner;

      -- Follow a retimed utterance, so a later edit at its new time is versioned against it.
      -- Same-meeting earlier versions move too, oldest first, to keep the supersession time order.
      IF (v_item->>'spoken_at') IS NOT NULL AND v_match.spoken_at <> (v_item->>'spoken_at')::timestamptz THEN
        FOR v_chain_id IN
          WITH RECURSIVE chain(id, depth) AS (
            SELECT v_match.id, 0
            UNION ALL
            SELECT p.id, c.depth + 1
            FROM chain c
            JOIN public.facts g ON g.id = c.id
            JOIN public.facts p ON p.id = g.supersedes_fact_id AND p.source_meeting_id = p_meeting_id
            WHERE c.depth < 100
          )
          SELECT id FROM chain ORDER BY depth DESC
        LOOP
          UPDATE public.facts SET spoken_at = (v_item->>'spoken_at')::timestamptz WHERE id = v_chain_id;
        END LOOP;
      END IF;

      -- An earlier meeting imported after this one was synced: link the kept fact to the newer
      -- predecessor the model now names. Linking only hides the predecessor; the kept fact keeps
      -- its decisions. A replaced link is handed down (newer predecessor supersedes the older one)
      -- so the older fact never becomes current again.
      SELECT f.* INTO v_link
      FROM public.facts f
      WHERE f.id = (v_item->>'supersedes_fact_id')::uuid
        AND f.owner_id = v_owner
        AND f.source_meeting_id <> p_meeting_id;
      -- Never link to a descendant of the kept fact (a cycle the trigger would reject).
      IF FOUND AND v_link.id IS DISTINCT FROM v_match.supersedes_fact_id AND NOT EXISTS (
        WITH RECURSIVE anc(id, depth) AS (
          SELECT v_link.supersedes_fact_id, 1
          UNION ALL
          SELECT f.supersedes_fact_id, a.depth + 1 FROM public.facts f JOIN anc a ON f.id = a.id WHERE a.depth < 100
        )
        SELECT 1 FROM anc WHERE anc.id = v_match.id
      ) THEN
        IF v_match.supersedes_fact_id IS NULL THEN
          UPDATE public.facts SET supersedes_fact_id = v_link.id WHERE id = v_match.id;
          v_relinked := v_relinked + 1;
        ELSE
          SELECT * INTO v_old FROM public.facts WHERE id = v_match.supersedes_fact_id;
          -- >=: an edited version of the old target shares its time.
          -- A named fact that the current predecessor already replaces is older: keep the link.
          IF v_old.source_meeting_id <> p_meeting_id AND v_link.spoken_at >= v_old.spoken_at AND NOT EXISTS (
            WITH RECURSIVE anc(id, depth) AS (
              SELECT v_old.supersedes_fact_id, 1
              UNION ALL
              SELECT f.supersedes_fact_id, a.depth + 1 FROM public.facts f JOIN anc a ON f.id = a.id WHERE a.depth < 100
            )
            SELECT 1 FROM anc WHERE anc.id = v_link.id
          ) THEN
            IF v_link.supersedes_fact_id IS NULL AND NOT EXISTS (
              SELECT 1 FROM public.facts g
              WHERE g.supersedes_fact_id = v_old.id AND g.id <> v_match.id AND g.owner_id = v_owner
            ) THEN
              UPDATE public.facts SET supersedes_fact_id = v_old.id WHERE id = v_link.id;
            END IF;
            IF EXISTS (
              SELECT 1 FROM public.facts g
              WHERE g.supersedes_fact_id = v_old.id AND g.id <> v_match.id AND g.owner_id = v_owner
            ) THEN
              UPDATE public.facts SET supersedes_fact_id = v_link.id WHERE id = v_match.id;
              v_relinked := v_relinked + 1;
            END IF;
          END IF;
        END IF;
      END IF;

      -- A newly detected company prohibition only tightens access.
      IF v_company AND NOT v_match.company_restriction THEN
        UPDATE public.fact_audience
        SET status = 'restricted', decided_by = 'company', updated_at = now()
        WHERE fact_id = v_match.id AND owner_id = v_owner;
        UPDATE public.facts SET company_restriction = true WHERE id = v_match.id;
      END IF;
      CONTINUE;
    END IF;

    -- Same moment, different words: the utterance was edited. Version it.
    SELECT f.* INTO v_match
    FROM public.facts f
    WHERE f.owner_id = v_owner
      AND f.source_meeting_id = p_meeting_id
      AND NOT (f.id = ANY (v_touched))
      AND NOT EXISTS (SELECT 1 FROM public.facts g WHERE g.supersedes_fact_id = f.id AND g.source_meeting_id = p_meeting_id)
      AND f.spoken_at = COALESCE((v_item->>'spoken_at')::timestamptz, v_meeting.held_at)
      -- A fact whose quote is still extracted is matched by quote, even if its timestamp moved.
      AND NOT EXISTS (
        SELECT 1 FROM jsonb_array_elements(COALESCE(p_facts, '[]'::jsonb)) e
        WHERE public.normalize_quote(e->>'quote') = public.normalize_quote(f.quote)
      )
    -- Several facts at one time (e.g. untimed ones at meeting start): prefer the same AI key as a tie-breaker.
    ORDER BY f.fact_key = v_item->>'fact_key' DESC, f.fact_key
    LIMIT 1;
    v_found := FOUND;

    IF v_found THEN
      v_target := v_match.id;
      v_base_key := v_match.fact_key;
      v_topic := COALESCE(v_match.topic, v_match.fact_key);
      v_versioned := v_versioned + 1;
    ELSE
      -- Only an earlier meeting's fact may be superseded by a new fact.
      SELECT f.id INTO v_target
      FROM public.facts f
      WHERE f.id = (v_item->>'supersedes_fact_id')::uuid
        AND f.owner_id = v_owner
        AND f.source_meeting_id <> p_meeting_id;
      v_base_key := COALESCE(NULLIF(v_item->>'fact_key', ''), 'fact');
      v_topic := v_base_key;
      v_added := v_added + 1;
    END IF;

    v_key := v_base_key;
    v_n := 1;
    WHILE EXISTS (SELECT 1 FROM public.facts WHERE owner_id = v_owner AND fact_key = v_key) LOOP
      v_n := v_n + 1;
      v_key := v_base_key || '_' || v_n;
    END LOOP;

    INSERT INTO public.facts (
      owner_id, fact_key, topic, label, text, source_meeting_id, speaker, spoken_at, quote,
      company_restriction, heard_by, supersedes_fact_id
    ) VALUES (
      v_owner, v_key, v_topic, v_item->>'label', v_item->>'text', p_meeting_id, v_item->>'speaker',
      COALESCE((v_item->>'spoken_at')::timestamptz, v_meeting.held_at), v_quote, v_company, v_meeting.attendee_ids, v_target
    )
    RETURNING id INTO v_new_id;
    v_touched := v_touched || v_new_id;

    INSERT INTO public.fact_audience (
      owner_id, fact_id, recipient_id, status, decided_by, suggested_status, suggestion_reason
    )
    SELECT
      v_owner, v_new_id, p.id,
      CASE WHEN v_company THEN 'restricted' ELSE 'unset' END,
      CASE WHEN v_company THEN 'company' ELSE 'ai_suggested' END,
      s.status, s.reason
    FROM jsonb_to_recordset(COALESCE(v_item->'suggestions', '[]'::jsonb))
      AS s(recipient_id uuid, status text, reason text)
    JOIN public.people p ON p.id = s.recipient_id AND p.owner_id = v_owner;
  END LOOP;

  -- Drop facts whose utterance is gone from the transcript. Company holds are never dropped.
  -- Repeat so that removing a version also removes the older versions it hid, instead of reviving them.
  LOOP
    WITH gone AS (
      DELETE FROM public.facts f
      WHERE f.owner_id = v_owner
        AND f.source_meeting_id = p_meeting_id
        AND NOT (f.id = ANY (v_touched))
        AND NOT public.fact_is_superseded(f.id)
        AND f.company_restriction = false
        AND strpos(public.normalize_quote(v_meeting.raw_transcript), public.normalize_quote(f.quote)) = 0
      RETURNING 1
    )
    SELECT count(*) INTO v_n FROM gone;
    EXIT WHEN v_n = 0;
    v_removed := v_removed + v_n;
  END LOOP;

  UPDATE public.meetings
  SET synced_transcript_sha256 = p_transcript_sha256, needs_reprocess = false
  WHERE id = p_meeting_id;

  -- Current facts follow meeting chronology, not import order: new or edited facts in this meeting
  -- may be superseded by meetings held later, so those are queued to be re-read
  -- (sync_status comes from import.sql).
  IF v_added + v_versioned > 0 THEN
    UPDATE public.meetings
    SET synced_transcript_sha256 = NULL, needs_reprocess = true, sync_status = 'pending', sync_error = NULL
    WHERE owner_id = v_owner
      AND held_at > v_meeting.held_at
      AND (synced_transcript_sha256 IS NOT NULL OR needs_reprocess);
  END IF;

  RETURN jsonb_build_object(
    'status', 'synced', 'kept', v_kept, 'versioned', v_versioned, 'added', v_added, 'removed', v_removed,
    'relinked', v_relinked
  );
END;
$$;

REVOKE EXECUTE ON FUNCTION public.apply_sync(uuid, text, jsonb) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.apply_sync(uuid, text, jsonb) TO authenticated;

-- ----------------------------------------------------------------------------
-- resolve_fact_conflict(p_fact_id, p_other_id, p_replace)
-- Resolves a fact_in_conflict pair. p_replace = true: the fact from the later meeting replaces the
-- other, which is inserted into its supersession chain (the replacement still needs its own
-- sharing approval). p_replace = false: this pair is current together.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.resolve_fact_conflict(p_fact_id uuid, p_other_id uuid, p_replace boolean)
RETURNS void
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_newer public.facts%ROWTYPE;
  v_older public.facts%ROWTYPE;
  v_above public.facts%ROWTYPE;
  v_below public.facts%ROWTYPE;
BEGIN
  -- Same order as the UI: meeting date, then utterance time, then id.
  SELECT f.* INTO v_newer
  FROM public.facts f JOIN public.meetings m ON m.id = f.source_meeting_id
  WHERE f.id IN (p_fact_id, p_other_id) AND f.owner_id = auth.uid()
  ORDER BY m.held_at DESC, f.spoken_at DESC, f.id DESC
  LIMIT 1;
  SELECT f.* INTO v_older
  FROM public.facts f
  WHERE f.id IN (p_fact_id, p_other_id) AND f.id <> v_newer.id AND f.owner_id = auth.uid();
  IF v_newer.id IS NULL OR v_older.id IS NULL THEN
    RAISE EXCEPTION 'Fact not found. Reload the page.' USING ERRCODE = '22023';
  END IF;

  IF NOT p_replace THEN
    UPDATE public.facts SET conflict_cleared_with = array_append(conflict_cleared_with, v_older.id)
    WHERE id = v_newer.id AND NOT (v_older.id = ANY (conflict_cleared_with));
    UPDATE public.facts SET conflict_cleared_with = array_append(conflict_cleared_with, v_newer.id)
    WHERE id = v_older.id AND NOT (v_newer.id = ANY (conflict_cleared_with));
    RETURN;
  END IF;

  -- Insert the older fact into the newer fact's chain, below every version said after it.
  v_above := v_newer;
  LOOP
    v_below := NULL;
    SELECT * INTO v_below FROM public.facts WHERE id = v_above.supersedes_fact_id;
    EXIT WHEN v_below.id IS NULL OR v_below.spoken_at <= v_older.spoken_at;
    v_above := v_below;
  END LOOP;
  -- A link within one meeting means a transcript edit to apply_sync; never create one here.
  IF v_above.source_meeting_id = v_older.source_meeting_id OR v_below.source_meeting_id = v_older.source_meeting_id THEN
    RAISE EXCEPTION 'This item cannot be placed in that history automatically. Mark both as current, or edit a transcript and sync again.'
      USING ERRCODE = '22023';
  END IF;
  IF v_below.id IS NOT NULL AND v_older.supersedes_fact_id IS NOT NULL THEN
    RAISE EXCEPTION 'Both items already replace earlier items. Mark both as current, or edit a transcript and sync again.'
      USING ERRCODE = '22023';
  END IF;
  IF v_below.id IS NOT NULL THEN
    UPDATE public.facts SET supersedes_fact_id = v_below.id WHERE id = v_older.id;
  END IF;
  UPDATE public.facts SET supersedes_fact_id = v_older.id WHERE id = v_above.id;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.resolve_fact_conflict(uuid, uuid, boolean) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.resolve_fact_conflict(uuid, uuid, boolean) TO authenticated;
