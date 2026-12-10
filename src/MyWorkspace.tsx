import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import {
  createImportKey,
  createMe,
  decideShare,
  deleteMyData,
  ensureSession,
  hasImportKey,
  loadState,
  setExternal,
  syncMeeting,
  type Meeting,
  type ShareStatus,
  type WorkspaceState,
} from "./api";
import { DraftButton, DraftCard, useComposer } from "./Composer";
import { formatTime, meetingStatusText, MeetingCard, MeetingRow, pendingSuggestions, PersonCard, SOURCE_TEXT, type MeetingStatus } from "./components";

const SAVE_KEY_COMMAND = "mkdir -p -m 700 ~/.parsel && (umask 077 && pbpaste > ~/.parsel/import-token)";
const IMPORT_COMMAND = "node scripts/import-meeting.mjs meeting.json";
const NO_RECIPIENTS: WorkspaceState["recipients"] = [];

const message = (err: unknown) => (err instanceof Error ? err.message : String(err));

export default function MyWorkspace() {
  const [state, setState] = useState<WorkspaceState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [keyExists, setKeyExists] = useState(false);
  const [newKey, setNewKey] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [syncingId, setSyncingId] = useState<string | null>(null);
  const [sharingRevision, setSharingRevision] = useState(0);
  const [busy, setBusy] = useState(false);
  const [name, setName] = useState("");
  const syncLoop = useRef(false);
  const composer = useComposer(state?.recipients ?? NO_RECIPIENTS, sharingRevision);

  const refresh = useCallback(async () => {
    const next = await loadState();
    setState(next);
    setSharingRevision((r) => r + 1);
    return next;
  }, []);

  const syncOne = useCallback(
    async (meetingId: string) => {
      setSyncingId(meetingId);
      try {
        await syncMeeting(meetingId);
      } catch (err) {
        setError(`Sync failed. ${message(err)}`);
      } finally {
        setSyncingId(null);
        await refresh();
      }
    },
    [refresh],
  );

  // Pending meetings are synced one at a time, oldest first, so a later meeting can supersede
  // facts from an earlier one. Each meeting is tried once per run; failures wait for Retry.
  const syncPending = useCallback(async () => {
    if (syncLoop.current) return;
    syncLoop.current = true;
    const tried = new Set<string>();
    try {
      for (;;) {
        const next = (await refresh()).meetings.find((m) => m.sync_status === "pending" && !tried.has(m.id));
        if (!next) break;
        tried.add(next.id);
        await syncOne(next.id);
      }
    } finally {
      syncLoop.current = false;
    }
  }, [refresh, syncOne]);

  useEffect(() => {
    (async () => {
      try {
        await ensureSession();
        setKeyExists(await hasImportKey());
        await syncPending();
      } catch (err) {
        setError(message(err));
      }
    })();
  }, [syncPending]);

  async function guarded(task: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await task();
    } catch (err) {
      setError(message(err));
    } finally {
      setBusy(false);
    }
  }

  async function decide(factId: string, recipientId: string, status: ShareStatus) {
    await guarded(async () => {
      await decideShare(factId, recipientId, status);
      await refresh();
    });
  }

  async function saveName(e: FormEvent) {
    e.preventDefault();
    if (!name.trim()) return;
    await guarded(async () => {
      await createMe(name.trim());
      await refresh();
    });
  }

  async function createKey() {
    await guarded(async () => {
      setNewKey(await createImportKey());
      setKeyExists(true);
      setCopied(false);
    });
  }

  async function deleteAll() {
    if (!confirm("Delete all your meetings, people, facts, drafts and your import key? This cannot be undone.")) return;
    await guarded(async () => {
      await deleteMyData();
      composer.clearWork();
      setNewKey(null);
      setKeyExists(false);
      await refresh();
    });
  }

  if (error && !state) return <p className="page inline-error">{error} Reload the page to try again.</p>;
  if (!state) return <p className="page muted">Loading…</p>;

  const me = state.people.find((p) => p.person_key === "me");
  const newestFirst = [...state.meetings].reverse();
  const latest: Meeting | undefined = newestFirst[0];
  const statusOf = (m: Meeting): MeetingStatus => (m.id === syncingId ? "syncing" : m.sync_status);
  // Confirm suggestions applies only to the facts shown on the latest meeting card.
  const pending = pendingSuggestions(state.facts.filter((f) => f.source_meeting_id === latest?.id), state.suggestions);
  const factContext = { facts: state.facts, meetings: state.meetings, recipients: state.recipients, suggestions: state.suggestions, busy, onDecide: decide };

  const connect = (
    <section className="card connect" aria-label="Connect">
      <h2>Connect Granola / Wispr Flow</h2>
      <p className="muted">
        Only meetings in a folder named “Parsel” in Granola or Wispr Flow are imported. Their transcripts are sent to Supabase, where they are
        stored, and to the Anthropic API, which extracts facts, drafts updates and checks messages.
      </p>
      {newKey ? (
        <>
          <p>Copy this import key now. It is shown only once.</p>
          <div className="key-row">
            <code>{newKey}</code>
            <button onClick={() => navigator.clipboard.writeText(newKey).then(() => setCopied(true), () => setError("Copy failed. Select the key and copy it manually."))}>
              {copied ? "Copied" : "Copy"}
            </button>
          </div>
          <p>Then save it from your clipboard:</p>
          <pre>{SAVE_KEY_COMMAND}</pre>
          <p className="muted">
            Each meeting is imported with <code>{IMPORT_COMMAND}</code> and appears here on the next reload.
          </p>
        </>
      ) : (
        <button className={keyExists ? "" : "primary"} disabled={busy} onClick={createKey}>
          {keyExists ? "Create a new import key (replaces the current one)" : "Create import key"}
        </button>
      )}
    </section>
  );

  return (
    <div className="page">
      <header className="top">
        <p className="brand">Parsel · My workspace</p>
        <h1>Your meetings. Each person's right update.</h1>
        <p className="sub">Meetings you import are synced automatically. Nothing is shared with anyone until you approve it.</p>
      </header>

      {error && (
        <p className="inline-error" role="alert">
          {error}
        </p>
      )}

      {!me ? (
        <form className="card connect" onSubmit={saveName}>
          <label htmlFor="me-name">Your name as it appears in your meetings</label>
          <div className="key-row">
            <input id="me-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={120} autoFocus />
            <button className="primary" disabled={busy || !name.trim()}>
              Continue
            </button>
          </div>
        </form>
      ) : (
        <>
          {latest && keyExists && !newKey ? (
            <details className="connect-settings">
              <summary>Import settings</summary>
              {connect}
            </details>
          ) : (
            connect
          )}

          {latest && (
            <>
              <MeetingCard
                {...factContext}
                meeting={latest}
                people={state.people}
                eyebrow={`Latest meeting · ${SOURCE_TEXT[latest.source]} · ${meetingStatusText(statusOf(latest))}`}
                syncState={
                  latest.id === syncingId
                    ? { status: "running" }
                    : latest.sync_status === "failed"
                      ? { status: "error", message: latest.sync_error ?? undefined }
                      : { status: "idle" }
                }
                source={null}
                primary={latest.sync_status === "failed"}
                onSync={latest.id === syncingId || latest.sync_status === "failed" ? () => guarded(() => syncOne(latest.id)) : null}
                syncLabel="Retry"
                onConfirmSuggestions={
                  pending.length
                    ? () =>
                        guarded(async () => {
                          for (const s of pending) await decideShare(s.factId, s.recipient_id, s.status);
                          await refresh();
                        })
                    : null
                }
              />
              {newestFirst.length > 1 && (
                <ul className="meeting-rows" aria-label="Earlier meetings">
                  {newestFirst.slice(1).map((m) => (
                    <MeetingRow key={m.id} meeting={m} status={statusOf(m)} busy={busy || syncingId !== null} onRetry={() => guarded(() => syncOne(m.id))} />
                  ))}
                </ul>
              )}
            </>
          )}

          {state.recipients.length > 0 && (
            <main className="work">
              <section className="people" aria-label="People">
                <div className="people-grid" role="radiogroup" aria-label="Recipient">
                  {state.recipients.map((person) => (
                    <PersonCard
                      key={person.id}
                      {...factContext}
                      person={person}
                      selected={person.id === composer.recipientId}
                      usedFactIds={composer.draft?.recipient_id === person.id ? new Set(composer.draft.used_fact_ids) : new Set()}
                      onSelect={() => composer.selectRecipient(person.id)}
                      onToggleExternal={() =>
                        guarded(async () => {
                          await setExternal(person.id, !person.is_external);
                          await refresh();
                        })
                      }
                      emptyText={`Nothing remembered with ${person.name} yet.`}
                    />
                  ))}
                </div>
                <DraftButton composer={composer} primary={!composer.draft} />
              </section>

              <DraftCard
                composer={composer}
                facts={state.facts}
                recipients={state.recipients}
                newMeeting={latest}
                newMeetingLabel={latest ? `${latest.title} (${formatTime(latest.held_at)})` : "the latest meeting"}
                primaryCheck={Boolean(composer.draft)}
              />
            </main>
          )}
        </>
      )}

      <footer className="foot">
        <button className="link" disabled={busy || syncingId !== null} onClick={deleteAll}>
          Delete all my data
        </button>
        <span>Sharing rules are enforced by Postgres Row Level Security in Supabase.</span>
        <a href="/">Demo</a>
        <a href="https://github.com/jngyoo/parsel" target="_blank" rel="noreferrer">
          Source
        </a>
      </footer>
    </div>
  );
}
