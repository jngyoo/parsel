import { userClient } from "../_shared/db.ts";
import { HttpError, requireUuid, serve } from "../_shared/http.ts";
import { evaluateRecipients, type Person } from "../_shared/ingest.ts";

// Evaluates a recipient the user selected for drafting or sharing: proposes sharing for every synced
// meeting's current facts that have no decision row for them yet. Rows start 'unset', so nothing is
// shared until the user approves. The person is remembered as a sharing recipient for later Syncs.
serve(async (req, body) => {
  const db = userClient(req);
  const recipientId = requireUuid(body.recipient_id, "recipient_id");

  const { data: people, error: peopleError } = await db.from("people").select("id, person_key, name, role, org, is_external");
  if (peopleError) throw peopleError;
  const recipient = (people as Person[]).find((p) => p.id === recipientId);
  if (!recipient || recipient.person_key === "me") throw new HttpError(404, "Recipient not found. Reload the page.");

  const { error: targetError } = await db.from("people").update({ share_target: true }).eq("id", recipientId);
  if (targetError) throw targetError;

  const { data: meetings, error: meetingsError } = await db
    .from("meetings")
    .select("id, source, held_at, attendee_ids, raw_transcript, synced_transcript_sha256")
    .not("synced_transcript_sha256", "is", null)
    .order("held_at");
  if (meetingsError) throw meetingsError;

  let created = 0;
  for (const meeting of meetings) created += await evaluateRecipients(db, meeting, people, [recipient]);
  return { status: "evaluated", created_rows: created };
});
