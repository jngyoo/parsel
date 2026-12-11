import type { SupabaseClient } from "npm:@supabase/supabase-js@2";
import { generateJson } from "./ai.ts";

// Recipients per model request. Output grows with facts x recipients, so contact growth adds
// requests instead of making one request's output larger.
export const RECIPIENT_BATCH = 4;

export type Audience = { person_key: string; status: "cleared" | "restricted" | "unset"; reason: string };
export type IngestFact = {
  fact_key: string;
  label: string;
  supersedes_fact_key: string | null;
  text: string;
  speaker_label: string;
  speaker_name: string | null;
  timestamp: string | null;
  quote: string;
  company_restriction: boolean;
  audience: Audience[];
};
export type IngestOutput = {
  speaker_map: { label: string; name: string | null; evidence: string }[];
  facts: IngestFact[];
  ignored: { timestamp: string | null; quote: string; reason: string }[];
};

const nullableString = { anyOf: [{ type: "string" }, { type: "null" }] };
export const INGEST_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["speaker_map", "facts", "ignored"],
  properties: {
    speaker_map: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["label", "name", "evidence"],
        properties: { label: { type: "string" }, name: nullableString, evidence: { type: "string" } },
      },
    },
    facts: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["fact_key", "label", "supersedes_fact_key", "text", "speaker_label", "speaker_name", "timestamp", "quote", "company_restriction", "audience"],
        properties: {
          fact_key: { type: "string" },
          label: { type: "string" },
          supersedes_fact_key: nullableString,
          text: { type: "string" },
          speaker_label: { type: "string" },
          speaker_name: nullableString,
          timestamp: nullableString,
          quote: { type: "string" },
          company_restriction: { type: "boolean" },
          audience: {
            type: "array",
            items: {
              type: "object",
              additionalProperties: false,
              required: ["person_key", "status", "reason"],
              properties: {
                person_key: { type: "string" },
                status: { type: "string", enum: ["cleared", "restricted", "unset"] },
                reason: { type: "string" },
              },
            },
          },
        },
      },
    },
    ignored: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["timestamp", "quote", "reason"],
        properties: { timestamp: nullableString, quote: { type: "string" }, reason: { type: "string" } },
      },
    },
  },
};

export type Person = { id: string; person_key: string; name: string; role: string; org: string; is_external: boolean };
export type MeetingRow = {
  id: string;
  source: string;
  held_at: string;
  attendee_ids: string[];
  raw_transcript: string | null;
  synced_transcript_sha256: string | null;
};

// Recipients are keyed by database id (imported people have no person_key); the prompt's
// person_key field carries that id.
export function extract(meeting: MeetingRow, people: Person[], recipients: Person[], earlierFacts: { fact_key: string; label: string; text: string }[]) {
  return generateJson<IngestOutput>(
    "ingest",
    {
      transcript: meeting.raw_transcript,
      attendees: people.filter((p) => meeting.attendee_ids.includes(p.id)).map((p) => p.name),
      recipients: recipients.map(({ id, name, role, org, is_external }) => ({ person_key: id, name, role, org, is_external })),
      earlier_facts: earlierFacts,
    },
    INGEST_SCHEMA,
    "medium",
  );
}

// Same normalization as public.normalize_quote, so facts are matched by source utterance.
export const normalizeQuote = (text: string) => text.replace(/\s+/g, " ").trim().toLowerCase();

// Proposes sharing for recipients who have no row yet on this meeting's current facts, in batches of
// RECIPIENT_BATCH. Rows are created as 'unset/ai_suggested' (company holds as 'restricted/company')
// with the proposal in suggested_status only, so nothing becomes shareable without the user. Existing
// rows, including user decisions, are never touched. A fact the model no longer extracts still gets
// a row, without a proposal, so the recipient counts as evaluated. Returns the number of rows created.
export async function evaluateRecipients(db: SupabaseClient, meeting: MeetingRow, people: Person[], recipients: Person[]) {
  if (!meeting.raw_transcript || recipients.length === 0) return 0;
  const { data: facts, error } = await db
    .from("facts")
    .select("id, quote, company_restriction, fact_audience(recipient_id)")
    .eq("source_meeting_id", meeting.id);
  if (error) throw error;
  const { data: replacements, error: replacementsError } = await db
    .from("facts")
    .select("supersedes_fact_id")
    .in("supersedes_fact_id", facts.map((f) => f.id));
  if (replacementsError) throw replacementsError;
  const superseded = new Set(replacements.map((f) => f.supersedes_fact_id));
  const current = facts.filter((f) => !superseded.has(f.id));
  const missing = (r: Person) =>
    current.filter((f) => !(f.fact_audience as { recipient_id: string }[]).some((a) => a.recipient_id === r.id));

  type Row = { fact_id: string; recipient_id: string; status: string; decided_by: string; suggested_status: string | null; suggestion_reason: string | null };
  const rows: Row[] = [];
  for (const r of recipients) {
    for (const f of missing(r).filter((f) => f.company_restriction)) {
      rows.push({ fact_id: f.id, recipient_id: r.id, status: "restricted", decided_by: "company", suggested_status: null, suggestion_reason: null });
    }
  }
  const pending = recipients.filter((r) => missing(r).some((f) => !f.company_restriction));
  for (let i = 0; i < pending.length; i += RECIPIENT_BATCH) {
    const batch = pending.slice(i, i + RECIPIENT_BATCH);
    const result = await extract(meeting, people, batch, []);
    for (const r of batch) {
      for (const f of missing(r).filter((f) => !f.company_restriction)) {
        // Several facts from one utterance (saved or extracted) cannot be told apart: no proposal for them.
        const sameQuote = (x: { quote: string }) => normalizeQuote(x.quote) === normalizeQuote(f.quote);
        const matches = result.facts.filter(sameQuote);
        const unique = matches.length === 1 && current.filter(sameQuote).length === 1;
        const a = unique ? matches[0].audience.find((x) => x.person_key === r.id) : undefined;
        rows.push({
          fact_id: f.id,
          recipient_id: r.id,
          status: "unset",
          decided_by: "ai_suggested",
          suggested_status: a?.status ?? null,
          suggestion_reason: a?.reason ?? null,
        });
      }
    }
  }
  if (rows.length === 0) return 0;
  const { error: insertError } = await db
    .from("fact_audience")
    .upsert(rows, { onConflict: "fact_id,recipient_id", ignoreDuplicates: true });
  if (insertError) throw insertError;
  return rows.length;
}
