import { createClient, FunctionsHttpError } from "@supabase/supabase-js";

export type Workspace = "demo" | "mine";
export const workspace: Workspace = new URLSearchParams(location.search).get("workspace") === "mine" ? "mine" : "demo";

// My workspace keeps its own anonymous session (separate storage key), so it never shares a user
// with the demo; RLS keeps each user's rows apart.
export const supabase = createClient(
  import.meta.env.VITE_SUPABASE_URL,
  import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY,
  workspace === "mine" ? { auth: { storageKey: "parsel-mine" } } : undefined,
);

export type ShareStatus = "cleared" | "restricted" | "unset";

export type Person = { id: string; person_key: string; name: string; role: string; org: string; is_external: boolean };

export type SyncStatus = "pending" | "synced" | "failed";

export type Meeting = {
  id: string;
  meeting_key: string | null;
  source: "demo" | "granola" | "wispr" | "manual";
  sync_status: SyncStatus;
  sync_error: string | null;
  // An earlier meeting was added after this one was synced; it is re-read on the next Sync.
  needs_reprocess: boolean;
  title: string;
  held_at: string;
  attendee_ids: string[];
  raw_transcript: string | null;
};

export type Fact = {
  id: string;
  fact_key: string;
  label: string;
  text: string;
  speaker: string;
  spoken_at: string;
  quote: string;
  company_restriction: boolean;
  source_meeting_id: string;
  supersedes_fact_id: string | null;
  heard_by: string[];
  audience: Record<string, ShareStatus>;
  // A later meeting is waiting to be re-read and may replace this fact; drafts leave it out until then.
  awaiting_resync: boolean;
  // Other current facts on the same topic from other meetings, not yet resolved (public.fact_in_conflict).
  conflicts_with: string[];
};

export type Suggestion = { recipient_id: string; status: ShareStatus; reason: string };

export type Finding = {
  fact_id: string;
  fact_key: string;
  status: "restricted" | "unset";
  company_restriction: boolean;
  matched_text: string | null;
  why: string;
  quote: string;
  speaker: string;
  spoken_at: string;
  meeting_title: string | null;
};

export type CheckResult = { verdict: "block" | "hold" | "pass"; findings: Finding[]; checked_fact_count: number };

export type DraftResult = {
  log_id: string;
  subject: string;
  body: string;
  input_facts: { id: string; fact_key: string; text: string }[];
  total_fact_count: number;
  used_fact_ids: string[];
  preference_fact_ids: string[];
};

export type SyncResult = { status: "synced" | "already_synced"; facts: { id: string; suggestions: Suggestion[] }[] };

export type WorkspaceState = {
  people: Person[];
  recipients: Person[];
  meetings: Meeting[];
  facts: Fact[];
  suggestions: Record<string, Suggestion[]>;
};

export const RECIPIENT_KEYS = ["rachel", "vp"];
export const SYNC_MEETING_KEY = "meeting_2026_12_10_internal";

// Each browser gets its own anonymous user, so visitors never see or change each other's data.
let session: Promise<void> | null = null;

// Shared so concurrent callers (StrictMode runs effects twice in dev) sign in only once.
export function ensureSession(): Promise<void> {
  session ??= startSession().catch((err) => {
    session = null;
    throw err;
  });
  return session;
}

async function startSession(): Promise<void> {
  const { data } = await supabase.auth.getSession();
  if (data.session) return;
  const { error } = await supabase.auth.signInAnonymously();
  if (error) throw new Error(`Could not start a session: ${error.message}`);
}

// withTodaysFacts=false leaves today's meeting un-synced; true loads the prepared (non-AI) result.
export async function resetDemo(withTodaysFacts: boolean): Promise<void> {
  const { error } = await supabase.rpc("seed_demo", { p_include_today_sync: withTodaysFacts });
  if (error) throw new Error(`Reset failed: ${error.message}`);
}

export async function loadState(): Promise<WorkspaceState> {
  const [peopleRes, meetingsRes, factsRes] = await Promise.all([
    supabase.from("people").select("id, person_key, name, role, org, is_external"),
    supabase
      .from("meetings")
      .select("id, meeting_key, source, sync_status, sync_error, needs_reprocess, title, held_at, attendee_ids, raw_transcript")
      .order("held_at"),
    supabase
      .from("facts")
      .select(
        "id, fact_key, label, text, speaker, spoken_at, quote, company_restriction, topic, conflict_cleared_with, source_meeting_id, supersedes_fact_id, heard_by, fact_audience(recipient_id, status, suggested_status, suggestion_reason)",
      )
      .order("spoken_at"),
  ]);
  if (peopleRes.error) throw new Error(`Could not load people: ${peopleRes.error.message}`);
  if (meetingsRes.error) throw new Error(`Could not load meetings: ${meetingsRes.error.message}`);
  if (factsRes.error) throw new Error(`Could not load facts: ${factsRes.error.message}`);

  const meetings: Meeting[] = meetingsRes.data;
  const heldAt = new Map(meetings.map((m) => [m.id, Date.parse(m.held_at)]));
  // Same rule as public.fact_awaits_resync: held before some meeting that waits to be re-read.
  const resyncBefore = Math.max(-Infinity, ...meetings.filter((m) => m.needs_reprocess).map((m) => Date.parse(m.held_at)));
  type AudienceRow = { recipient_id: string; status: ShareStatus; suggested_status: ShareStatus | null; suggestion_reason: string | null };
  const suggestions: Record<string, Suggestion[]> = {};
  const replaced = new Set(factsRes.data.map((f) => f.supersedes_fact_id).filter(Boolean));
  // Same rule as public.fact_in_conflict.
  type TopicRow = { id: string; fact_key: string; topic: string | null; source_meeting_id: string; conflict_cleared_with: string[] };
  const topic = (f: TopicRow) => f.topic ?? f.fact_key;
  const current: TopicRow[] = factsRes.data.filter((f) => !replaced.has(f.id));
  const conflictsWith = (row: TopicRow) =>
    replaced.has(row.id)
      ? []
      : current
          .filter(
            (g) =>
              g.id !== row.id &&
              g.source_meeting_id !== row.source_meeting_id &&
              topic(g) === topic(row) &&
              !g.conflict_cleared_with.includes(row.id) &&
              !row.conflict_cleared_with.includes(g.id),
          )
          .map((g) => g.id);
  const facts: Fact[] = factsRes.data.map(({ fact_audience, ...row }) => {
    const rows = fact_audience as AudienceRow[];
    suggestions[row.id] = rows.flatMap((a) =>
      a.suggested_status ? [{ recipient_id: a.recipient_id, status: a.suggested_status, reason: a.suggestion_reason ?? "" }] : [],
    );
    const { topic: _topic, conflict_cleared_with: _cleared, ...fact } = row;
    return {
      ...fact,
      label: row.label ?? row.text,
      audience: Object.fromEntries(rows.map((a) => [a.recipient_id, a.status])),
      awaiting_resync: (heldAt.get(row.source_meeting_id) ?? Infinity) < resyncBefore,
      conflicts_with: conflictsWith(row),
    };
  });
  const people: Person[] = peopleRes.data;
  const recipients = workspace === "mine" ? byLatestMeeting(people.filter((p) => p.person_key !== "me"), meetings) : RECIPIENT_KEYS.flatMap((key) => people.filter((p) => p.person_key === key));
  return { people, recipients, meetings, facts, suggestions };
}

// People who were in the most recent meeting come first; people without meetings go last.
function byLatestMeeting(people: Person[], meetings: Meeting[]): Person[] {
  const last = (p: Person) => Math.max(0, ...meetings.filter((m) => m.attendee_ids.includes(p.id)).map((m) => Date.parse(m.held_at)));
  return [...people].sort((a, b) => last(b) - last(a));
}

export async function decideShare(factId: string, recipientId: string, status: ShareStatus): Promise<void> {
  const { error } = await supabase
    .from("fact_audience")
    .upsert({ fact_id: factId, recipient_id: recipientId, status, decided_by: "user_confirmed", updated_at: new Date().toISOString() });
  if (error) throw new Error(`Could not save the sharing decision: ${error.message}`);
}

// replace = true: the fact from the later meeting replaces the other. false: both are current.
export async function resolveConflict(factId: string, otherId: string, replace: boolean): Promise<void> {
  const { error } = await supabase.rpc("resolve_fact_conflict", { p_fact_id: factId, p_other_id: otherId, p_replace: replace });
  if (error) throw new Error(`Could not resolve the conflict: ${error.message}`);
}

export async function syncMeeting(meetingId: string): Promise<SyncResult> {
  return callFunction<SyncResult>("sync", { meeting_id: meetingId });
}

// Proposes sharing for a recipient selected for drafting or sharing who was not yet evaluated.
// Proposals only: everything stays unavailable to them until the user approves it.
export async function evaluateRecipient(recipientId: string): Promise<void> {
  await callFunction("suggest", { recipient_id: recipientId });
}

export async function createMe(name: string): Promise<void> {
  const { error } = await supabase.from("people").insert({ person_key: "me", name, role: "", org: "", is_external: false });
  if (error) throw new Error(`Could not save your name: ${error.message}`);
}

export async function hasImportKey(): Promise<boolean> {
  const { count, error } = await supabase.from("import_tokens").select("owner_id", { count: "exact", head: true });
  if (error) throw new Error(`Could not check your import key: ${error.message}`);
  return (count ?? 0) > 0;
}

// Returns the plaintext key once; only its hash is stored. A new key replaces the previous one.
export async function createImportKey(): Promise<string> {
  const { data, error } = await supabase.rpc("create_import_token");
  if (error) throw new Error(`Could not create an import key: ${error.message}`);
  return data as string;
}

export async function setExternal(personId: string, isExternal: boolean): Promise<void> {
  const { error } = await supabase.from("people").update({ is_external: isExternal }).eq("id", personId);
  if (error) throw new Error(`Could not update the person: ${error.message}`);
  // Undecided rows were proposed for the old classification. Removing them marks the person as not
  // evaluated, so the next evaluation proposes again; decisions and company holds stay.
  const { error: clearError } = await supabase
    .from("fact_audience")
    .delete()
    .eq("recipient_id", personId)
    .eq("status", "unset");
  if (clearError) throw new Error(`Could not clear outdated suggestions: ${clearError.message}`);
}

export async function deleteMyData(): Promise<void> {
  const { error } = await supabase.rpc("delete_my_data");
  if (error) throw new Error(`Could not delete your data: ${error.message}`);
}

export async function callFunction<T>(name: "check" | "draft" | "sync" | "suggest", body: Record<string, unknown>): Promise<T> {
  const { data, error } = await supabase.functions.invoke(name, { body });
  if (error) {
    if (error instanceof FunctionsHttpError) {
      const payload = await error.context.json().catch(() => null);
      throw new Error(payload?.error ?? `${name} failed. Try again.`);
    }
    throw new Error(`${name} failed: ${error.message}`);
  }
  return data as T;
}
