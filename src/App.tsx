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
import { CheckCard, DraftInputPanel, FactList } from "./components";

const SAMPLE_SUBJECT = "HB Bank: update before Friday's pricing call";
const SAMPLE_BODY = `Hi Rachel,

Quick update before our pricing call on Friday, December 11:
- Go-live moves from January 15 to January 22 after one extra week of QA.
- SAML SSO is still green in your sandbox.

We can go as low as 80% of list.

Best,
Minho`;

const EXAMPLE_LINES = [
  "We can go as low as 80% of list.",
  "Our floor is roughly $144K a year.",
  "We could add a dedicated engineer for your first 30 days.",
  "Happy to walk through pricing options on Friday.",
];

type Mode = "prepared" | "synced" | "pre_sync";
type CheckState =
  | { status: "idle" }
  | { status: "running"; key: string }
  | { status: "done"; key: string; result: CheckResult }
  | { status: "error"; key: string; message: string };

const MODE_KEY = "parsel.mode";
const SUGGESTIONS_KEY = "parsel.suggestions";

export default function App() {
  const [demo, setDemo] = useState<DemoState | null>(null);
  const [mode, setMode] = useState<Mode>(() => (localStorage.getItem(MODE_KEY) as Mode) ?? "prepared");
  const [suggestions, setSuggestions] = useState<Record<string, Suggestion[]>>(
    () => JSON.parse(localStorage.getItem(SUGGESTIONS_KEY) ?? "{}"),
  );
  const [sharingRevision, setSharingRevision] = useState(0);
  const [recipientId, setRecipientId] = useState<string>("");
  const [subject, setSubject] = useState(SAMPLE_SUBJECT);
  const [body, setBody] = useState(SAMPLE_BODY);
  const [draft, setDraft] = useState<(DraftResult & { recipient_id: string }) | null>(null);
  const [check, setCheck] = useState<CheckState>({ status: "idle" });
  const [busy, setBusy] = useState<"loading" | "draft" | "sync" | "reset" | "share" | null>("loading");
  const [error, setError] = useState<string | null>(null);
  const [ignoredLines, setIgnoredLines] = useState<SyncResult["ignored"]>([]);

  const outgoingText = `${subject}\n\n${body}`.trim();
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
        updateMode("prepared");
      }
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function updateMode(next: Mode) {
    setMode(next);
    localStorage.setItem(MODE_KEY, next);
  }

  function updateSuggestions(next: Record<string, Suggestion[]>) {
    setSuggestions(next);
    localStorage.setItem(SUGGESTIONS_KEY, JSON.stringify(next));
  }

  async function runCheck(forRecipientId = recipientId) {
    if (!outgoingText) return;
    const key = `${forRecipientId}|${sharingRevision}|${outgoingText}`;
    setCheck({ status: "running", key });
    try {
      const result = await callFunction<CheckResult>("check", { recipient_id: forRecipientId, body: outgoingText });
      // A response for an older recipient/text/sharing state is dropped instead of shown as current.
      if (latestCheckKey.current === key) setCheck({ status: "done", key, result });
    } catch (err) {
      if (latestCheckKey.current === key) setCheck({ status: "error", key, message: err instanceof Error ? err.message : String(err) });
    }
  }

  function switchRecipient(id: string) {
    if (id === recipientId) return;
    const hadCheck = check.status === "done" || check.status === "error";
    setRecipientId(id);
    latestCheckKey.current = `${id}|${sharingRevision}|${outgoingText}`;
    if (hadCheck) void runCheck(id);
  }

  async function decideShare(factId: string, forRecipientId: string, status: ShareStatus) {
    await run("share", async () => {
      await confirmShare(factId, forRecipientId, status);
      await refresh();
    });
  }

  const recipient = demo?.recipients.find((r) => r.id === recipientId);
  const currentCheck = check.status !== "idle" && check.key === checkKey ? check : null;
  const staleCheck = check.status !== "idle" && check.key !== checkKey && check.status !== "running";
  const totalFacts = demo?.facts.length ?? 0;

  return (
    <div className="page">
      <header className="hero">
        <h1>Parsel</h1>
        <p className="tagline">Same sentence. Different recipient. Different verdict.</p>
        <p className="sub">
          Parsel remembers what was said in your meetings and who is allowed to hear it, then checks your email before you
          send it.
        </p>
      </header>

      {error && (
        <div className="banner error" role="alert">
          {error}
        </div>
      )}

      <main className="grid">
        <section className="panel composer">
          <h2>1. Write to someone</h2>
          <div className="recipients" role="radiogroup" aria-label="Recipient">
            {demo?.recipients.map((r) => (
              <button
                key={r.id}
                role="radio"
                aria-checked={r.id === recipientId}
                className={`recipient ${r.id === recipientId ? "selected" : ""}`}
                onClick={() => switchRecipient(r.id)}
              >
                <strong>{r.name}</strong>
                <span>
                  {r.role}, {r.org} · {r.is_external ? "client" : "internal"}
                </span>
                <span className="count">Cleared for {demo.clearedCount[r.id] ?? 0} of {totalFacts} facts</span>
              </button>
            ))}
          </div>

          <label className="field">
            Subject
            <input value={subject} onChange={(e) => setSubject(e.target.value)} maxLength={200} />
          </label>
          <label className="field">
            Message
            <textarea value={body} onChange={(e) => setBody(e.target.value)} rows={11} maxLength={1800} />
          </label>

          <div className="chips" aria-label="Try a line">
            <span>Try adding:</span>
            {EXAMPLE_LINES.map((line) => (
              <button key={line} className="chip" onClick={() => setBody((b) => `${b.trimEnd()}\n\n${line}`)}>
                + {line}
              </button>
            ))}
          </div>

          <div className="actions">
            <button
              className="primary"
              disabled={!recipient || !outgoingText || check.status === "running"}
              onClick={() => runCheck()}
            >
              {check.status === "running" ? "Checking…" : "Check before sending"}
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
              {busy === "draft" ? "Drafting…" : `Draft for ${recipient?.name.split(" ")[0] ?? "recipient"} with AI`}
            </button>
            <button className="link" onClick={() => { setSubject(SAMPLE_SUBJECT); setBody(SAMPLE_BODY); }}>
              Restore sample text
            </button>
          </div>
          <p className="note">Nothing is ever sent. This demo only checks.</p>

          {staleCheck && <div className="banner muted">Recipient, text or sharing changed. The last result no longer applies; check again.</div>}
          {currentCheck?.status === "running" && <div className="banner muted">Checking against what {recipient?.name} may know…</div>}
          {currentCheck?.status === "error" && <div className="banner error">{currentCheck.message}</div>}
          {currentCheck?.status === "done" && recipient && (
            <CheckCard
              result={currentCheck.result}
              recipient={recipient}
              busy={busy !== null}
              onDecide={(factId, status) => decideShare(factId, recipient.id, status)}
            />
          )}

          {draft && demo && (
            <DraftInputPanel draft={draft} recipientName={demo.recipients.find((r) => r.id === draft.recipient_id)?.name ?? ""} />
          )}
        </section>

        <section className="panel memory">
          <div className="memory-head">
            <h2>2. What Parsel remembers</h2>
            <div className="actions">
              <button
                disabled={busy !== null}
                onClick={() =>
                  run("sync", async () => {
                    const result = await callFunction<SyncResult>("sync", {});
                    updateSuggestions(Object.fromEntries(result.facts.map((f) => [f.id, f.suggestions])));
                    setIgnoredLines(result.ignored);
                    updateMode("synced");
                    await refresh();
                  })
                }
              >
                {busy === "sync" ? "Reading transcript… (~20s)" : "Sync today's meeting with AI"}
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
                    setCheck({ status: "idle" });
                    updateMode("prepared");
                    await refresh();
                  })
                }
              >
                Reset demo
              </button>
            </div>
          </div>

          {mode === "prepared" && (
            <p className="label-prepared">
              Prepared demo data: today's facts were loaded from a fixed seed, not extracted live. Press Sync to have the AI
              read the transcript now.
            </p>
          )}
          {mode === "synced" && (
            <p className="label-live">
              Extracted live from the transcript. AI suggestions are not permissions: nothing reaches a draft until you
              confirm it.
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
        </section>
      </main>

      <footer className="foot">
        Permissions are enforced by Postgres Row Level Security in Supabase; the sentence check is a separate AI call.{" "}
        <a href="https://github.com/jngyoo/parsel" target="_blank" rel="noreferrer">
          Source on GitHub
        </a>
      </footer>
    </div>
  );
}
