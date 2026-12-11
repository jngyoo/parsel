-- ============================================================================
-- Parsel "My workspace": imported meetings and import keys. Idempotent.
-- Apply after schema.sql, seed_demo.sql, rls.sql and functions.sql.
-- ============================================================================

ALTER TABLE public.meetings ADD COLUMN IF NOT EXISTS source text NOT NULL DEFAULT 'demo';
ALTER TABLE public.meetings ADD COLUMN IF NOT EXISTS external_id text;
ALTER TABLE public.meetings ADD COLUMN IF NOT EXISTS sync_status text NOT NULL DEFAULT 'pending';
ALTER TABLE public.meetings ADD COLUMN IF NOT EXISTS sync_error text;
-- Meetings synced before this column existed.
UPDATE public.meetings SET sync_status = 'synced'
WHERE sync_status = 'pending' AND synced_transcript_sha256 IS NOT NULL AND NOT needs_reprocess;

-- People the user picked for drafting or sharing. Sync proposes sharing for them and for the
-- meeting's attendees only; anyone else is evaluated when selected. Never grants access by itself.
ALTER TABLE public.people ADD COLUMN IF NOT EXISTS share_target boolean NOT NULL DEFAULT false;

ALTER TABLE public.meetings DROP CONSTRAINT IF EXISTS meetings_source_check;
ALTER TABLE public.meetings ADD CONSTRAINT meetings_source_check CHECK (source IN ('demo', 'granola', 'wispr', 'manual'));
ALTER TABLE public.meetings DROP CONSTRAINT IF EXISTS meetings_sync_status_check;
ALTER TABLE public.meetings ADD CONSTRAINT meetings_sync_status_check CHECK (sync_status IN ('pending', 'synced', 'failed'));

CREATE UNIQUE INDEX IF NOT EXISTS meetings_owner_source_external_id_uidx
  ON public.meetings (owner_id, source, external_id)
  WHERE external_id IS NOT NULL;

-- One import key per owner. Only its SHA-256 is stored; the plaintext is returned once.
CREATE TABLE IF NOT EXISTS public.import_tokens (
  owner_id   uuid PRIMARY KEY DEFAULT auth.uid(),
  token_hash text NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.import_tokens ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.import_tokens FROM anon, public, authenticated;
GRANT SELECT ON TABLE public.import_tokens TO authenticated;

DROP POLICY IF EXISTS import_tokens_owner_select ON public.import_tokens;
CREATE POLICY import_tokens_owner_select ON public.import_tokens
  FOR SELECT TO authenticated
  USING (owner_id = auth.uid());

CREATE OR REPLACE FUNCTION public.create_import_token()
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_owner uuid := auth.uid();
  v_token text;
BEGIN
  IF v_owner IS NULL THEN
    RAISE EXCEPTION 'Sign-in required. Reload the page.' USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.people WHERE owner_id = v_owner AND person_key = 'me') THEN
    RAISE EXCEPTION 'Enter your name before creating an import key.' USING ERRCODE = '22023';
  END IF;

  -- Waits for in-flight imports that used the old key.
  PERFORM pg_advisory_xact_lock(hashtext('import_meeting:' || v_owner::text));
  v_token := 'prsl_' || encode(gen_random_bytes(24), 'hex');
  INSERT INTO public.import_tokens (owner_id, token_hash)
  VALUES (v_owner, encode(sha256(convert_to(v_token, 'UTF8')), 'hex'))
  ON CONFLICT (owner_id) DO UPDATE SET token_hash = EXCLUDED.token_hash, created_at = now();
  RETURN v_token;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.create_import_token() FROM public, anon;
GRANT EXECUTE ON FUNCTION public.create_import_token() TO authenticated;

-- Called by scripts/import-meeting.mjs with the publishable key: the import key alone decides the owner.
CREATE OR REPLACE FUNCTION public.import_meeting(
  p_token text, p_source text, p_external_id text, p_title text,
  p_held_at timestamptz, p_attendees text[], p_transcript text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_owner      uuid;
  v_name       text;
  v_person     uuid;
  v_attendees  uuid[] := '{}';
  v_meeting_id uuid;
BEGIN
  SELECT owner_id INTO v_owner
  FROM public.import_tokens
  WHERE token_hash = encode(sha256(convert_to(COALESCE(p_token, ''), 'UTF8')), 'hex');
  IF v_owner IS NULL THEN
    RAISE EXCEPTION 'Import key not recognized. Create a new key in My workspace and save it to ~/.parsel/import-token.'
      USING ERRCODE = '28000';
  END IF;

  IF p_source IS NULL OR p_source NOT IN ('granola', 'wispr', 'manual') THEN
    RAISE EXCEPTION 'source must be "granola", "wispr" or "manual".' USING ERRCODE = '22023';
  END IF;
  IF btrim(COALESCE(p_external_id, '')) = '' OR btrim(COALESCE(p_title, '')) = '' THEN
    RAISE EXCEPTION 'external_id and title must not be empty.' USING ERRCODE = '22023';
  END IF;
  IF p_held_at IS NULL THEN
    RAISE EXCEPTION 'held_at is required.' USING ERRCODE = '22023';
  END IF;
  IF length(COALESCE(p_transcript, '')) NOT BETWEEN 1 AND 300000 THEN
    RAISE EXCEPTION 'transcript must be 1 to 300000 characters.' USING ERRCODE = '22023';
  END IF;

  -- Serialize imports per owner so a retried import cannot create duplicate people or meetings.
  -- Key rotation and delete_my_data take the same lock, so recheck the key once it is held.
  PERFORM pg_advisory_xact_lock(hashtext('import_meeting:' || v_owner::text));
  IF NOT EXISTS (
    SELECT 1 FROM public.import_tokens
    WHERE owner_id = v_owner AND token_hash = encode(sha256(convert_to(p_token, 'UTF8')), 'hex')
  ) THEN
    RAISE EXCEPTION 'Import key not recognized. Create a new key in My workspace and save it to ~/.parsel/import-token.'
      USING ERRCODE = '28000';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.meetings
    WHERE owner_id = v_owner AND source = p_source AND external_id = p_external_id
  ) THEN
    RETURN jsonb_build_object('status', 'already_imported');
  END IF;

  FOREACH v_name IN ARRAY COALESCE(p_attendees, '{}') LOOP
    v_name := btrim(v_name);
    CONTINUE WHEN v_name = '';
    SELECT id INTO v_person
    FROM public.people
    WHERE owner_id = v_owner AND lower(name) = lower(v_name)
    ORDER BY created_at
    LIMIT 1;
    IF v_person IS NULL THEN
      INSERT INTO public.people (owner_id, name, role, org, is_external)
      VALUES (v_owner, v_name, '', '', true)
      RETURNING id INTO v_person;
    END IF;
    IF NOT v_person = ANY (v_attendees) THEN
      v_attendees := v_attendees || v_person;
    END IF;
  END LOOP;

  INSERT INTO public.meetings (owner_id, source, external_id, title, held_at, attendee_ids, raw_transcript, sync_status)
  VALUES (v_owner, p_source, p_external_id, btrim(p_title), p_held_at, v_attendees, p_transcript, 'pending')
  RETURNING id INTO v_meeting_id;

  RETURN jsonb_build_object('status', 'imported', 'meeting_id', v_meeting_id);
END;
$$;

REVOKE EXECUTE ON FUNCTION public.import_meeting(text, text, text, text, timestamptz, text[], text) FROM public;
GRANT EXECUTE ON FUNCTION public.import_meeting(text, text, text, text, timestamptz, text[], text) TO anon, authenticated;

-- "Delete all my data" in My workspace: removes every row the caller owns, including the import key.
CREATE OR REPLACE FUNCTION public.delete_my_data()
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_owner uuid := auth.uid();
BEGIN
  IF v_owner IS NULL THEN
    RAISE EXCEPTION 'Sign-in required. Reload the page.' USING ERRCODE = '42501';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtext('import_meeting:' || v_owner::text));
  DELETE FROM public.draft_logs    WHERE owner_id = v_owner;
  DELETE FROM public.fact_audience WHERE owner_id = v_owner;
  DELETE FROM public.facts         WHERE owner_id = v_owner;
  DELETE FROM public.meetings      WHERE owner_id = v_owner;
  DELETE FROM public.people        WHERE owner_id = v_owner;
  DELETE FROM public.import_tokens WHERE owner_id = v_owner;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.delete_my_data() FROM public, anon;
GRANT EXECUTE ON FUNCTION public.delete_my_data() TO authenticated;
