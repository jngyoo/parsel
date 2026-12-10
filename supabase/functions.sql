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
