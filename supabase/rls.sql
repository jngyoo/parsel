-- ============================================================================
-- Parsel Row Level Security (RLS) & Company Restriction Guards (v2 Schema)
--
-- Philosophy: "While drafting an email, see the database through the recipient's eyes."
--   - Base PERMISSIVE policies enforce sender ownership (owner_id = auth.uid()).
--   - RESTRICTIVE policies narrow visibility when session GUC `app.recipient` is set:
--       1) `facts`: only rows cleared for `app.recipient`, `company_restriction = false`,
--          and not superseded by a newer fact (whatever the replacement's status).
--       2) `meetings`: 0 rows (structurally blocks reading `raw_transcript` during drafting).
--   - `anon` has zero access to any table.
--   - Triggers protect company-restricted rows from being modified or cleared by users,
--     while allowing `seed_demo()` (SECURITY DEFINER) to DELETE and re-INSERT cleanly.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. Revoke all table privileges from anon; ensure authenticated has table DML
-- ----------------------------------------------------------------------------
REVOKE ALL ON TABLE
  public.people,
  public.meetings,
  public.facts,
  public.fact_audience,
  public.draft_logs
FROM anon, public;

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
  public.people,
  public.meetings,
  public.facts,
  public.fact_audience,
  public.draft_logs
TO authenticated;

-- ----------------------------------------------------------------------------
-- 2. Enable RLS on all 5 tables
-- ----------------------------------------------------------------------------
ALTER TABLE public.people        ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.meetings      ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.facts         ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.fact_audience ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.draft_logs    ENABLE ROW LEVEL SECURITY;

-- ----------------------------------------------------------------------------
-- 3. Base PERMISSIVE policies: authenticated users can access only their own rows
-- ----------------------------------------------------------------------------

-- 3a. people
DROP POLICY IF EXISTS people_owner_select ON public.people;
DROP POLICY IF EXISTS people_owner_insert ON public.people;
DROP POLICY IF EXISTS people_owner_update ON public.people;
DROP POLICY IF EXISTS people_owner_delete ON public.people;

CREATE POLICY people_owner_select ON public.people
  FOR SELECT TO authenticated
  USING (owner_id = auth.uid());

CREATE POLICY people_owner_insert ON public.people
  FOR INSERT TO authenticated
  WITH CHECK (owner_id = auth.uid());

CREATE POLICY people_owner_update ON public.people
  FOR UPDATE TO authenticated
  USING (owner_id = auth.uid())
  WITH CHECK (owner_id = auth.uid());

CREATE POLICY people_owner_delete ON public.people
  FOR DELETE TO authenticated
  USING (owner_id = auth.uid());

-- 3b. meetings
DROP POLICY IF EXISTS meetings_owner_select ON public.meetings;
DROP POLICY IF EXISTS meetings_owner_insert ON public.meetings;
DROP POLICY IF EXISTS meetings_owner_update ON public.meetings;
DROP POLICY IF EXISTS meetings_owner_delete ON public.meetings;

CREATE POLICY meetings_owner_select ON public.meetings
  FOR SELECT TO authenticated
  USING (owner_id = auth.uid());

CREATE POLICY meetings_owner_insert ON public.meetings
  FOR INSERT TO authenticated
  WITH CHECK (owner_id = auth.uid());

CREATE POLICY meetings_owner_update ON public.meetings
  FOR UPDATE TO authenticated
  USING (owner_id = auth.uid())
  WITH CHECK (owner_id = auth.uid());

CREATE POLICY meetings_owner_delete ON public.meetings
  FOR DELETE TO authenticated
  USING (owner_id = auth.uid());

-- 3c. facts
DROP POLICY IF EXISTS facts_owner_select ON public.facts;
DROP POLICY IF EXISTS facts_owner_insert ON public.facts;
DROP POLICY IF EXISTS facts_owner_update ON public.facts;
DROP POLICY IF EXISTS facts_owner_delete ON public.facts;

CREATE POLICY facts_owner_select ON public.facts
  FOR SELECT TO authenticated
  USING (owner_id = auth.uid());

CREATE POLICY facts_owner_insert ON public.facts
  FOR INSERT TO authenticated
  WITH CHECK (owner_id = auth.uid());

CREATE POLICY facts_owner_update ON public.facts
  FOR UPDATE TO authenticated
  USING (owner_id = auth.uid())
  WITH CHECK (owner_id = auth.uid());

CREATE POLICY facts_owner_delete ON public.facts
  FOR DELETE TO authenticated
  USING (owner_id = auth.uid());

-- 3d. fact_audience
DROP POLICY IF EXISTS fact_audience_owner_select ON public.fact_audience;
DROP POLICY IF EXISTS fact_audience_owner_insert ON public.fact_audience;
DROP POLICY IF EXISTS fact_audience_owner_update ON public.fact_audience;
DROP POLICY IF EXISTS fact_audience_owner_delete ON public.fact_audience;

CREATE POLICY fact_audience_owner_select ON public.fact_audience
  FOR SELECT TO authenticated
  USING (owner_id = auth.uid());

CREATE POLICY fact_audience_owner_insert ON public.fact_audience
  FOR INSERT TO authenticated
  WITH CHECK (owner_id = auth.uid());

CREATE POLICY fact_audience_owner_update ON public.fact_audience
  FOR UPDATE TO authenticated
  USING (owner_id = auth.uid())
  WITH CHECK (owner_id = auth.uid());

CREATE POLICY fact_audience_owner_delete ON public.fact_audience
  FOR DELETE TO authenticated
  USING (owner_id = auth.uid());

-- 3e. draft_logs
DROP POLICY IF EXISTS draft_logs_owner_select ON public.draft_logs;
DROP POLICY IF EXISTS draft_logs_owner_insert ON public.draft_logs;
DROP POLICY IF EXISTS draft_logs_owner_update ON public.draft_logs;
DROP POLICY IF EXISTS draft_logs_owner_delete ON public.draft_logs;

CREATE POLICY draft_logs_owner_select ON public.draft_logs
  FOR SELECT TO authenticated
  USING (owner_id = auth.uid());

CREATE POLICY draft_logs_owner_insert ON public.draft_logs
  FOR INSERT TO authenticated
  WITH CHECK (owner_id = auth.uid());

CREATE POLICY draft_logs_owner_update ON public.draft_logs
  FOR UPDATE TO authenticated
  USING (owner_id = auth.uid())
  WITH CHECK (owner_id = auth.uid());

CREATE POLICY draft_logs_owner_delete ON public.draft_logs
  FOR DELETE TO authenticated
  USING (owner_id = auth.uid());

-- ----------------------------------------------------------------------------
-- 4. RESTRICTIVE policies: Recipient-Scoped Drafting Boundary
--    Applied in ADDITION (AND) to sender ownership whenever `app.recipient` is set.
-- ----------------------------------------------------------------------------

-- 4a. facts: When `app.recipient` is set, only facts cleared for that recipient,
--     not under company_restriction, and not superseded are visible. A superseded fact
--     stays hidden even when its replacement is not cleared: drafting must not fall back
--     to an outdated value, and supersession never grants access to the replacement.

-- SECURITY DEFINER only to avoid policy recursion on `facts`; it answers for the caller's rows only.
CREATE OR REPLACE FUNCTION public.fact_is_superseded(p_fact_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.facts g
    WHERE g.supersedes_fact_id = p_fact_id
      AND g.owner_id = auth.uid()
  );
$$;

REVOKE EXECUTE ON FUNCTION public.fact_is_superseded(uuid) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.fact_is_superseded(uuid) TO authenticated;

-- A later meeting waiting to be re-read may supersede this fact (an earlier meeting was imported
-- after it was synced), so the fact stays out of drafts until that re-sync finishes.
CREATE OR REPLACE FUNCTION public.fact_awaits_resync(p_fact_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.facts f
    JOIN public.meetings m ON m.id = f.source_meeting_id
    JOIN public.meetings later
      ON later.owner_id = m.owner_id AND later.needs_reprocess AND later.held_at > m.held_at
    WHERE f.id = p_fact_id
      AND f.owner_id = auth.uid()
  );
$$;

REVOKE EXECUTE ON FUNCTION public.fact_awaits_resync(uuid) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.fact_awaits_resync(uuid) TO authenticated;

-- The AI's topic key without the numeric suffix added for uniqueness ("launch_date_2" -> "launch_date").
CREATE OR REPLACE FUNCTION public.fact_topic(p_fact_key text)
RETURNS text
LANGUAGE sql
IMMUTABLE
AS $$ SELECT regexp_replace(p_fact_key, '_[0-9]+$', '') $$;

-- Unresolved conflict: another current fact on the same topic from a different meeting, not linked
-- by supersession (e.g. two launch dates). Both stay out of drafts until the user says which one
-- replaces the other, or that both are current. Sharing approvals do not resolve it.
CREATE OR REPLACE FUNCTION public.fact_in_conflict(p_fact_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.facts f
    JOIN public.facts g
      ON g.owner_id = f.owner_id
     AND g.id <> f.id
     AND g.source_meeting_id <> f.source_meeting_id
     AND public.fact_topic(g.fact_key) = public.fact_topic(f.fact_key)
    WHERE f.id = p_fact_id
      AND f.owner_id = auth.uid()
      AND NOT (f.conflict_reviewed AND g.conflict_reviewed)
      AND NOT public.fact_is_superseded(f.id)
      AND NOT public.fact_is_superseded(g.id)
  );
$$;

REVOKE EXECUTE ON FUNCTION public.fact_in_conflict(uuid) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.fact_in_conflict(uuid) TO authenticated;

DROP POLICY IF EXISTS facts_recipient_scope_restrictive ON public.facts;

CREATE POLICY facts_recipient_scope_restrictive
  ON public.facts
  AS RESTRICTIVE
  FOR SELECT
  TO authenticated
  USING (
    NULLIF(current_setting('app.recipient', true), '') IS NULL
    OR (
      company_restriction = false
      AND NOT public.fact_is_superseded(facts.id)
      AND NOT public.fact_awaits_resync(facts.id)
      AND NOT public.fact_in_conflict(facts.id)
      AND EXISTS (
        SELECT 1
        FROM public.fact_audience fa
        WHERE fa.fact_id = facts.id
          AND fa.owner_id = auth.uid()
          AND fa.recipient_id = NULLIF(current_setting('app.recipient', true), '')::uuid
          AND fa.status = 'cleared'
      )
    )
  );

-- 4b. meetings: When `app.recipient` is set, NO rows are visible so the drafting
--     AI is structurally blocked from reading `meetings.raw_transcript`.
DROP POLICY IF EXISTS meetings_block_during_draft_restrictive ON public.meetings;

CREATE POLICY meetings_block_during_draft_restrictive
  ON public.meetings
  AS RESTRICTIVE
  FOR SELECT
  TO authenticated
  USING (
    NULLIF(current_setting('app.recipient', true), '') IS NULL
  );

-- ----------------------------------------------------------------------------
-- 5. Company Restriction Protection Triggers
--    - Blocks changing status (or decided_by) on any company-restricted fact_audience row.
--    - Blocks inserting a non-restricted status for a company_restriction = true fact.
--    - Blocks removing company_restriction = true on public.facts.
--    - Does NOT block DELETE or valid ('restricted', 'company') INSERTs used by seed_demo().
-- ----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.protect_company_restriction_audience()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_fact_company_restricted boolean := false;
BEGIN
  SELECT f.company_restriction
    INTO v_fact_company_restricted
    FROM public.facts f
   WHERE f.id = NEW.fact_id;

  IF TG_OP = 'UPDATE' THEN
    IF OLD.decided_by = 'company' OR COALESCE(v_fact_company_restricted, false) = true THEN
      IF NEW.status IS DISTINCT FROM OLD.status
         OR NEW.decided_by IS DISTINCT FROM OLD.decided_by
         OR NEW.status <> 'restricted'
         OR NEW.decided_by <> 'company'
      THEN
        RAISE EXCEPTION 'Company-restricted facts cannot be cleared or modified by individual users (fact_id=%).', NEW.fact_id
          USING ERRCODE = '42501';
      END IF;
    END IF;
  ELSIF TG_OP = 'INSERT' THEN
    IF COALESCE(v_fact_company_restricted, false) = true OR NEW.decided_by = 'company' THEN
      IF NEW.status <> 'restricted' OR NEW.decided_by <> 'company' THEN
        RAISE EXCEPTION 'Company-restricted facts must remain restricted with decided_by=''company'' (fact_id=%).', NEW.fact_id
          USING ERRCODE = '42501';
      END IF;
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_protect_company_restriction_audience ON public.fact_audience;

CREATE TRIGGER trg_protect_company_restriction_audience
  BEFORE INSERT OR UPDATE ON public.fact_audience
  FOR EACH ROW
  EXECUTE FUNCTION public.protect_company_restriction_audience();

-- Also prevent individual users from clearing the company_restriction flag on facts directly
CREATE OR REPLACE FUNCTION public.protect_company_restriction_fact()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF OLD.company_restriction = true AND NEW.company_restriction IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'Company restriction on fact % cannot be removed by individual users.', OLD.id
      USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_protect_company_restriction_fact ON public.facts;

CREATE TRIGGER trg_protect_company_restriction_fact
  BEFORE UPDATE ON public.facts
  FOR EACH ROW
  EXECUTE FUNCTION public.protect_company_restriction_fact();

-- ----------------------------------------------------------------------------
-- 6. Supersession integrity
--    A link must point to an earlier-or-same-time fact of the same owner and must not
--    form a cycle. Runs as the caller, so another owner's fact is simply not found.
-- ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.validate_fact_supersession()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_target public.facts%ROWTYPE;
  v_cursor uuid;
  v_steps  int := 0;
BEGIN
  IF NEW.supersedes_fact_id IS NULL THEN
    RETURN NEW;
  END IF;

  IF NEW.supersedes_fact_id = NEW.id THEN
    RAISE EXCEPTION 'Fact % cannot supersede itself.', NEW.id USING ERRCODE = '23514';
  END IF;

  SELECT * INTO v_target FROM public.facts WHERE id = NEW.supersedes_fact_id;
  IF NOT FOUND OR v_target.owner_id <> NEW.owner_id THEN
    RAISE EXCEPTION 'Superseded fact % does not exist for this owner.', NEW.supersedes_fact_id
      USING ERRCODE = '23514';
  END IF;

  IF v_target.spoken_at > NEW.spoken_at THEN
    RAISE EXCEPTION 'Fact % cannot supersede the later fact %.', NEW.id, v_target.id USING ERRCODE = '23514';
  END IF;

  v_cursor := v_target.supersedes_fact_id;
  WHILE v_cursor IS NOT NULL LOOP
    v_steps := v_steps + 1;
    IF v_cursor = NEW.id OR v_steps > 100 THEN
      RAISE EXCEPTION 'Supersession of % by % would create a cycle.', NEW.supersedes_fact_id, NEW.id
        USING ERRCODE = '23514';
    END IF;
    SELECT supersedes_fact_id INTO v_cursor FROM public.facts WHERE id = v_cursor;
  END LOOP;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_validate_fact_supersession ON public.facts;

CREATE TRIGGER trg_validate_fact_supersession
  BEFORE INSERT OR UPDATE OF supersedes_fact_id, owner_id, spoken_at ON public.facts
  FOR EACH ROW
  EXECUTE FUNCTION public.validate_fact_supersession();
