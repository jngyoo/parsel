import { generateJson } from "../_shared/ai.ts";
import { loadRecipient, rpc, userClient } from "../_shared/db.ts";
import { HttpError, requireUuid, serve } from "../_shared/http.ts";

const MAX_BODY_CHARS = 2000;

type GuardedFact = {
  id: string;
  fact_key: string;
  text: string;
  speaker: string;
  spoken_at: string;
  quote: string;
  source_meeting_id: string;
  status: "restricted" | "unset";
  company_restriction: boolean;
};

type ModelFinding = { fact_id: string; status: "restricted" | "unset"; matched_text: string; why: string };

const CHECK_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["verdict", "findings"],
  properties: {
    verdict: { type: "string", enum: ["block", "hold", "pass"] },
    findings: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["fact_id", "status", "matched_text", "why"],
        properties: {
          fact_id: { type: "string" },
          status: { type: "string", enum: ["restricted", "unset"] },
          matched_text: { type: "string" },
          why: { type: "string" },
        },
      },
    },
  },
};

serve(async (req, input) => {
  const recipientId = requireUuid(input.recipient_id, "recipient_id");
  const body = typeof input.body === "string" ? input.body.trim() : "";
  if (!body) throw new HttpError(400, "Write something to check first.");
  if (body.length > MAX_BODY_CHARS) throw new HttpError(400, `Keep the message under ${MAX_BODY_CHARS} characters.`);

  const db = userClient(req);
  const recipient = await loadRecipient(db, recipientId);
  // Fail-closed source: restricted, unset and company-restricted facts for this recipient.
  const guarded = await rpc<GuardedFact>(db, "restricted_facts_for", { p_recipient: recipientId });
  if (guarded.length === 0) return { verdict: "pass", findings: [], checked_fact_count: 0 };

  const modelOutput = await generateJson<{ verdict: string; findings: ModelFinding[] }>(
    "check",
    {
      recipient: { name: recipient.name, role: recipient.role, org: recipient.org, is_external: recipient.is_external },
      body,
      facts: guarded.map(({ id, fact_key, text, quote, speaker, spoken_at, status, company_restriction }) => ({
        id, fact_key, text, quote, speaker, spoken_at, status, company_restriction,
      })),
    },
    CHECK_SCHEMA,
    "medium",
  );

  const factsById = new Map(guarded.map((fact) => [fact.id, fact]));
  const meetingTitles = await loadMeetingTitles(db, guarded);

  // The verdict is recomputed here from the permission data, never taken from the model:
  // the model only decides which facts the text reveals.
  // Fail closed: output that cannot be tied to a guarded fact is an error, never a pass.
  if (modelOutput.verdict !== "pass" && modelOutput.findings.length === 0) {
    throw new HttpError(502, "The checker returned a verdict without evidence. Run the check again.");
  }
  const findings = modelOutput.findings.flatMap((finding) => {
    const fact = factsById.get(finding.fact_id);
    if (!fact) throw new HttpError(502, "The checker cited an unknown fact. Run the check again.");
    return [{
      fact_id: fact.id,
      fact_key: fact.fact_key,
      status: fact.company_restriction ? "restricted" : fact.status,
      company_restriction: fact.company_restriction,
      matched_text: body.includes(finding.matched_text) ? finding.matched_text : null,
      why: finding.why,
      quote: fact.quote,
      speaker: fact.speaker,
      spoken_at: fact.spoken_at,
      meeting_title: meetingTitles.get(fact.source_meeting_id) ?? null,
    }];
  });

  const verdict = findings.some((f) => f.status === "restricted")
    ? "block"
    : findings.some((f) => f.status === "unset")
    ? "hold"
    : "pass";

  return { verdict, findings, checked_fact_count: guarded.length };
});

async function loadMeetingTitles(db: ReturnType<typeof userClient>, facts: GuardedFact[]) {
  const ids = [...new Set(facts.map((f) => f.source_meeting_id))];
  const { data, error } = await db.from("meetings").select("id, title").in("id", ids);
  if (error) throw error;
  return new Map((data ?? []).map((m) => [m.id as string, m.title as string]));
}
