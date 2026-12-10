import { createClient, FunctionsHttpError } from "@supabase/supabase-js";

export const supabase = createClient(
  import.meta.env.VITE_SUPABASE_URL,
  import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY,
);

export type ShareStatus = "cleared" | "restricted" | "unset";

export type Person = { id: string; person_key: string; name: string; role: string; org: string; is_external: boolean };

export type Meeting = {
  id: string;
  meeting_key: string;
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

export type SyncResult = { facts: { id: string; suggestions: Suggestion[] }[] };

export type DemoState = { people: Person[]; recipients: Person[]; meetings: Meeting[]; facts: Fact[] };

export const RECIPIENT_KEYS = ["rachel", "vp"];
export const SYNC_MEETING_KEY = "meeting_2026_12_10_internal";

// Each browser gets its own anonymous user, so visitors never see or change each other's data.
export async function ensureSession(): Promise<void> {
  const { data } = await supabase.auth.getSession();
  if (data.session) return;
  const { error } = await supabase.auth.signInAnonymously();
  if (error) throw new Error(`Could not start a demo session: ${error.message}`);
}

// withTodaysFacts=false leaves today's meeting un-synced; true loads the prepared (non-AI) result.
export async function resetDemo(withTodaysFacts: boolean): Promise<void> {
  const { error } = await supabase.rpc("seed_demo", { p_include_today_sync: withTodaysFacts });
  if (error) throw new Error(`Reset failed: ${error.message}`);
}

export async function loadDemoState(): Promise<DemoState> {
  const [peopleRes, meetingsRes, factsRes] = await Promise.all([
    supabase.from("people").select("id, person_key, name, role, org, is_external"),
    supabase.from("meetings").select("id, meeting_key, title, held_at, attendee_ids, raw_transcript").order("held_at"),
    supabase
      .from("facts")
      .select(
        "id, fact_key, label, text, speaker, spoken_at, quote, company_restriction, source_meeting_id, supersedes_fact_id, heard_by, fact_audience(recipient_id, status)",
      )
      .order("spoken_at"),
  ]);
  if (peopleRes.error) throw new Error(`Could not load people: ${peopleRes.error.message}`);
  if (meetingsRes.error) throw new Error(`Could not load meetings: ${meetingsRes.error.message}`);
  if (factsRes.error) throw new Error(`Could not load facts: ${factsRes.error.message}`);

  const facts: Fact[] = factsRes.data.map(({ fact_audience, ...row }) => ({
    ...row,
    label: row.label ?? row.text,
    audience: Object.fromEntries(
      (fact_audience as { recipient_id: string; status: ShareStatus }[]).map((a) => [a.recipient_id, a.status]),
    ),
  }));
  const recipients = RECIPIENT_KEYS.flatMap((key) => peopleRes.data.filter((p) => p.person_key === key));
  return { people: peopleRes.data, recipients, meetings: meetingsRes.data, facts };
}

export async function decideShare(factId: string, recipientId: string, status: ShareStatus): Promise<void> {
  const { error } = await supabase
    .from("fact_audience")
    .update({ status, decided_by: "user_confirmed", updated_at: new Date().toISOString() })
    .eq("fact_id", factId)
    .eq("recipient_id", recipientId);
  if (error) throw new Error(`Could not save the sharing decision: ${error.message}`);
}

export async function callFunction<T>(name: "check" | "draft" | "sync", body: Record<string, unknown>): Promise<T> {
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
