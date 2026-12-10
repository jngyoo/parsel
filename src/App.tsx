import { useCallback, useEffect, useRef, useState } from "react";
import {
  callFunction,
  confirmShare,
  ensureSession,
  loadDemoState,
  resetDemo,
  type CheckResult,
  type DemoState,
  type DraftResult,
  type ShareStatus,
  type Suggestion,
  type SyncResult,
} from "./api";
import { CheckCard, DraftInputPanel, FactList, firstName } from "./components";

const SAMPLE_SUBJECT = "HB Bank: update before Friday's pricing call";
const SAMPLE_BODY = `Hi there,

Go-live moves from January 15 to January 22 after one more week of QA.

We can go as low as 80% of list.

Best, Minho`;

const EXAMPLE_LINES = [
  "Our floor is roughly $144K a year.",
  "We could add a dedicated engineer for your first 30 days.",
  "Happy to walk through pricing options on Friday.",
];

type Verdict = CheckResult["verdict"];
type CheckRun = { key: string; recipientId: string };
type CheckOutcome = CheckRun & ({ result: CheckResult } | { message: string });

const VERDICT_BADGE: Record<Verdict, string> = { block: "✕ Blocked", hold: "! Review", pass: "✓ Clear" };

const SYNCED_AT_KEY = "parsel.syncedAt";
const SUGGESTIONS_KEY = "parsel.suggestions";

export default function App() {
  const [demo, setDemo] = useState<DemoState | null>(null);
  // Null means today's facts came from the seed; a timestamp means the AI extracted them at that time.
  const [syncedAt, setSyncedAt] = useState<string | null>(() => localStorage.getItem(SYNCED_AT_KEY));
  const [suggestions, setSuggestions] = useState<Record<string, Suggestion[]>>(
    () => JSON.parse(localStorage.getItem(SUGGESTIONS_KEY) ?? "{}"),
  );
  const [sharingRevision, setSharingRevision] = useState(0);
  const [recipientId, setRecipientId] = useState<string>("");
  const [subject, setSubject] = useState(SAMPLE_SUBJECT);
  const [body, setBody] = useState(SAMPLE_BODY);
  const [draft, setDraft] = useState<(DraftResult & { recipient_id: string }) | null>(null);
  const [pendingCheck, setPendingCheck] = useState<CheckRun | null>(null);
  const [outcome, setOutcome] = useState<CheckOutcome | null>(null);
  const [verdicts, setVerdicts] = useState<Record<string, { scope: string; verdict: Verdict }>>({});
  const [busy, setBusy] = useState<"loading" | "draft" | "sync" | "reset" | "share" | null>("loading");
  const [error, setError] = useState<string | null>(null);
  const [ignoredLines, setIgnoredLines] = useState<SyncResult["ignored"]>([]);
  const [memoryOpen, setMemoryOpen] = useState(false);
  const verdictSlot = useRef<HTMLElement>(null);

  const outgoingText = `${subject}\n\n${body}`.trim();
  // A verdict only holds for the exact text and sharing state it was computed against.
  const checkScope = `${sharingRevision}|${outgoingText}`;
  const checkKey = `${recipientId}|${checkScope}`;
  const latestCheckKey = useRef(checkKey);
  latestCheckKey.current = checkKey;

  const refresh = useCallback(async () => {
    const state = await loadDemoState();
    setDemo(state);
    setSharingRevision((r) => r + 1);
    setRecipientId((current) => (state.recipients.some((r) => r.id === current) ? current : state.recipients[0]?.id ?? ""));
    return state;
  }, []);

  const run = useCallback(async (kind: NonNullable<typeof busy>, task: () => Promise<void>) => {
    setBusy(kind);
    setError(null);
    try {
      await task();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  }, []);

  useEffect(() => {
    run("loading", async () => {
      await ensureSession();
      const state = await refresh();
      if (state.recipients.length === 0) {
        await resetDemo(true);
        await refresh();
        updateSyncedAt(null);
      }
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (pendingCheck || outcome) verdictSlot.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }, [pendingCheck, outcome]);

  function updateSyncedAt(next: string | null) {
    setSyncedAt(next);
    if (next) localStorage.setItem(SYNCED_AT_KEY, next);
    else localStorage.removeItem(SYNCED_AT_KEY);
  }

  function updateSuggestions(next: Record<string, Suggestion[]>) {
    setSuggestions(next);
    localStorage.setItem(SUGGESTIONS_KEY, JSON.stringify(next));
  }

  async function runCheck(forRecipientId = recipientId) {
    if (!outgoingText) return;
    const scope = checkScope;
    const thisRun: CheckRun = { key: `${forRecipientId}|${scope}`, recipientId: forRecipientId };
    setPendingCheck(thisRun);
    let finished: CheckOutcome;
    try {
      const result = await callFunction<CheckResult>("check", { recipient_id: forRecipientId, body: outgoingText });
      finished = { ...thisRun, result };
      setVerdicts((v) => ({ ...v, [forRecipientId]: { scope, verdict: result.verdict } }));
    } catch (err) {
      finished = { ...thisRun, message: err instanceof Error ? err.message : String(err) };
    }
    setPendingCheck((p) => (p?.key === thisRun.key ? null : p));
    // A response for an older recipient/text/sharing state is dropped instead of shown as current.
    if (latestCheckKey.current === thisRun.key) setOutcome(finished);
  }

  function switchRecipient(id: string) {
    if (id === recipientId) return;
    setRecipientId(id);
    latestCheckKey.current = `${id}|${checkScope}`;
    if (outcome) void runCheck(id);
  }

  async function decideShare(factId: string, forRecipientId: string, status: ShareStatus) {
    await run("share", async () => {
      await confirmShare(factId, forRecipientId, status);
      await refresh();
    });
  }

  const recipientById = (id: string | undefined) => demo?.recipients.find((r) => r.id === id);
  const recipient = recipientById(recipientId);
  const outcomeRecipient = recipientById(outcome?.recipientId);
  const outcomeIsCurrent = outcome?.key === checkKey && !pendingCheck && busy !== "draft";
  const totalFacts = demo?.facts.length ?? 0;
  const syncedTime = syncedAt && new Date(syncedAt).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });

  let progress: string | null = null;
  if (pendingCheck) {
    const target = firstName(recipientById(pendingCheck.recipientId)?.name);
    progress =
      outcome && outcome.recipientId !== pendingCheck.recipientId
        ? `Was for ${firstName(outcomeRecipient?.name)} · checking for ${target}… (about 5s)`
        : `Checking for ${target}… (about 5s)`;
  } else if (busy === "draft") {
    progress = "Writing a safe draft… (about 10s)";
  }

  return (
    <div className="page">
      <header className="hero">
        <h1>Parsel</h1>
        <p className="tagline">Same sentence. Different recipient. Different verdict.</p>
        <p className="sub">
          Checks your email against what each recipient may know from your meetings. Nothing is sent.
        </p>
        <p className="try">Try it: ① Check for Rachel → blocked ② Switch to Daniel → clear</p>
      </header>

      {error && (
        <div className="banner error" role="alert">
          {error}
        </div>
      )}

      <main className="workspace">
        <section className="panel composer">
          <h2>1. Pick a recipient, then check</h2>
          <div className="send-to">
            <span className="send-to-label">Send to:</span>
            <div className="segments" role="radiogroup" aria-label="Recipient">
              {demo?.recipients.map((r) => {
                const last = verdicts[r.id]?.scope === checkScope ? verdicts[r.id].verdict : null;
                return (
                  <button
                    key={r.id}
                    role="radio"
                    aria-checked={r.id === recipientId}
                    className={`segment ${r.id === recipientId ? "selected" : ""}`}
                    onClick={() => switchRecipient(r.id)}
                  >
                    <span className="who">
                      <strong>{r.name}</strong> · {r.is_external ? "customer" : "your team"}
                      {last && <span className={`mini ${last}`}>{VERDICT_BADGE[last]}</span>}
                    </span>
                    <span className="count">
                      Can know {demo.clearedCount[r.id] ?? 0} of {totalFacts} meeting facts
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          <label className="field">
            Subject
            <input value={subject} onChange={(e) => setSubject(e.target.value)} maxLength={200} />
          </label>
          <label className="field">
            Message
            <textarea value={body} onChange={(e) => setBody(e.target.value)} rows={7} maxLength={1800} />
          </label>

          <div className="actions">
            <button className="primary" disabled={!recipient || !outgoingText || pendingCheck !== null} onClick={() => runCheck()}>
              {pendingCheck ? "Checking…" : "Check before sending"}
            </button>
            <button
              disabled={!recipient || busy !== null}
              onClick={() =>
                run("draft", async () => {
                  const result = await callFunction<DraftResult>("draft", { recipient_id: recipientId });
                  setDraft({ ...result, recipient_id: recipientId });
                  setSubject(result.subject);
                  setBody(result.body);
                })
              }
            >
              {busy === "draft" ? "Writing…" : `Write a safe draft for ${firstName(recipient?.name)} (AI)`}
            </button>
            <button className="link" onClick={() => { setSubject(SAMPLE_SUBJECT); setBody(SAMPLE_BODY); }}>
              Reset text
            </button>
          </div>
          <p className="note">Nothing is ever sent. This demo only checks.</p>

          <div className="chips" aria-label="Try a line">
            <span>Try adding:</span>
            {EXAMPLE_LINES.map((line) => (
              <button key={line} className="chip" onClick={() => setBody((b) => `${b.trimEnd()}\n\n${line}`)}>
                + {line}
              </button>
            ))}
          </div>

          {draft && <DraftInputPanel draft={draft} recipientName={recipientById(draft.recipient_id)?.name ?? ""} />}
        </section>

        <aside className="verdict-slot" ref={verdictSlot} aria-live="polite">
          {progress && <p className="progress">{progress}</p>}
          {!progress && outcome && !outcomeIsCurrent && (
            <div className="banner stale">Out of date: the recipient, text or sharing changed. Check again.</div>
          )}
          {!progress && !outcome && (
            <p className="placeholder">Press Check to see if {firstName(recipient?.name)} may read this.</p>
          )}
          {outcome && (
            <div className={outcomeIsCurrent ? undefined : "dimmed"}>
              {"message" in outcome ? (
                <div className="banner error">{outcome.message}</div>
              ) : (
                outcomeRecipient && (
                  <CheckCard
                    result={outcome.result}
                    recipient={outcomeRecipient}
                    busy={busy !== null || !outcomeIsCurrent}
                    onDecide={(factId, status) => decideShare(factId, outcomeRecipient.id, status)}
                  />
                )
              )}
            </div>
          )}
        </aside>
      </main>

      <section className="panel memory">
        <div className="memory-head">
          <button className="disclosure" aria-expanded={memoryOpen} onClick={() => setMemoryOpen((open) => !open)}>
            <span aria-hidden>{memoryOpen ? "▾" : "▸"}</span> <strong>What Parsel remembers from your meetings</strong> ·{" "}
            {totalFacts} facts · {syncedTime ? `AI read today's meeting at ${syncedTime}` : "Sample data"}
          </button>
          <div className="actions">
            <button
              disabled={busy !== null}
              onClick={() =>
                run("sync", async () => {
                  const result = await callFunction<SyncResult>("sync", {});
                  updateSuggestions(Object.fromEntries(result.facts.map((f) => [f.id, f.suggestions])));
                  setIgnoredLines(result.ignored);
                  updateSyncedAt(new Date().toISOString());
                  setMemoryOpen(true);
                  await refresh();
                })
              }
            >
              {busy === "sync" ? "Reading transcript… about 30s" : "Read today's meeting with AI"}
            </button>
            <button
              className="link"
              disabled={busy !== null}
              onClick={() =>
                run("reset", async () => {
                  await resetDemo(true);
                  updateSuggestions({});
                  setIgnoredLines([]);
                  setDraft(null);
                  setOutcome(null);
                  setVerdicts({});
                  updateSyncedAt(null);
                  await refresh();
                })
              }
            >
              Reset demo
            </button>
          </div>
        </div>

        {memoryOpen && (
          <>
            {syncedTime ? (
              <p className="label-live">
                Live from AI at {syncedTime}. Suggestions don't apply until you confirm them.
              </p>
            ) : (
              <p className="label-prepared">
                Sample data, loaded in advance (not AI). Press "Read today's meeting with AI" to extract it live.
              </p>
            )}

            {busy === "loading" ? (
              <p className="muted">Loading…</p>
            ) : (
              demo && (
                <FactList
                  facts={demo.facts}
                  recipients={demo.recipients}
                  suggestions={suggestions}
                  busy={busy !== null}
                  onDecide={decideShare}
                />
              )
            )}

            {ignoredLines.length > 0 && (
              <details className="ignored">
                <summary>{ignoredLines.length} lines ignored as small talk</summary>
                <ul>
                  {ignoredLines.map((line) => (
                    <li key={line.quote}>
                      “{line.quote}” <span className="muted">({line.reason})</span>
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </>
        )}
      </section>

      <details className="foot">
        <summary>How it works</summary>
        <p>
          Permissions are enforced by Postgres Row Level Security in Supabase; the sentence check is a separate AI call.
          {draft && ` Latest draft log: ${draft.log_id.slice(0, 8)}.`}{" "}
          <a href="https://github.com/jngyoo/parsel" target="_blank" rel="noreferrer">
            Source on GitHub
          </a>
        </p>
      </details>
    </div>
  );
}
