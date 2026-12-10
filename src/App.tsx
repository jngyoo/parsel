import { useCallback, useEffect, useRef, useState } from "react";
import {
  callFunction,
  decideShare,
  ensureSession,
  loadDemoState,
  resetDemo,
  SYNC_MEETING_KEY,
  type CheckResult,
  type DemoState,
  type DraftResult,
  type ShareStatus,
  type Suggestion,
  type SyncResult,
} from "./api";
import {
  AiInput,
  CheckSummary,
  firstName,
  MarkedEditor,
  MeetingCard,
  PersonCard,
  type SyncSource,
  type SyncState,
} from "./components";

const LEAK_EXAMPLE = "We can go as low as 80% of list.";
const SUGGESTIONS_KEY = "parsel.suggestions";
const SYNC_SOURCE_KEY = "parsel.syncSource";

type CheckRun = { key: string; recipientId: string };
type CheckOutcome = CheckRun & ({ result: CheckResult } | { message: string });
type Draft = DraftResult & { recipient_id: string };

function stored<T>(key: string, fallback: T): T {
  return JSON.parse(localStorage.getItem(key) ?? "null") ?? fallback;
}

function store(key: string, value: unknown) {
  if (value === null) localStorage.removeItem(key);
  else localStorage.setItem(key, JSON.stringify(value));
}

export default function App() {
  const [demo, setDemo] = useState<DemoState | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [suggestions, setSuggestions] = useState<Record<string, Suggestion[]>>(() => stored(SUGGESTIONS_KEY, {}));
  const [syncSource, setSyncSource] = useState<SyncSource | null>(() => stored(SYNC_SOURCE_KEY, null));
  const [syncState, setSyncState] = useState<SyncState>({ status: "idle" });
  const [sharingRevision, setSharingRevision] = useState(0);
  const [recipientId, setRecipientId] = useState("");
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [draft, setDraft] = useState<Draft | null>(null);
  const [draftState, setDraftState] = useState<{ running: boolean; error?: string }>({ running: false });
  const [pendingCheck, setPendingCheck] = useState<CheckRun | null>(null);
  const [outcome, setOutcome] = useState<CheckOutcome | null>(null);
  const [busy, setBusy] = useState(false);
  const [openTag, setOpenTag] = useState<string | null>(null);
  const verdictRef = useRef<HTMLDivElement>(null);

  const outgoingText = `${subject}\n\n${body}`.trim();
  // A check result is valid only for the exact recipient, text and sharing state it ran against.
  const checkKey = `${recipientId}|${sharingRevision}|${outgoingText}`;
  const latestCheckKey = useRef(checkKey);
  latestCheckKey.current = checkKey;

  const refresh = useCallback(async () => {
    const state = await loadDemoState();
    setDemo(state);
    setSharingRevision((r) => r + 1);
    setRecipientId((current) => (state.recipients.some((r) => r.id === current) ? current : state.recipients[0]?.id ?? ""));
    return state;
  }, []);

  useEffect(() => {
    (async () => {
      try {
        await ensureSession();
        const state = await refresh();
        if (state.people.length === 0) {
          await resetDemo(false);
          await refresh();
        }
      } catch (err) {
        setLoadError(err instanceof Error ? err.message : String(err));
      }
    })();
  }, [refresh]);

  function updateSuggestions(next: Record<string, Suggestion[]>) {
    setSuggestions(next);
    store(SUGGESTIONS_KEY, next);
  }

  function updateSyncSource(next: SyncSource | null) {
    setSyncSource(next);
    store(SYNC_SOURCE_KEY, next);
  }

  function clearWork() {
    setDraft(null);
    setSubject("");
    setBody("");
    setOutcome(null);
  }

  async function guarded(task: () => Promise<void>) {
    setBusy(true);
    try {
      await task();
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function sync() {
    setSyncState({ status: "running" });
    try {
      const result = await callFunction<SyncResult>("sync", {});
      updateSuggestions(Object.fromEntries(result.facts.map((f) => [f.id, f.suggestions])));
      updateSyncSource({ kind: "ai", at: new Date().toISOString() });
      clearWork();
      await refresh();
      setSyncState({ status: "idle" });
    } catch (err) {
      setSyncState({ status: "error", message: err instanceof Error ? err.message : String(err) });
    }
  }

  async function reset(withTodaysFacts: boolean) {
    await guarded(async () => {
      await resetDemo(withTodaysFacts);
      updateSuggestions({});
      updateSyncSource(withTodaysFacts ? { kind: "prepared", at: new Date().toISOString() } : null);
      setSyncState({ status: "idle" });
      clearWork();
      await refresh();
    });
  }

  async function decide(factId: string, forRecipientId: string, status: ShareStatus) {
    await guarded(async () => {
      await decideShare(factId, forRecipientId, status);
      await refresh();
    });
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
    setRecipientId(id);
    setOutcome(null);
    latestCheckKey.current = `${id}|${sharingRevision}|${outgoingText}`;
    if (hadCheck) void runCheck(id);
  }

  useEffect(() => {
    if (outcome) verdictRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }, [outcome]);

  if (loadError && !demo) return <p className="page inline-error">{loadError} Reload the page to try again.</p>;
  if (!demo) return <p className="page muted">Loading…</p>;

  const meeting = demo.meetings.find((m) => m.meeting_key === SYNC_MEETING_KEY);
  const recipient = demo.recipients.find((r) => r.id === recipientId);
  const synced = demo.facts.some((f) => f.source_meeting_id === meeting?.id);
  const currentOutcome = outcome?.key === checkKey ? outcome : null;
  const checking = pendingCheck?.key === checkKey;
  const result = currentOutcome && "result" in currentOutcome ? currentOutcome.result : null;
  const draftRecipient = demo.recipients.find((r) => r.id === draft?.recipient_id);
  const usedFactIds = new Set(draft?.used_fact_ids ?? []);
  const label = (id: string) => demo.facts.find((f) => f.id === id)?.label ?? "";

  const pendingSuggestions = demo.facts.flatMap((fact) =>
    (suggestions[fact.id] ?? [])
      .filter((s) => !fact.company_restriction && s.status !== "unset" && fact.audience[s.recipient_id] === "unset")
      .map((s) => ({ factId: fact.id, ...s })),
  );

  const newInDraft = draft
    ? draft.used_fact_ids.filter((id) => {
        const fact = demo.facts.find((f) => f.id === id);
        return fact && fact.source_meeting_id === meeting?.id && !fact.heard_by.includes(draft.recipient_id);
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
      detail: `From today's meeting: ${newInDraft.map(label).join(", ")}.`,
    },
    result?.verdict === "pass" && {
      id: "checked",
      text: "Sharing checked",
      detail: `Checked against the ${result.checked_fact_count} facts ${firstName(recipient?.name)} can't know.`,
    },
  ].filter((tag): tag is { id: string; text: string; detail: string } => Boolean(tag));

  const factContext = { facts: demo.facts, meetings: demo.meetings, recipients: demo.recipients, suggestions, busy, onDecide: decide };

  return (
    <div className="page">
      <header className="top">
        <p className="brand">Parsel</p>
        <h1>Sync a meeting. Send each person the right update.</h1>
        <p className="sub">Parsel remembers what you've discussed with each person, drafts what's new for them, and stops what they shouldn't see.</p>
      </header>

      {loadError && (
        <p className="inline-error" role="alert">
          {loadError}
        </p>
      )}

      {meeting && (
        <MeetingCard
          {...factContext}
          meeting={meeting}
          people={demo.people}
          syncState={syncState}
          source={synced ? syncSource : null}
          primary={!synced}
          onSync={sync}
          onLoadPrepared={() => reset(true)}
          onConfirmSuggestions={
            pendingSuggestions.length
              ? () =>
                  guarded(async () => {
                    for (const s of pendingSuggestions) await decideShare(s.factId, s.recipient_id, s.status);
                    await refresh();
                  })
              : null
          }
        />
      )}

      <main className="work">
        <section className="people" aria-label="People">
          <div className="people-grid" role="radiogroup" aria-label="Recipient">
            {demo.recipients.map((person) => (
              <PersonCard
                key={person.id}
                {...factContext}
                person={person}
                selected={person.id === recipientId}
                usedFactIds={draft?.recipient_id === person.id ? usedFactIds : new Set()}
                onSelect={() => selectRecipient(person.id)}
              />
            ))}
          </div>
          <button className={synced && !draft ? "primary wide" : "wide"} disabled={!recipient || draftState.running} onClick={writeDraft}>
            {draftState.running ? (
              <>
                <span className="spinner" aria-hidden /> Writing update for {firstName(recipient?.name)}… about 10s
              </>
            ) : (
              `Draft update for ${firstName(recipient?.name)}`
            )}
          </button>
          {draftState.error && <p className="inline-error">Draft failed. {draftState.error}</p>}
        </section>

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
          <input className="subject" value={subject} onChange={(e) => setSubject(e.target.value)} placeholder="Subject" maxLength={200} aria-label="Subject" />
          <MarkedEditor
            value={body}
            onChange={setBody}
            findings={result?.findings ?? []}
            placeholder={`Draft an update for ${firstName(recipient?.name)}, or write your own.`}
          />
          <div className="draft-actions">
            <button className={synced && draft ? "primary" : ""} disabled={!outgoingText || checking} onClick={() => runCheck()}>
              {checking ? (
                <>
                  <span className="spinner" aria-hidden /> Checking for {firstName(recipient?.name)}…
                </>
              ) : (
                "Check before sending"
              )}
            </button>
            <button className="chip-button" onClick={() => setBody((b) => `${b.trimEnd()}\n\n${LEAK_EXAMPLE}`.trimStart())}>
              + Try: “{LEAK_EXAMPLE}”
            </button>
          </div>
          <div ref={verdictRef}>
            {currentOutcome && "message" in currentOutcome && <p className="inline-error">Check failed. {currentOutcome.message}</p>}
            {result && recipient && <CheckSummary result={result} recipient={recipient} facts={demo.facts} />}
          </div>
          {draft && <AiInput draft={draft} facts={demo.facts} recipientName={draftRecipient?.name ?? ""} />}
          <p className="fine">Nothing is ever sent.</p>
        </section>
      </main>

      <footer className="foot">
        <button className="link" disabled={busy || syncState.status === "running"} onClick={() => reset(false)}>
          Reset demo
        </button>
        <span>Sharing rules are enforced by Postgres Row Level Security in Supabase.</span>
        <a href="https://github.com/jngyoo/parsel" target="_blank" rel="noreferrer">
          Source
        </a>
      </footer>
    </div>
  );
}
