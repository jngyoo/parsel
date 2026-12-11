import type { SupabaseClient } from "npm:@supabase/supabase-js@2";
import { userClient } from "../_shared/db.ts";
import { HttpError, requireUuid, serve } from "../_shared/http.ts";
import { evaluateRecipients, extract, type MeetingRow, type Person, RECIPIENT_BATCH } from "../_shared/ingest.ts";

// The demo answer key covers only Rachel and Daniel, so demo meetings keep proposing for those two.
const DEMO_RECIPIENT_KEYS = ["rachel", "vp"];
const DEMO_MEETING_KEY = "meeting_2026_12_10_internal";

serve(async (req, body) => {
  const db = userClient(req);
  // Clients released before My workspace send no meeting_id and mean the demo meeting.
  const query = db.from("meetings").select("id, source, held_at, attendee_ids, raw_transcript, synced_transcript_sha256");
  const { data: meeting, error: meetingError } = await (body.meeting_id === undefined
    ? query.eq("meeting_key", DEMO_MEETING_KEY)
    : query.eq("id", requireUuid(body.meeting_id, "meeting_id"))).maybeSingle();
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

async function syncMeeting(db: SupabaseClient, meeting: MeetingRow) {
  if (!meeting.raw_transcript) throw new HttpError(422, "This meeting has no transcript. Import it again.");

  const { data: people, error: peopleError } = await db.from("people").select("id, person_key, name, role, org, is_external, share_target");
  if (peopleError) throw peopleError;
  // Attendees and people the user picked for sharing; anyone else is evaluated when selected
  // (the suggest function). Being a recipient only gets a proposal, never access.
  const recipients: Person[] = meeting.source === "demo"
    ? people.filter((p) => DEMO_RECIPIENT_KEYS.includes(p.person_key))
    : [
      ...people.filter((p) => p.person_key !== "me" && meeting.attendee_ids.includes(p.id)),
      ...people.filter((p) => p.person_key !== "me" && !meeting.attendee_ids.includes(p.id) && p.share_target),
    ];
  // The first batch is proposed during extraction; the rest in bounded batches afterwards.
  const firstBatch = recipients.slice(0, RECIPIENT_BATCH);

  // The stored facts already come from this exact transcript: return them instead of re-extracting.
  const transcriptSha256 = await sha256Hex(meeting.raw_transcript);
  if (meeting.synced_transcript_sha256 === transcriptSha256) {
    await evaluateRecipients(db, meeting, people, recipients);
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

  const result = await extract(meeting, people, firstBatch, earlierFacts.map(({ fact_key, label, text }) => ({ fact_key, label, text })));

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
    suggestions: firstBatch.map((r) => {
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

  await evaluateRecipients(db, meeting, people, recipients);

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
