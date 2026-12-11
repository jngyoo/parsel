import { useCallback, useEffect, useRef, useState } from "react";
import { decideShare, ensureSession, loadState, resetDemo, syncMeeting, SYNC_MEETING_KEY, type ShareStatus, type WorkspaceState } from "./api";
import { DraftButton, DraftCard, useComposer } from "./Composer";
import { MeetingCard, PersonCard, pendingSuggestions, type SyncSource, type SyncState } from "./components";

const LEAK_EXAMPLE = "We can go as low as 80% of list.";
const SYNC_SOURCE_KEY = "parsel.syncSource";
const NO_RECIPIENTS: WorkspaceState["recipients"] = [];

function stored<T>(key: string, fallback: T): T {
  return JSON.parse(localStorage.getItem(key) ?? "null") ?? fallback;
}

function store(key: string, value: unknown) {
  if (value === null) localStorage.removeItem(key);
  else localStorage.setItem(key, JSON.stringify(value));
}

export default function App() {
  const [demo, setDemo] = useState<WorkspaceState | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [syncSource, setSyncSource] = useState<SyncSource | null>(() => stored(SYNC_SOURCE_KEY, null));
  const [syncState, setSyncState] = useState<SyncState>({ status: "idle" });
  const [sharingRevision, setSharingRevision] = useState(0);
  const [busy, setBusy] = useState(false);
  const composer = useComposer(demo?.recipients ?? NO_RECIPIENTS, sharingRevision);

  const refresh = useCallback(async () => {
    const state = await loadState();
    setDemo(state);
    setSharingRevision((r) => r + 1);
    return state;
  }, []);

  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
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

  function updateSyncSource(next: SyncSource | null) {
    setSyncSource(next);
    store(SYNC_SOURCE_KEY, next);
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

  async function sync(meetingId: string) {
    setSyncState({ status: "running" });
    try {
      const result = await syncMeeting(meetingId);
      updateSyncSource({ kind: "ai", at: new Date().toISOString() });
      // An unchanged transcript leaves the facts as they were, so the draft in progress stays.
      if (result.status !== "already_synced") composer.clearWork();
      await refresh();
      setSyncState({ status: "idle" });
    } catch (err) {
      setSyncState({ status: "error", message: err instanceof Error ? err.message : String(err) });
    }
  }

  async function reset(withTodaysFacts: boolean) {
    await guarded(async () => {
      await resetDemo(withTodaysFacts);
      updateSyncSource(withTodaysFacts ? { kind: "prepared", at: new Date().toISOString() } : null);
      setSyncState({ status: "idle" });
      composer.clearWork();
      await refresh();
    });
  }

  async function decide(factId: string, forRecipientId: string, status: ShareStatus) {
    await guarded(async () => {
      await decideShare(factId, forRecipientId, status);
      await refresh();
    });
  }

  if (loadError && !demo) return <p className="page inline-error">{loadError} Reload the page to try again.</p>;
  if (!demo) return <p className="page muted">Loading…</p>;

  const meeting = demo.meetings.find((m) => m.meeting_key === SYNC_MEETING_KEY);
  const synced = demo.facts.some((f) => f.source_meeting_id === meeting?.id);
  const pending = pendingSuggestions(demo.facts, demo.suggestions);
  const factContext = { facts: demo.facts, meetings: demo.meetings, recipients: demo.recipients, suggestions: demo.suggestions, busy, onDecide: decide };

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
          onSync={() => sync(meeting.id)}
          onLoadPrepared={() => reset(true)}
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
      )}

      <main className="work">
        <section className="people" aria-label="People">
          <div className="people-grid" role="radiogroup" aria-label="Recipient">
            {demo.recipients.map((person) => (
              <PersonCard
                key={person.id}
                {...factContext}
                person={person}
                selected={person.id === composer.recipientId}
                usedFactIds={composer.draft?.recipient_id === person.id ? new Set(composer.draft.used_fact_ids) : new Set()}
                onSelect={() => composer.selectRecipient(person.id)}
              />
            ))}
          </div>
          <DraftButton composer={composer} primary={synced && !composer.draft} />
        </section>

        <DraftCard
          composer={composer}
          facts={demo.facts}
          recipients={demo.recipients}
          newMeeting={meeting}
          newMeetingLabel="today's meeting"
          primaryCheck={synced && Boolean(composer.draft)}
          example={LEAK_EXAMPLE}
        />
      </main>

      <footer className="foot">
        <button className="link" disabled={busy || syncState.status === "running"} onClick={() => reset(false)}>
          Reset demo
        </button>
        <span>Sharing rules are enforced by Postgres Row Level Security in Supabase.</span>
        <a href="?workspace=mine">My workspace</a>
        <a href="https://github.com/jngyoo/parsel" target="_blank" rel="noreferrer">
          Source
        </a>
      </footer>
    </div>
  );
}
