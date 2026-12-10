import { generateJson } from "../_shared/ai.ts";
import type { SupabaseClient } from "npm:@supabase/supabase-js@2";
import { userClient } from "../_shared/db.ts";
import { HttpError, requireUuid, serve } from "../_shared/http.ts";

// The demo answer key covers only Rachel and Daniel, so demo meetings keep proposing for those two.
const DEMO_RECIPIENT_KEYS = ["rachel", "vp"];

type Audience = { person_key: string; status: "cleared" | "restricted" | "unset"; reason: string };
type IngestFact = {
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
type IngestOutput = {
  speaker_map: { label: string; name: string | null; evidence: string }[];
  facts: IngestFact[];
  ignored: { timestamp: string | null; quote: string; reason: string }[];
};

const nullableString = { anyOf: [{ type: "string" }, { type: "null" }] };
const INGEST_SCHEMA = {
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

serve(async (req, body) => {
  const db = userClient(req);
  const meetingId = requireUuid(body.meeting_id, "meeting_id");

  const { data: meeting, error: meetingError } = await db
    .from("meetings")
    .select("id, source, held_at, attendee_ids, raw_transcript, synced_transcript_sha256")
    .eq("id", meetingId)
    .maybeSingle();
  if (meetingError) throw meetingError;
  if (!meeting) throw new HttpError(404, "Meeting not found. Reload the page.");

  try {
    const result = await syncMeeting(db, meeting);
    await setSyncStatus(db, meeting.id, "synced", null);
    return result;
  } catch (err) {
    const message = err instanceof Error ? err.message : (err as { message?: string })?.message ?? String(err);
    // Best effort: the original error is what the caller needs to see.
    await setSyncStatus(db, meeting.id, "failed", message.slice(0, 200)).catch(() => undefined);
    throw err;
  }
});

type MeetingRow = {
  id: string;
  source: string;
  held_at: string;
  attendee_ids: string[];
  raw_transcript: string | null;
  synced_transcript_sha256: string | null;
};

async function syncMeeting(db: SupabaseClient, meeting: MeetingRow) {
  if (!meeting.raw_transcript) throw new HttpError(422, "This meeting has no transcript. Import it again.");

  const { data: people, error: peopleError } = await db.from("people").select("id, person_key, name, role, org, is_external");
  if (peopleError) throw peopleError;
  const recipients = meeting.source === "demo"
    ? people.filter((p) => DEMO_RECIPIENT_KEYS.includes(p.person_key))
    : people.filter((p) => p.person_key !== "me");
  const attendees = people.filter((p) => meeting.attendee_ids.includes(p.id)).map((p) => p.name);

  // The stored facts already come from this exact transcript: return them instead of re-extracting.
  const transcriptSha256 = await sha256Hex(meeting.raw_transcript);
  if (meeting.synced_transcript_sha256 === transcriptSha256) {
    return { status: "already_synced", facts: await currentFacts(db, meeting.id), ignored: [], speaker_map: [] };
  }

  // Only facts from meetings held before this one can be superseded by it.
  const { data: earlierMeetings, error: earlierMeetingsError } = await db
    .from("meetings")
    .select("id")
    .lt("held_at", meeting.held_at);
  if (earlierMeetingsError) throw earlierMeetingsError;
  const { data: earlierFacts, error: earlierError } = await db
    .from("facts")
    .select("id, fact_key, label, text")
    .in("source_meeting_id", earlierMeetings.map((m) => m.id));
  if (earlierError) throw earlierError;
  const earlierIdByKey = new Map(earlierFacts.map((f) => [f.fact_key, f.id]));

  // Recipients are keyed by database id (imported people have no person_key); the prompt's
  // person_key field carries that id.
  const result = await generateJson<IngestOutput>(
    "ingest",
    {
      transcript: meeting.raw_transcript,
      attendees,
      recipients: recipients.map(({ id, name, role, org, is_external }) => ({ person_key: id, name, role, org, is_external })),
      earlier_facts: earlierFacts.map(({ fact_key, label, text }) => ({ fact_key, label, text })),
    },
    INGEST_SCHEMA,
    "medium",
  );

  // apply_sync matches facts by source utterance, keeps decisions on unchanged facts, versions edited
  // ones for fresh review, and stores AI proposals only as suggested_status. It runs in one transaction
  // under a meeting row lock, so concurrent Syncs serialize and the later one becomes a no-op.
  const heldAt = new Date(meeting.held_at).getTime();
  const facts = result.facts.map((fact) => ({
    fact_key: fact.fact_key,
    label: fact.label,
    text: fact.text,
    speaker: fact.speaker_name ?? fact.speaker_label,
    spoken_at: elapsedMs(fact.timestamp) === null ? null : new Date(heldAt + elapsedMs(fact.timestamp)!).toISOString(),
    quote: fact.quote,
    company_restriction: fact.company_restriction,
    supersedes_fact_id: fact.supersedes_fact_key ? earlierIdByKey.get(fact.supersedes_fact_key) ?? null : null,
    suggestions: recipients.map((r) => {
      const a = fact.audience.find((x) => x.person_key === r.id);
      return { recipient_id: r.id, status: a?.status ?? null, reason: a?.reason ?? null };
    }),
  }));

  const { data: applied, error: applyError } = await db.rpc("apply_sync", {
    p_meeting_id: meeting.id,
    p_transcript_sha256: transcriptSha256,
    p_facts: facts,
  });
  if (applyError) {
    if (applyError.code === "40001") throw new HttpError(409, applyError.message);
    throw applyError;
  }

  return {
    status: (applied as { status: string }).status,
    facts: await currentFacts(db, meeting.id),
    ignored: result.ignored,
    speaker_map: result.speaker_map,
  };
}

async function setSyncStatus(db: SupabaseClient, meetingId: string, status: "synced" | "failed", error: string | null) {
  const { error: updateError } = await db.from("meetings").update({ sync_status: status, sync_error: error }).eq("id", meetingId);
  if (updateError) throw updateError;
}

// Current (not superseded) facts of the meeting, with the stored AI proposals as suggestions.
async function currentFacts(db: SupabaseClient, meetingId: string) {
  const { data, error } = await db
    .from("facts")
    .select("id, fact_key, label, supersedes_fact_id, text, speaker, quote, company_restriction, fact_audience(recipient_id, suggested_status, suggestion_reason)")
    .eq("source_meeting_id", meetingId)
    .order("spoken_at", { ascending: true })
    .order("fact_key", { ascending: true });
  if (error) throw error;
  const superseded = new Set(data.map((f) => f.supersedes_fact_id).filter(Boolean));
  return data
    .filter((f) => !superseded.has(f.id))
    .map(({ fact_audience, ...fact }) => ({
      ...fact,
      suggestions: (fact_audience as { recipient_id: string; suggested_status: string | null; suggestion_reason: string | null }[])
        .filter((a) => a.suggested_status)
        .map((a) => ({ recipient_id: a.recipient_id, status: a.suggested_status, reason: a.suggestion_reason ?? "" })),
    }));
}

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

// null when the model gave no usable timestamp; apply_sync then keeps a matched fact's known time.
function elapsedMs(timestamp: string | null): number | null {
  const match = timestamp?.match(/^(\d{1,2}):(\d{2}):(\d{2})$/);
  if (!match) return null;
  const [, h, m, s] = match.map(Number);
  return ((h * 60 + m) * 60 + s) * 1000;
}
