import { generateJson } from "../_shared/ai.ts";
import { loadRecipient, rpc, userClient } from "../_shared/db.ts";
import { requireUuid, serve } from "../_shared/http.ts";

type ClearedFact = { id: string; fact_key: string; text: string };

const DRAFT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["subject", "body", "used_fact_ids", "preference_fact_ids"],
  properties: {
    subject: { type: "string" },
    body: { type: "string" },
    used_fact_ids: { type: "array", items: { type: "string" } },
    preference_fact_ids: { type: "array", items: { type: "string" } },
  },
};

serve(async (req, input) => {
  const recipientId = requireUuid(input.recipient_id, "recipient_id");
  const db = userClient(req);
  const recipient = await loadRecipient(db, recipientId);

  // The drafting window: RLS returns only facts cleared for this recipient and not company-restricted.
  // Nothing else (transcripts, other recipients' facts, earlier drafts) is read in this function.
  const cleared = await rpc<ClearedFact>(db, "cleared_facts_for", { p_recipient: recipientId });
  // Only the approved fact text is sent; source quotes can carry unapproved transcript detail.
  const inputFacts = cleared.map(({ id, fact_key, text }) => ({ id, fact_key, text }));

  const draft = await generateJson<{ subject: string; body: string; used_fact_ids: string[]; preference_fact_ids: string[] }>(
    "draft",
    { recipient: { name: recipient.name, role: recipient.role, org: recipient.org }, facts: inputFacts },
    DRAFT_SCHEMA,
    "low",
  );

  // Logged ids are exactly the ids sent to the model, so the UI's "AI received" list is the real input.
  const { data: log, error } = await db
    .from("draft_logs")
    .insert({
      recipient_id: recipientId,
      input_fact_ids: inputFacts.map((f) => f.id),
      draft: `Subject: ${draft.subject}\n\n${draft.body}`,
    })
    .select("id, input_fact_ids, created_at")
    .single();
  if (error) throw error;

  const { count: totalFacts, error: countError } = await db.from("facts").select("id", { count: "exact", head: true });
  if (countError) throw countError;

  // The model's attributions are kept only where they name a fact it was actually given.
  const sentIds = new Set(inputFacts.map((f) => f.id));
  return {
    log_id: log.id,
    subject: draft.subject,
    body: draft.body,
    input_facts: inputFacts,
    total_fact_count: totalFacts ?? 0,
    used_fact_ids: draft.used_fact_ids.filter((id) => sentIds.has(id)),
    preference_fact_ids: draft.preference_fact_ids.filter((id) => sentIds.has(id)),
  };
});
