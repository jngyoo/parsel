-- ============================================================================
-- Parsel Demo Schema (Supabase / PostgreSQL) — v2
-- 5 tables: people, meetings, facts, fact_audience, draft_logs
-- Note: RLS policies are intentionally omitted and configured separately.
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- 1. people
CREATE TABLE IF NOT EXISTS public.people (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id    uuid NOT NULL DEFAULT auth.uid(),
  person_key  text,
  name        text NOT NULL,
  role        text NOT NULL,
  org         text NOT NULL,
  is_external boolean NOT NULL DEFAULT false,
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS people_owner_id_idx
  ON public.people (owner_id);

CREATE UNIQUE INDEX IF NOT EXISTS people_owner_person_key_uidx
  ON public.people (owner_id, person_key)
  WHERE person_key IS NOT NULL;

-- 2. meetings
CREATE TABLE IF NOT EXISTS public.meetings (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id       uuid NOT NULL DEFAULT auth.uid(),
  meeting_key    text,
  title          text NOT NULL,
  held_at        timestamptz NOT NULL,
  attendee_ids   uuid[] NOT NULL DEFAULT '{}',
  -- Sync(분석) 단계에서만 읽고, 초안 생성 단계에서는 절대 읽지 않음
  -- (Read ONLY during the Sync/fact-extraction step; NEVER read during draft generation)
  raw_transcript text,
  created_at     timestamptz NOT NULL DEFAULT now()
);

-- SHA-256 of the raw_transcript the stored facts were last extracted from; lets Sync skip unchanged input.
ALTER TABLE public.meetings ADD COLUMN IF NOT EXISTS synced_transcript_sha256 text;
-- Set when an earlier meeting gained facts after this one was synced: this meeting must be re-read
-- against that history, and facts from meetings before it stay out of drafts until then.
ALTER TABLE public.meetings ADD COLUMN IF NOT EXISTS needs_reprocess boolean NOT NULL DEFAULT false;

CREATE INDEX IF NOT EXISTS meetings_owner_id_idx
  ON public.meetings (owner_id);

CREATE UNIQUE INDEX IF NOT EXISTS meetings_owner_meeting_key_uidx
  ON public.meetings (owner_id, meeting_key)
  WHERE meeting_key IS NOT NULL;

-- 3. facts
CREATE TABLE IF NOT EXISTS public.facts (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id            uuid NOT NULL DEFAULT auth.uid(),
  fact_key            text,
  text                text NOT NULL,
  source_meeting_id   uuid NOT NULL REFERENCES public.meetings(id) ON DELETE CASCADE,
  speaker             text NOT NULL,
  spoken_at           timestamptz NOT NULL,
  quote               text NOT NULL,
  company_restriction boolean NOT NULL DEFAULT false,
  heard_by            uuid[] NOT NULL DEFAULT '{}',
  created_at          timestamptz NOT NULL DEFAULT now()
);

-- label: a short display name for the fact. supersedes_fact_id: the earlier fact this one replaces
-- (e.g. a new go-live date); the earlier row is kept as history.
ALTER TABLE public.facts ADD COLUMN IF NOT EXISTS label text;
ALTER TABLE public.facts ADD COLUMN IF NOT EXISTS supersedes_fact_id uuid REFERENCES public.facts(id) ON DELETE SET NULL;
-- topic: the AI's fact_key before a uniqueness suffix was added (NULL on older rows: fact_key is used).
-- conflict_cleared_with: facts on the same topic the user confirmed are current alongside this one
-- (see fact_in_conflict).
ALTER TABLE public.facts ADD COLUMN IF NOT EXISTS topic text;
ALTER TABLE public.facts ADD COLUMN IF NOT EXISTS conflict_cleared_with uuid[] NOT NULL DEFAULT '{}';

CREATE INDEX IF NOT EXISTS facts_supersedes_fact_id_idx
  ON public.facts (supersedes_fact_id)
  WHERE supersedes_fact_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS facts_owner_id_idx
  ON public.facts (owner_id);

CREATE INDEX IF NOT EXISTS facts_source_meeting_id_idx
  ON public.facts (source_meeting_id);

CREATE UNIQUE INDEX IF NOT EXISTS facts_owner_fact_key_uidx
  ON public.facts (owner_id, fact_key)
  WHERE fact_key IS NOT NULL;

-- 4. fact_audience
CREATE TABLE IF NOT EXISTS public.fact_audience (
  fact_id      uuid NOT NULL REFERENCES public.facts(id) ON DELETE CASCADE,
  recipient_id uuid NOT NULL REFERENCES public.people(id) ON DELETE CASCADE,
  owner_id     uuid NOT NULL DEFAULT auth.uid(),
  status       text NOT NULL CHECK (status IN ('cleared', 'restricted', 'unset')),
  decided_by   text NOT NULL CHECK (decided_by IN ('ai_suggested', 'user_confirmed', 'company')),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (fact_id, recipient_id)
);

-- The AI's proposal is kept beside the authoritative status/decided_by; it never grants access.
ALTER TABLE public.fact_audience ADD COLUMN IF NOT EXISTS suggested_status text
  CHECK (suggested_status IN ('cleared', 'restricted', 'unset'));
ALTER TABLE public.fact_audience ADD COLUMN IF NOT EXISTS suggestion_reason text;

CREATE INDEX IF NOT EXISTS fact_audience_owner_recipient_status_idx
  ON public.fact_audience (owner_id, recipient_id, status);

-- 5. draft_logs (intentionally empty at seed time)
CREATE TABLE IF NOT EXISTS public.draft_logs (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id       uuid NOT NULL DEFAULT auth.uid(),
  recipient_id   uuid NOT NULL REFERENCES public.people(id) ON DELETE CASCADE,
  input_fact_ids uuid[] NOT NULL DEFAULT '{}',
  draft          text NOT NULL,
  created_at     timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS draft_logs_owner_created_at_idx
  ON public.draft_logs (owner_id, created_at DESC);
