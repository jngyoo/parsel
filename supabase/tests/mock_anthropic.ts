// Deterministic stand-in for the Anthropic Messages API, used only by e2e_test.ts.
// Logs every model input so tests can compare it with what the functions report and store.
// Modes (MOCK_MODE_FILE): "" normal, "unknown" cites an unknown fact, "nofindings" holds without
// evidence, "malformed" returns non-JSON. Modes affect `check` only.
const LOG = Deno.env.get("MOCK_LOG") ?? "/tmp/parsel_mock_log.jsonl";
const MODE_FILE = Deno.env.get("MOCK_MODE_FILE") ?? "/tmp/parsel_mock_mode";

const FACT_AT: Record<string, { key: string; label: string; supersedes: string | null }> = {
  "00:01:02": { key: "q4_quota_gap", label: "Q4 bookings at 104%", supersedes: null },
  "00:01:23": { key: "discount_ceiling", label: "Negotiation limit", supersedes: null },
  "00:01:55": { key: "schedule_slip_one_week", label: "Go-live Jan 22", supersedes: "original_go_live_jan_15" },
  "00:02:18": { key: "dedicated_se_support_option", label: "Dedicated SE option", supersedes: null },
  "00:02:42": { key: "legal_hold_license_dispute", label: "Legal hold", supersedes: null },
};

type Input = Record<string, any>;

function ingest(input: Input) {
  const facts = [];
  for (const line of String(input.transcript).split("\n")) {
    const m = line.match(/^\[(\d\d:\d\d:\d\d)\] (Speaker \d+): (.*)$/);
    const spec = m && FACT_AT[m[1]];
    if (!spec) {
      const g = line.match(/^\[(\d\d:\d\d:\d\d)\] ([^:]+): (.*)$/);
      if (g && !g[2].startsWith("Speaker ")) facts.push(generic(input, g[1], g[2], g[3]));
      continue;
    }
    const company = spec.key === "legal_hold_license_dispute";
    facts.push({
      fact_key: spec.key,
      label: spec.label,
      supersedes_fact_key: spec.supersedes,
      text: `Mock extraction: ${m[3].slice(0, 90)}`,
      speaker_label: m[2],
      speaker_name: null,
      timestamp: m[1],
      quote: m[3],
      company_restriction: company,
      audience: input.recipients.map((r: Input) => ({
        person_key: r.person_key,
        status: company ? "restricted" : r.is_external
          ? (["discount_ceiling", "q4_quota_gap"].includes(spec.key) ? "restricted" : spec.key === "schedule_slip_one_week" ? "cleared" : "unset")
          : "cleared",
        reason: "mock",
      })),
    });
  }
  return { speaker_map: [], facts, ignored: [] };
}

// Imported (non-demo) meetings: every utterance is a fact keyed by its first word, so a later
// "Launch ..." supersedes an earlier one (in earlier_facts). "private" utterances are suggested
// restricted; "legal hold" utterances are company restrictions.
function generic(input: Input, timestamp: string, speaker: string, text: string) {
  const key = `topic_${text.split(/\W+/)[0].toLowerCase()}`;
  const company = /legal hold/i.test(text);
  return {
    fact_key: key,
    label: text.split(" ").slice(0, 4).join(" "),
    // Stored keys get a suffix when taken (topic_launch_2), so match the topic, return the stored key.
    supersedes_fact_key: input.earlier_facts.findLast((f: Input) => f.fact_key === key || f.fact_key.startsWith(`${key}_`))?.fact_key ?? null,
    text,
    speaker_label: speaker,
    speaker_name: speaker,
    timestamp,
    quote: text,
    company_restriction: company,
    audience: input.recipients.map((r: Input) => ({ person_key: r.person_key, status: company || /private/i.test(text) ? "restricted" : "cleared", reason: "mock" })),
  };
}

function check(input: Input, mode: string) {
  if (mode === "unknown") return { verdict: "block", findings: [{ fact_id: crypto.randomUUID(), status: "restricted", matched_text: input.body, why: "mock" }] };
  if (mode === "nofindings") return { verdict: "hold", findings: [] };
  const findings = [];
  const pct = String(input.body).match(/\d+\s?%|\bpercent\b/i);
  for (const f of input.facts) {
    if (pct && /percent off list/i.test(f.quote)) findings.push({ fact_id: f.id, status: f.status, matched_text: pct[0], why: "mock: discount" });
    const se = String(input.body).match(/dedicated (solutions )?engineer|dedicated SE/i);
    if (se && /dedicated/i.test(f.text)) findings.push({ fact_id: f.id, status: f.status, matched_text: se[0], why: "mock: SE" });
    for (const amount of String(f.quote).match(/\d+K\b/g) ?? []) {
      if (String(input.body).includes(amount)) findings.push({ fact_id: f.id, status: f.status, matched_text: amount, why: "mock: amount" });
    }
  }
  return { verdict: findings.length ? "block" : "pass", findings };
}

function draft(input: Input) {
  return {
    subject: `Update for ${input.recipient.name}`,
    body: input.facts.map((f: Input) => `- ${f.text}`).join("\n"),
    used_fact_ids: input.facts.map((f: Input) => f.id),
    preference_fact_ids: [],
  };
}

Deno.serve({ port: Number(Deno.env.get("MOCK_PORT") ?? 8787), hostname: "0.0.0.0" }, async (req) => {
  const body = await req.json();
  const required: string[] = body.output_config.format.schema.required;
  const kind = required.includes("speaker_map") ? "ingest" : required.includes("verdict") ? "check" : "draft";
  const input = JSON.parse(body.messages[0].content);
  const mode = (await Deno.readTextFile(MODE_FILE).catch(() => "")).trim();
  await Deno.writeTextFile(LOG, JSON.stringify({ kind, input }) + "\n", { append: true });
  if (kind === "ingest") await new Promise((r) => setTimeout(r, 1500));
  const out = kind === "ingest" ? ingest(input) : kind === "check" ? check(input, mode) : draft(input);
  const text = kind === "check" && mode === "malformed" ? "not json" : JSON.stringify(out);
  return Response.json({
    id: "msg_mock", type: "message", role: "assistant", model: body.model,
    content: [{ type: "text", text }], stop_reason: "end_turn", stop_sequence: null,
    usage: { input_tokens: 1, output_tokens: 1 },
  });
});
