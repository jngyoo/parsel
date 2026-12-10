import { generateJson } from "../_shared/ai.ts";
import { userClient } from "../_shared/db.ts";
import { HttpError, serve } from "../_shared/http.ts";

const MEETING_KEY = "meeting_2026_12_10_internal";
const RECIPIENT_KEYS = ["rachel", "vp"];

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

serve(async (req) => {
  const db = userClient(req);

  const { data: meeting, error: meetingError } = await db
    .from("meetings")
    .select("id, held_at, attendee_ids, raw_transcript")
    .eq("meeting_key", MEETING_KEY)
    .maybeSingle();
  if (meetingError) throw meetingError;
  if (!meeting?.raw_transcript) throw new HttpError(404, "Meeting transcript not found. Reset the demo first.");

  const { data: people, error: peopleError } = await db.from("people").select("id, person_key, name, role, org, is_external");
  if (peopleError) throw peopleError;
  const recipients = people.filter((p) => RECIPIENT_KEYS.includes(p.person_key));
  const attendees = people.filter((p) => meeting.attendee_ids.includes(p.id)).map((p) => p.name);

  const { data: earlierFacts, error: earlierError } = await db
    .from("facts")
    .select("id, fact_key, label, text")
    .neq("source_meeting_id", meeting.id);
  if (earlierError) throw earlierError;
  const earlierIdByKey = new Map(earlierFacts.map((f) => [f.fact_key, f.id]));

  const result = await generateJson<IngestOutput>(
    "ingest",
    {
      transcript: meeting.raw_transcript,
      attendees,
      recipients: recipients.map(({ person_key, name, role, org, is_external }) => ({ person_key, name, role, org, is_external })),
      earlier_facts: earlierFacts.map(({ fact_key, label, text }) => ({ fact_key, label, text })),
    },
    INGEST_SCHEMA,
    "medium",
  );

  // Re-running Sync replaces this meeting's facts instead of duplicating them.
  const { error: deleteError } = await db.from("facts").delete().eq("source_meeting_id", meeting.id);
  if (deleteError) throw deleteError;

  const usedKeys = new Set(earlierFacts.map((f) => f.fact_key));

  const heldAt = new Date(meeting.held_at).getTime();
  const rows = result.facts.map((fact) => {
    let key = fact.fact_key;
    for (let n = 2; usedKeys.has(key); n++) key = `${fact.fact_key}_${n}`;
    usedKeys.add(key);
    return {
      fact_key: key,
      label: fact.label,
      supersedes_fact_id: fact.supersedes_fact_key ? earlierIdByKey.get(fact.supersedes_fact_key) ?? null : null,
      text: fact.text,
      source_meeting_id: meeting.id,
      speaker: fact.speaker_name ?? fact.speaker_label,
      spoken_at: new Date(heldAt + elapsedMs(fact.timestamp)).toISOString(),
      quote: fact.quote,
      company_restriction: fact.company_restriction,
      heard_by: meeting.attendee_ids,
    };
  });
  const { data: inserted, error: insertError } = rows.length
    ? await db.from("facts").insert(rows).select("id, fact_key")
    : { data: [], error: null };
  if (insertError) throw insertError;

  // AI proposals are never stored as decisions. Every recipient row starts 'unset' so the drafting
  // window stays closed until a person confirms; only an explicit company prohibition is written as such.
  const recipientIdByKey = new Map(recipients.map((r) => [r.person_key, r.id]));
  const audienceRows = inserted.flatMap((row, i) =>
    recipients.map((r) => ({
      fact_id: row.id,
      recipient_id: r.id,
      status: result.facts[i].company_restriction ? "restricted" : "unset",
      decided_by: result.facts[i].company_restriction ? "company" : "ai_suggested",
    }))
  );
  if (audienceRows.length) {
    const { error } = await db.from("fact_audience").insert(audienceRows);
    if (error) throw error;
  }

  return {
    facts: inserted.map((row, i) => ({
      id: row.id,
      fact_key: row.fact_key,
      label: rows[i].label,
      supersedes_fact_id: rows[i].supersedes_fact_id,
      text: result.facts[i].text,
      speaker: rows[i].speaker,
      quote: result.facts[i].quote,
      company_restriction: result.facts[i].company_restriction,
      suggestions: result.facts[i].audience
        .filter((a) => recipientIdByKey.has(a.person_key))
        .map((a) => ({ recipient_id: recipientIdByKey.get(a.person_key), status: a.status, reason: a.reason })),
    })),
    ignored: result.ignored,
    speaker_map: result.speaker_map,
  };
});

function elapsedMs(timestamp: string | null): number {
  const match = timestamp?.match(/^(\d{1,2}):(\d{2}):(\d{2})$/);
  if (!match) return 0;
  const [, h, m, s] = match.map(Number);
  return ((h * 60 + m) * 60 + s) * 1000;
}
