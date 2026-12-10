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

function formatTime(iso: string) {
  return new Date(iso).toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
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
  const headline = {
    block: `Blocked: this would tell ${recipient.name} something they are not cleared to know.`,
    hold: `Hold: confirm whether ${recipient.name} may know this before sending.`,
    pass: `Clear to send to ${recipient.name}.`,
  }[result.verdict];

  return (
    <div className={`verdict ${result.verdict}`} aria-live="polite">
      <p className="verdict-title">{headline}</p>
      {result.verdict === "pass" && (
        <p className="muted">
          Checked against {result.checked_fact_count} facts {recipient.name} is not cleared for. None are revealed.
        </p>
      )}
      {result.findings.map((finding) => (
        <div key={finding.fact_id} className="finding">
          <div className="pair">
            <div>
              <span className="pair-label">Your text</span>
              <q>{finding.matched_text ?? "(see message)"}</q>
            </div>
            <div>
              <span className="pair-label">
                {finding.speaker}, {formatTime(finding.spoken_at)} · {finding.meeting_title}
              </span>
              <q>{finding.quote}</q>
            </div>
          </div>
          <p className="why">{finding.why}</p>
          <p className="muted">
            {finding.company_restriction
              ? "Company rule (legal hold). No one can clear this."
              : finding.status === "restricted"
              ? `Marked restricted for ${recipient.name}.`
              : `Sharing with ${recipient.name} is not decided yet.`}
          </p>
          {finding.status === "unset" && !finding.company_restriction && (
            <div className="actions">
              <button disabled={props.busy} onClick={() => props.onDecide(finding.fact_id, "cleared")}>
                Allow for {recipient.name.split(" ")[0]}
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
        AI received {draft.input_facts.length} of {draft.total_fact_count} facts for {recipientName}, filtered by Postgres
        RLS
      </summary>
      <p className="muted">
        This is the exact input recorded for this generation (draft log {draft.log_id.slice(0, 8)}). The transcript and
        facts not cleared for {recipientName} were never sent to the model.
      </p>
      <ul>
        {draft.input_facts.map((fact) => (
          <li key={fact.id}>{fact.text}</li>
        ))}
      </ul>
      <details>
        <summary>The policy that does the filtering</summary>
        <pre>{POLICY_EXCERPT}</pre>
      </details>
    </details>
  );
}

const STATUS_LABEL: Record<ShareStatus, string> = { cleared: "can know", restricted: "restricted", unset: "needs you" };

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
          {pending.length} AI suggestions are waiting for your confirmation.{" "}
          <button
            disabled={props.busy}
            onClick={async () => {
              for (const { fact, s } of pending) await props.onDecide(fact.id, s.recipient_id, s.status);
            }}
          >
            Confirm all suggestions
          </button>
        </div>
      )}
      <ul className="facts">
        {props.facts.map((fact) => (
          <li key={fact.id} className="fact">
            <p className="fact-text">{fact.text}</p>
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
                      {r.name.split(" ")[0]}: {label}
                    </span>
                    {status === "unset" && !fact.company_restriction && (
                      <span className="badge-actions">
                        {suggestion && suggestion.status !== "unset" && (
                          <em title={suggestion.reason}>AI suggests {suggestion.status}</em>
                        )}
                        <button disabled={props.busy} onClick={() => props.onDecide(fact.id, r.id, "cleared")}>Allow</button>
                        <button disabled={props.busy} onClick={() => props.onDecide(fact.id, r.id, "restricted")}>Restrict</button>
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
