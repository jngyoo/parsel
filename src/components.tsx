import type { CheckResult, DraftResult, Fact, Recipient, ShareStatus, Suggestion } from "./api";

const POLICY_EXCERPT = `CREATE POLICY facts_recipient_scope_restrictive ON public.facts
  AS RESTRICTIVE FOR SELECT TO authenticated
  USING (
    NULLIF(current_setting('app.recipient', true), '') IS NULL
    OR (company_restriction = false AND EXISTS (
      SELECT 1 FROM public.fact_audience fa
      WHERE fa.fact_id = facts.id AND fa.owner_id = auth.uid()
        AND fa.recipient_id = NULLIF(current_setting('app.recipient', true), '')::uuid
        AND fa.status = 'cleared')));`;

export function firstName(name: string | undefined) {
  return name?.split(" ")[0] ?? "recipient";
}

function formatTime(iso: string) {
  return new Date(iso).toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZone: "Asia/Seoul",
  });
}

export function CheckCard(props: {
  result: CheckResult;
  recipient: Recipient;
  busy: boolean;
  onDecide: (factId: string, status: ShareStatus) => void;
}) {
  const { result, recipient } = props;
  const first = firstName(recipient.name);
  const headline = {
    block: `Blocked for ${first}. This reveals something they aren't allowed to know.`,
    hold: `Needs review: decide if ${first} may know this before sending.`,
    pass: `Clear for ${first}. Nothing here they can't know.`,
  }[result.verdict];

  return (
    <div className={`verdict ${result.verdict}`}>
      <p className="verdict-title">{headline}</p>
      {result.verdict === "pass" && (
        <p className="muted">
          Checked against the {result.checked_fact_count} {result.checked_fact_count === 1 ? "fact" : "facts"} {first}{" "}
          can't know. None revealed.
        </p>
      )}
      {result.findings.map((finding) => (
        <div key={finding.fact_id} className="finding">
          <div className="pair">
            <div>
              <span className="pair-label">Your sentence</span>
              <q>{finding.matched_text ?? "(see message)"}</q>
            </div>
            <div>
              <span className="pair-label">
                Originally said by {finding.speaker} · {formatTime(finding.spoken_at)} · {finding.meeting_title}
              </span>
              <q>{finding.quote}</q>
            </div>
          </div>
          <p className="why">{finding.why}</p>
          <p className="muted">
            {finding.company_restriction
              ? "Company rule (legal hold). No one can clear this."
              : finding.status === "restricted"
              ? `${first} isn't allowed to know this.`
              : `Whether ${first} may know this is not decided yet.`}
          </p>
          {finding.status === "unset" && !finding.company_restriction && (
            <div className="actions">
              <button disabled={props.busy} onClick={() => props.onDecide(finding.fact_id, "cleared")}>
                Allow for {first}
              </button>
              <button disabled={props.busy} onClick={() => props.onDecide(finding.fact_id, "restricted")}>
                Keep restricted
              </button>
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

export function DraftInputPanel({ draft, recipientName }: { draft: DraftResult; recipientName: string }) {
  return (
    <details className="ai-input" open>
      <summary>
        The AI only saw the {draft.input_facts.length} of {draft.total_fact_count} facts {firstName(recipientName)} can
        know
      </summary>
      <p className="muted">
        This is the exact fact list sent with this draft. No other facts and no transcript reached the AI.
      </p>
      <ul>
        {draft.input_facts.map((fact) => (
          <li key={fact.id}>{fact.text}</li>
        ))}
      </ul>
      <details>
        <summary>How the database enforces this</summary>
        <pre>{POLICY_EXCERPT}</pre>
      </details>
    </details>
  );
}

const STATUS_LABEL: Record<ShareStatus, string> = { cleared: "can know", restricted: "can't know", unset: "not decided" };

export function FactList(props: {
  facts: Fact[];
  recipients: Recipient[];
  suggestions: Record<string, Suggestion[]>;
  busy: boolean;
  onDecide: (factId: string, recipientId: string, status: ShareStatus) => Promise<void>;
}) {
  const pending = props.facts.flatMap((fact) =>
    (props.suggestions[fact.id] ?? []).filter(
      (s) => !fact.company_restriction && fact.audience[s.recipient_id]?.status === "unset" && s.status !== "unset",
    ).map((s) => ({ fact, s })),
  );

  return (
    <>
      {pending.length > 0 && (
        <div className="banner muted">
          {pending.length} AI {pending.length === 1 ? "suggestion" : "suggestions"} to review{" "}
          <button
            disabled={props.busy}
            onClick={async () => {
              for (const { fact, s } of pending) await props.onDecide(fact.id, s.recipient_id, s.status);
            }}
          >
            Accept all {pending.length}
          </button>
        </div>
      )}
      <ul className="facts">
        {props.facts.map((fact) => (
          <li key={fact.id} className="fact">
            <p className="fact-text">
              {fact.text} <span className="source-tag">{fact.id in props.suggestions ? "AI" : "Sample"}</span>
            </p>
            <p className="muted small">
              {fact.speaker} · {formatTime(fact.spoken_at)} · {fact.meeting_title}
            </p>
            <div className="badges">
              {props.recipients.map((r) => {
                const status = fact.audience[r.id]?.status ?? "unset";
                const suggestion = props.suggestions[fact.id]?.find((s) => s.recipient_id === r.id);
                const label = fact.company_restriction ? "legal hold" : STATUS_LABEL[status];
                return (
                  <div key={r.id} className={`badge ${fact.company_restriction ? "company" : status}`}>
                    <span>
                      {firstName(r.name)}: {label}
                    </span>
                    {status === "unset" && !fact.company_restriction && (
                      <span className="badge-actions">
                        {suggestion && suggestion.status !== "unset" && (
                          <em title={suggestion.reason}>AI suggests: {STATUS_LABEL[suggestion.status]}</em>
                        )}
                        <button disabled={props.busy} onClick={() => props.onDecide(fact.id, r.id, "cleared")}>Can know</button>
                        <button disabled={props.busy} onClick={() => props.onDecide(fact.id, r.id, "restricted")}>Can't know</button>
                      </span>
                    )}
                  </div>
                );
              })}
            </div>
          </li>
        ))}
      </ul>
    </>
  );
}
