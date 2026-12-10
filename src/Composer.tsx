import { useEffect, useRef, useState } from "react";
import { callFunction, type CheckResult, type DraftResult, type Fact, type Meeting, type Person } from "./api";
import { AiInput, CheckSummary, firstName, MarkedEditor } from "./components";

type CheckRun = { key: string; recipientId: string };
type CheckOutcome = CheckRun & ({ result: CheckResult } | { message: string });
type Draft = DraftResult & { recipient_id: string };

// Draft-and-check state shared by both workspaces. A check result is valid only for the exact
// recipient, text and sharing state it ran against; sharingRevision changes on every data refresh.
export function useComposer(recipients: Person[], sharingRevision: number) {
  const [chosenId, setChosenId] = useState("");
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [draft, setDraft] = useState<Draft | null>(null);
  const [draftState, setDraftState] = useState<{ running: boolean; error?: string }>({ running: false });
  const [pendingCheck, setPendingCheck] = useState<CheckRun | null>(null);
  const [outcome, setOutcome] = useState<CheckOutcome | null>(null);

  const recipientId = recipients.some((r) => r.id === chosenId) ? chosenId : recipients[0]?.id ?? "";
  const recipient = recipients.find((r) => r.id === recipientId);
  const outgoingText = `${subject}\n\n${body}`.trim();
  const checkKey = `${recipientId}|${sharingRevision}|${outgoingText}`;
  const latestCheckKey = useRef(checkKey);
  latestCheckKey.current = checkKey;

  function clearWork() {
    setDraft(null);
    setSubject("");
    setBody("");
    setOutcome(null);
  }

  async function writeDraft() {
    const forRecipientId = recipientId;
    setDraftState({ running: true });
    try {
      const result = await callFunction<DraftResult>("draft", { recipient_id: forRecipientId });
      setDraft({ ...result, recipient_id: forRecipientId });
      setSubject(result.subject);
      setBody(result.body);
      setDraftState({ running: false });
    } catch (err) {
      setDraftState({ running: false, error: err instanceof Error ? err.message : String(err) });
    }
  }

  async function runCheck(forRecipientId = recipientId) {
    if (!outgoingText) return;
    const run: CheckRun = { key: `${forRecipientId}|${sharingRevision}|${outgoingText}`, recipientId: forRecipientId };
    setPendingCheck(run);
    setOutcome(null);
    let finished: CheckOutcome;
    try {
      finished = { ...run, result: await callFunction<CheckResult>("check", { recipient_id: forRecipientId, body: outgoingText }) };
    } catch (err) {
      finished = { ...run, message: err instanceof Error ? err.message : String(err) };
    }
    setPendingCheck((p) => (p?.key === run.key ? null : p));
    // A response for an older recipient, text or sharing state is dropped.
    if (latestCheckKey.current === run.key) setOutcome(finished);
  }

  // Switching recipient keeps the text and re-checks it; it never regenerates the draft.
  function selectRecipient(id: string) {
    if (id === recipientId) return;
    const hadCheck = outcome !== null || pendingCheck !== null;
    setChosenId(id);
    setOutcome(null);
    latestCheckKey.current = `${id}|${sharingRevision}|${outgoingText}`;
    if (hadCheck) void runCheck(id);
  }

  const currentOutcome = outcome?.key === checkKey ? outcome : null;
  return {
    recipientId,
    recipient,
    subject,
    setSubject,
    body,
    setBody,
    draft,
    draftState,
    outgoingText,
    currentOutcome,
    checking: pendingCheck?.key === checkKey,
    result: currentOutcome && "result" in currentOutcome ? currentOutcome.result : null,
    clearWork,
    writeDraft,
    runCheck,
    selectRecipient,
  };
}

export type Composer = ReturnType<typeof useComposer>;

export function DraftButton({ composer, primary }: { composer: Composer; primary: boolean }) {
  const { recipient, draftState } = composer;
  return (
    <>
      <button className={primary ? "primary wide" : "wide"} disabled={!recipient || draftState.running} onClick={composer.writeDraft}>
        {draftState.running ? (
          <>
            <span className="spinner" aria-hidden /> Writing update for {firstName(recipient?.name)}… about 10s
          </>
        ) : (
          `Draft update for ${firstName(recipient?.name)}`
        )}
      </button>
      {draftState.error && <p className="inline-error">Draft failed. {draftState.error}</p>}
    </>
  );
}

export function DraftCard(props: {
  composer: Composer;
  facts: Fact[];
  recipients: Person[];
  newMeeting: Meeting | undefined;
  newMeetingLabel: string;
  primaryCheck: boolean;
  example?: string;
}) {
  const { composer, facts } = props;
  const { recipient, recipientId, draft, result, currentOutcome } = composer;
  const [openTag, setOpenTag] = useState<string | null>(null);
  const verdictRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (currentOutcome) verdictRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }, [currentOutcome]);

  const draftRecipient = props.recipients.find((r) => r.id === draft?.recipient_id);
  const label = (id: string) => facts.find((f) => f.id === id)?.label ?? "";
  const newInDraft = draft
    ? draft.used_fact_ids.filter((id) => {
        const fact = facts.find((f) => f.id === id);
        return fact && fact.source_meeting_id === props.newMeeting?.id && !fact.heard_by.includes(draft.recipient_id);
      })
    : [];
  const tags = [
    draft && draft.preference_fact_ids.length > 0 && {
      id: "format",
      text: "Personalized format",
      detail: `Follows what ${firstName(draftRecipient?.name)} asked for: ${draft.preference_fact_ids.map(label).join(", ")}.`,
    },
    newInDraft.length > 0 && {
      id: "new",
      text: "New update",
      detail: `From ${props.newMeetingLabel}: ${newInDraft.map(label).join(", ")}.`,
    },
    result?.verdict === "pass" && {
      id: "checked",
      text: "Sharing checked",
      detail: `Checked against the ${result.checked_fact_count} facts ${firstName(recipient?.name)} can't know.`,
    },
  ].filter((tag): tag is { id: string; text: string; detail: string } => Boolean(tag));

  const example = props.example;
  return (
    <section className="card draft" aria-label="Draft">
      <div className="draft-head">
        <span className="muted">To</span> <strong>{recipient?.name}</strong>
        {draftRecipient && draftRecipient.id !== recipientId && (
          <span className="note">Written for {firstName(draftRecipient.name)}. Text kept.</span>
        )}
      </div>
      {tags.length > 0 && (
        <div className="tags">
          {tags.map((tag) => (
            <button key={tag.id} className={`pill ${openTag === tag.id ? "open" : ""}`} onClick={() => setOpenTag((t) => (t === tag.id ? null : tag.id))}>
              ✓ {tag.text}
            </button>
          ))}
          {openTag && <p className="tag-detail">{tags.find((t) => t.id === openTag)?.detail}</p>}
        </div>
      )}
      <input
        className="subject"
        value={composer.subject}
        onChange={(e) => composer.setSubject(e.target.value)}
        placeholder="Subject"
        maxLength={200}
        aria-label="Subject"
      />
      <MarkedEditor
        value={composer.body}
        onChange={composer.setBody}
        findings={result?.findings ?? []}
        placeholder={`Draft an update for ${firstName(recipient?.name)}, or write your own.`}
      />
      <div className="draft-actions">
        <button className={props.primaryCheck ? "primary" : ""} disabled={!composer.outgoingText || composer.checking} onClick={() => composer.runCheck()}>
          {composer.checking ? (
            <>
              <span className="spinner" aria-hidden /> Checking for {firstName(recipient?.name)}…
            </>
          ) : (
            "Check before sending"
          )}
        </button>
        {example && (
          <button className="chip-button" onClick={() => composer.setBody((b) => `${b.trimEnd()}\n\n${example}`.trimStart())}>
            + Try: “{example}”
          </button>
        )}
      </div>
      <div ref={verdictRef}>
        {currentOutcome && "message" in currentOutcome && <p className="inline-error">Check failed. {currentOutcome.message}</p>}
        {result && recipient && <CheckSummary result={result} recipient={recipient} facts={facts} />}
      </div>
      {draft && <AiInput draft={draft} facts={facts} recipientName={draftRecipient?.name ?? ""} />}
      <p className="fine">Nothing is ever sent.</p>
    </section>
  );
}
