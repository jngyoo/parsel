import { createClient, FunctionsHttpError } from "@supabase/supabase-js";

export const supabase = createClient(
  import.meta.env.VITE_SUPABASE_URL,
  import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY,
);

export type ShareStatus = "cleared" | "restricted" | "unset";

export type Recipient = { id: string; person_key: string; name: string; role: string; org: string; is_external: boolean };

export type Fact = {
  id: string;
  fact_key: string;
  text: string;
  speaker: string;
  spoken_at: string;
  quote: string;
  company_restriction: boolean;
  meeting_title: string;
  audience: Record<string, { status: ShareStatus; decided_by: string }>;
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
};

export type SyncResult = {
  facts: { id: string; suggestions: Suggestion[] }[];
  ignored: { timestamp: string | null; quote: string; reason: string }[];
};

export type DemoState = {
  recipients: Recipient[];
  facts: Fact[];
  clearedCount: Record<string, number>;
};

const DEMO_RECIPIENT_KEYS = ["rachel", "vp"];

// Each browser gets its own anonymous user, so visitors never see or change each other's data.
export async function ensureSession(): Promise<void> {
  const { data } = await supabase.auth.getSession();
  if (data.session) return;
  const { error } = await supabase.auth.signInAnonymously();
  if (error) throw new Error(`Could not start a demo session: ${error.message}`);
}

export async function resetDemo(prepared: boolean): Promise<void> {
  const { error } = await supabase.rpc("seed_demo", { p_include_today_sync: prepared });
  if (error) throw new Error(`Reset failed: ${error.message}`);
}

export async function loadDemoState(): Promise<DemoState> {
  const [peopleRes, factsRes] = await Promise.all([
    supabase.from("people").select("id, person_key, name, role, org, is_external"),
    supabase
      .from("facts")
      .select("id, fact_key, text, speaker, spoken_at, quote, company_restriction, meetings(title), fact_audience(recipient_id, status, decided_by)")
      .order("spoken_at"),
  ]);
  if (peopleRes.error) throw new Error(`Could not load people: ${peopleRes.error.message}`);
  if (factsRes.error) throw new Error(`Could not load facts: ${factsRes.error.message}`);

  const recipients = DEMO_RECIPIENT_KEYS.flatMap((key) => peopleRes.data.filter((p) => p.person_key === key));
  const facts: Fact[] = factsRes.data.map((row) => ({
    id: row.id,
    fact_key: row.fact_key,
    text: row.text,
    speaker: row.speaker,
    spoken_at: row.spoken_at,
    quote: row.quote,
    company_restriction: row.company_restriction,
    meeting_title: (row.meetings as unknown as { title: string } | null)?.title ?? "",
    audience: Object.fromEntries(
      (row.fact_audience as { recipient_id: string; status: ShareStatus; decided_by: string }[]).map((a) => [
        a.recipient_id,
        { status: a.status, decided_by: a.decided_by },
      ]),
    ),
  }));

  // Counts come from the same RLS-scoped function the drafting step uses, not from client-side filtering.
  const counts = await Promise.all(
    recipients.map(async (r) => {
      const { data, error } = await supabase.rpc("cleared_facts_for", { p_recipient: r.id });
      if (error) throw new Error(`Could not count cleared facts: ${error.message}`);
      return [r.id, data.length] as const;
    }),
  );

  return { recipients, facts, clearedCount: Object.fromEntries(counts) };
}

export async function confirmShare(factId: string, recipientId: string, status: ShareStatus): Promise<void> {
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
