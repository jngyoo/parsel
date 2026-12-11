import { useState, type ReactNode } from "react";
import type { CheckResult, DraftResult, Fact, Finding, Meeting, Person, ShareStatus, Suggestion } from "./api";

const POLICY_EXCERPT = `CREATE POLICY facts_recipient_scope_restrictive ON public.facts
  AS RESTRICTIVE FOR SELECT TO authenticated
  USING (
    NULLIF(current_setting('app.recipient', true), '') IS NULL
    OR (company_restriction = false AND EXISTS (
      SELECT 1 FROM public.fact_audience fa
      WHERE fa.fact_id = facts.id AND fa.owner_id = auth.uid()
        AND fa.recipient_id = NULLIF(current_setting('app.recipient', true), '')::uuid
        AND fa.status = 'cleared')));`;

const SHARE_TEXT: Record<ShareStatus, string> = { cleared: "Can know", restricted: "Private", unset: "Needs approval" };
const RESYNC_MARKER: Marker = { kind: "hold", text: "Re-sync pending" };
const CONFLICT_MARKER: Marker = { kind: "hold", text: "Conflict: review" };

export function firstName(name: string | undefined) {
  return name?.split(" ")[0] ?? "";
}

export function formatTime(iso: string) {
  return new Date(iso).toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZone: "Asia/Seoul",
  });
}

function Avatar({ name, size }: { name: string; size: number }) {
  const initials = name.split(" ").map((part) => part[0]).join("").slice(0, 2);
  return (
    <span className="avatar" style={{ width: size, height: size, fontSize: size * 0.4 }} title={name}>
      {initials}
    </span>
  );
}

// "Go-live Jan 15" replaced by "Go-live Jan 22" renders as "Go-live ~Jan 15~ → Jan 22".
function ChangeLabel({ from, to }: { from: string; to: string }) {
  const a = from.split(" ");
  const b = to.split(" ");
  let shared = 0;
  while (shared < a.length - 1 && shared < b.length - 1 && a[shared] === b[shared]) shared++;
  const prefix = a.slice(0, shared).join(" ");
  return (
    <>
      {prefix && `${prefix} `}
      <s>{a.slice(shared).join(" ")}</s> → {b.slice(shared).join(" ")}
    </>
  );
}

type Marker = { kind: "hold" | "private" | "new"; text: string };
type ChipItem = { fact: Fact; previous?: Fact; markers: Marker[]; used?: boolean };

export type FactContext = {
  facts: Fact[];
  meetings: Meeting[];
  recipients: Person[];
  suggestions: Record<string, Suggestion[]>;
  busy: boolean;
  onDecide: (factId: string, recipientId: string, status: ShareStatus) => void;
  onResolveConflict?: (factId: string, otherId: string, replace: boolean) => void;
};

function FactSource(props: FactContext & { fact: Fact; previous?: Fact }) {
  const { fact, previous } = props;
  const meetingTitle = (id: string) => props.meetings.find((m) => m.id === id)?.title ?? "";
  return (
    <div className="source">
      <p className="source-meta">
        {fact.speaker} · {formatTime(fact.spoken_at)} · {meetingTitle(fact.source_meeting_id)}
      </p>
      <blockquote>“{fact.quote}”</blockquote>
      {fact.awaiting_resync && (
        <p className="source-meta">
          An earlier meeting was added after a later one was synced. This item is left out of drafts until the later meetings are re-read, in
          case one of them replaces it.
        </p>
      )}
      {fact.conflicts_with.map((id) => {
        const other = props.facts.find((f) => f.id === id);
        if (!other) return null;
        // Same order as public.resolve_fact_conflict: meeting date, then utterance time, then id.
        const order = (f: Fact) => [Date.parse(props.meetings.find((m) => m.id === f.source_meeting_id)?.held_at ?? ""), Date.parse(f.spoken_at)];
        const [a, b] = [order(fact), order(other)];
        const factIsNewer = a[0] !== b[0] ? a[0] > b[0] : a[1] !== b[1] ? a[1] > b[1] : fact.id > other.id;
        const [older, newer] = factIsNewer ? [other, fact] : [fact, other];
        return (
          <div key={id} className="conflict">
            <p className="source-meta">
              Conflicts with “{other.label}” ({meetingTitle(other.source_meeting_id)}, {formatTime(other.spoken_at)}). Both are left out of
              drafts until you resolve it; sharing approvals do not resolve it.
            </p>
            {props.onResolveConflict && (
              <span className="share-actions">
                <button disabled={props.busy} onClick={() => props.onResolveConflict!(fact.id, id, true)}>
                  “{newer.label}” replaces “{older.label}”
                </button>
                <button disabled={props.busy} onClick={() => props.onResolveConflict!(fact.id, id, false)}>
                  Both are current
                </button>
              </span>
            )}
          </div>
        );
      })}
      {previous && (
        <p className="source-meta">
          Replaces “{previous.label}” ({meetingTitle(previous.source_meeting_id)}, {formatTime(previous.spoken_at)}). The
          earlier record is kept.
        </p>
      )}
      <ul className="share-rows">
        {props.recipients.map((r) => {
          const status = fact.audience[r.id] ?? "unset";
          const suggestion = props.suggestions[fact.id]?.find((s) => s.recipient_id === r.id);
          return (
            <li key={r.id}>
              <span className="share-name">{firstName(r.name)}</span>
              <span className={`share ${fact.company_restriction ? "restricted" : status}`}>
                {fact.company_restriction ? "Legal hold" : SHARE_TEXT[status]}
              </span>
              {status === "unset" && !fact.company_restriction && (
                <span className="share-actions">
                  {suggestion && suggestion.status !== "unset" && (
                    <em title={suggestion.reason}>AI suggests: {SHARE_TEXT[suggestion.status]}</em>
                  )}
                  <button disabled={props.busy} onClick={() => props.onDecide(fact.id, r.id, "cleared")}>
                    Can know
                  </button>
                  <button disabled={props.busy} onClick={() => props.onDecide(fact.id, r.id, "restricted")}>
                    Keep private
                  </button>
                </span>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

export type PendingSuggestion = Suggestion & { factId: string };

// AI proposals the user has not decided yet (company restrictions are never proposable).
export function pendingSuggestions(facts: Fact[], suggestions: Record<string, Suggestion[]>): PendingSuggestion[] {
  return facts.flatMap((fact) =>
    (suggestions[fact.id] ?? [])
      .filter((s) => !fact.company_restriction && s.status !== "unset" && fact.audience[s.recipient_id] === "unset")
      .map((s) => ({ factId: fact.id, ...s })),
  );
}

function ChipList(props: FactContext & { items: ChipItem[]; empty: ReactNode }) {
  const [openId, setOpenId] = useState<string | null>(null);
  const open = props.items.find((item) => item.fact.id === openId);
  if (props.items.length === 0) return <p className="empty">{props.empty}</p>;
  return (
    <>
      <div className="chips">
        {props.items.map(({ fact, previous, markers, used }) => (
          <button
            key={fact.id}
            className={`chip ${fact.id === openId ? "open" : ""} ${used ? "used" : ""}`}
            aria-expanded={fact.id === openId}
            title={used ? "Used in the current draft" : undefined}
            onClick={() => setOpenId((id) => (id === fact.id ? null : fact.id))}
          >
            {previous ? <ChangeLabel from={previous.label} to={fact.label} /> : fact.label}
            {markers.map((m) => (
              <span key={m.text} className={`marker ${m.kind}`}>
                {m.text}
              </span>
            ))}
          </button>
        ))}
      </div>
      {open && <FactSource {...props} fact={open.fact} previous={open.previous} />}
    </>
  );
}

export type SyncState = { status: "idle" | "running" | "error"; message?: string };
export type SyncSource = { kind: "ai" | "prepared"; at: string };

export function MeetingCard(
  props: FactContext & {
    meeting: Meeting;
    people: Person[];
    syncState: SyncState;
    source: SyncSource | null;
    primary: boolean;
    onSync: (() => void) | null;
    onLoadPrepared?: () => void;
    onConfirmSuggestions: (() => void) | null;
    eyebrow?: string;
    syncLabel?: string;
    sharingNote?: ReactNode;
  },
) {
  const { meeting } = props;
  const byId = new Map(props.facts.map((f) => [f.id, f]));
  const fromMeeting = props.facts.filter((f) => f.source_meeting_id === meeting.id);
  const attendees = props.people.filter((p) => meeting.attendee_ids.includes(p.id));
  const running = props.syncState.status === "running";

  const items: ChipItem[] = fromMeeting.map((fact) => {
    const markers: Marker[] = [];
    if (fact.awaiting_resync) markers.push(RESYNC_MARKER);
    if (fact.conflicts_with.length) markers.push(CONFLICT_MARKER);
    if (fact.company_restriction) markers.push({ kind: "private", text: "Legal hold" });
    else if (props.recipients.some((r) => (fact.audience[r.id] ?? "unset") === "unset"))
      markers.push({ kind: "hold", text: "Needs approval" });
    return { fact, previous: fact.supersedes_fact_id ? byId.get(fact.supersedes_fact_id) : undefined, markers };
  });

  return (
    <section className="card meeting">
      <div className="meeting-head">
        <div className="meeting-id">
          <p className="eyebrow">{props.eyebrow ?? "Today's meeting"}</p>
          <h2>{meeting.title}</h2>
          <div className="meeting-meta">
            <span className="avatars">
              {attendees.map((p) => (
                <Avatar key={p.id} name={p.name} size={24} />
              ))}
            </span>
            {attendees.map((p) => firstName(p.name)).join(", ")} · {formatTime(meeting.held_at)}
          </div>
        </div>
        <div className="meeting-actions">
          {props.onSync && (
            <button className={props.primary ? "primary" : ""} disabled={running || props.busy} onClick={props.onSync}>
              {running ? (
                <>
                  <span className="spinner" aria-hidden /> Reading transcript… about 30s
                </>
              ) : (
                props.syncLabel ?? (fromMeeting.length ? "Sync again" : "Sync meeting")
              )}
            </button>
          )}
          {props.onLoadPrepared && !running && fromMeeting.length === 0 && (
            <button className="link" disabled={props.busy} onClick={props.onLoadPrepared}>
              Skip: load prepared result
            </button>
          )}
        </div>
      </div>

      {props.syncState.status === "error" && (
        <p className="inline-error" role="alert">
          Sync failed. {props.syncState.message} {props.onLoadPrepared ? "Try again, or load the prepared result." : "Retry, or reload the page."}
        </p>
      )}

      {fromMeeting.length > 0 && (
        <div className="changes">
          <p className="changes-head">
            What changed
            {props.source && (
              <span className={`source-tag ${props.source.kind}`}>
                {props.source.kind === "ai"
                  ? `Read by AI at ${new Date(props.source.at).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })}`
                  : "Prepared result, not AI"}
              </span>
            )}
          </p>
          {props.sharingNote && <p className="muted sharing-note">{props.sharingNote}</p>}
          <ChipList {...props} items={items} empty={null} />
          {props.onConfirmSuggestions && (
            <p className="suggest-row">
              AI suggested who can know each item. Nothing is shared until you confirm.
              <button disabled={props.busy} onClick={props.onConfirmSuggestions}>
                Confirm suggestions
              </button>
            </p>
          )}
        </div>
      )}

      <details className="transcript">
        <summary>View transcript</summary>
        <pre>{meeting.raw_transcript}</pre>
      </details>
    </section>
  );
}

export const SOURCE_TEXT: Record<Meeting["source"], string> = { demo: "Demo", granola: "Granola", wispr: "Wispr Flow", manual: "Imported" };

export type MeetingStatus = Meeting["sync_status"] | "syncing";

export function meetingStatusText(status: MeetingStatus) {
  return { pending: "Waiting to sync", syncing: "Syncing…", synced: "Synced", failed: "Sync failed" }[status];
}

// One collapsed row for an older meeting: source, title, date, sync status and Retry when it failed.
// The title expands the meeting's full card (source transcript and sharing review).
export function MeetingRow(props: {
  meeting: Meeting;
  status: MeetingStatus;
  busy: boolean;
  expanded: boolean;
  onToggle: () => void;
  onRetry: () => void;
}) {
  const { meeting, status } = props;
  return (
    <li className="meeting-row">
      <button className="link meeting-toggle" aria-expanded={props.expanded} onClick={props.onToggle}>
        <span aria-hidden>{props.expanded ? "▾" : "▸"}</span> <strong>{meeting.title}</strong>
      </button>
      <span className="muted">{SOURCE_TEXT[meeting.source]}</span>
      <span className="muted">{formatTime(meeting.held_at)}</span>
      <span className={`sync-status ${status}`} title={meeting.sync_error ?? undefined}>
        {status === "syncing" && <span className="spinner" aria-hidden />} {meetingStatusText(status)}
      </span>
      {status === "failed" && (
        <button disabled={props.busy} onClick={props.onRetry}>
          Retry
        </button>
      )}
    </li>
  );
}

export function PersonCard(
  props: FactContext & {
    person: Person;
    selected: boolean;
    usedFactIds: Set<string>;
    onSelect: () => void;
    onToggleExternal?: () => void;
    emptyText?: string;
    // Also show facts approved for this person that they did not hear (e.g. they missed the meeting).
    includeCleared?: boolean;
  },
) {
  const { person } = props;
  const byId = new Map(props.facts.map((f) => [f.id, f]));
  const superseded = new Set(props.facts.flatMap((f) => (f.supersedes_fact_id ? [f.supersedes_fact_id] : [])));

  // What this person heard (a replaced fact shows through its replacement), plus replacements
  // of things they heard that nobody has told them yet.
  const updates = props.facts.filter(
    (f) => f.supersedes_fact_id && byId.get(f.supersedes_fact_id)?.heard_by.includes(person.id) && !f.heard_by.includes(person.id),
  );
  const known = props.facts.filter(
    (f) =>
      !updates.includes(f) &&
      !superseded.has(f.id) &&
      (f.heard_by.includes(person.id) || (props.includeCleared && f.audience[person.id] === "cleared")),
  );
  const items: ChipItem[] = [...updates, ...known].map((fact) => {
    const status = fact.audience[person.id] ?? "unset";
    const markers: Marker[] = [];
    if (updates.includes(fact)) markers.push({ kind: "new", text: "New" });
    if (fact.awaiting_resync) markers.push(RESYNC_MARKER);
    if (fact.conflicts_with.length) markers.push(CONFLICT_MARKER);
    if (fact.company_restriction) markers.push({ kind: "private", text: "Legal hold" });
    else if (status === "unset") markers.push({ kind: "hold", text: "Needs approval" });
    else if (status === "restricted") markers.push({ kind: "private", text: "Private" });
    return {
      fact,
      previous: fact.supersedes_fact_id ? byId.get(fact.supersedes_fact_id) : undefined,
      markers,
      used: props.usedFactIds.has(fact.id),
    };
  });

  const tagClass = `tag ${person.is_external ? "customer" : "team"}`;
  const tagText = person.is_external ? "Customer" : "Your team";
  const roleOrg = [person.role, person.org].filter(Boolean).join(" · ");
  const head = (
    <button className="person-head" role="radio" aria-checked={props.selected} onClick={props.onSelect}>
      <Avatar name={person.name} size={40} />
      <span className="person-id">
        <strong>{person.name}</strong>
        {roleOrg && <span>{roleOrg}</span>}
      </span>
      {!props.onToggleExternal && <span className={tagClass}>{tagText}</span>}
      <span className={`check ${props.selected ? "on" : ""}`} aria-hidden>
        ✓
      </span>
    </button>
  );
  return (
    <article className={`card person ${props.selected ? "selected" : ""}`}>
      {props.onToggleExternal ? (
        <div className="person-top">
          {head}
          <button className={tagClass} disabled={props.busy} onClick={props.onToggleExternal} title="Switch between Customer and Your team">
            {tagText}
          </button>
        </div>
      ) : (
        head
      )}
      <ChipList {...props} items={items} empty={props.emptyText ?? `No meetings with ${firstName(person.name)} yet. Sync today's meeting.`} />
    </article>
  );
}

function marked(text: string, findings: Finding[]) {
  const marks = findings
    .flatMap((f) => {
      const start = f.matched_text ? text.indexOf(f.matched_text) : -1;
      return start < 0 ? [] : [{ start, end: start + f.matched_text!.length, kind: f.status === "restricted" ? "block" : "hold" }];
    })
    .sort((a, b) => a.start - b.start);
  const out: ReactNode[] = [];
  let at = 0;
  for (const m of marks) {
    if (m.start < at) continue;
    out.push(text.slice(at, m.start), <mark key={m.start} className={m.kind}>{text.slice(m.start, m.end)}</mark>);
    at = m.end;
  }
  out.push(text.slice(at), "\n");
  return out;
}

// A transparent textarea over a mirrored copy of its text, so flagged phrases are marked in place.
export function MarkedEditor(props: { value: string; onChange: (v: string) => void; findings: Finding[]; placeholder: string }) {
  const [scrollTop, setScrollTop] = useState(0);
  return (
    <div className="editor">
      <div className="editor-mirror" aria-hidden style={{ transform: `translateY(${-scrollTop}px)` }}>
        {marked(props.value, props.findings)}
      </div>
      <textarea
        value={props.value}
        placeholder={props.placeholder}
        onChange={(e) => props.onChange(e.target.value)}
        onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
        maxLength={1800}
        aria-label="Message"
      />
    </div>
  );
}

export function CheckSummary(props: { result: CheckResult; recipient: Person; facts: Fact[] }) {
  const { result } = props;
  const name = firstName(props.recipient.name);
  const [openId, setOpenId] = useState<string | null>(null);
  const title = {
    block: `✕ Blocked for ${name}`,
    hold: `! Needs approval before sending to ${name}`,
    pass: `✓ Clear for ${name}`,
  }[result.verdict];
  return (
    <div className={`verdict ${result.verdict}`} role="status">
      <p className="verdict-title">{title}</p>
      {result.findings.map((finding) => {
        const label = props.facts.find((f) => f.id === finding.fact_id)?.label ?? finding.fact_key;
        return (
          <div key={finding.fact_id} className="finding">
            <p>
              <strong>{finding.company_restriction ? "Legal hold" : label}</strong> · {finding.why}{" "}
              <button className="link" onClick={() => setOpenId((id) => (id === finding.fact_id ? null : finding.fact_id))}>
                {openId === finding.fact_id ? "Hide source" : "View source"}
              </button>
            </p>
            {openId === finding.fact_id && (
              <div className="source">
                <p className="source-meta">
                  {finding.speaker} · {formatTime(finding.spoken_at)} · {finding.meeting_title}
                </p>
                <blockquote>“{finding.quote}”</blockquote>
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

export function AiInput({ draft, facts, recipientName }: { draft: DraftResult; facts: Fact[]; recipientName: string }) {
  const label = (id: string) => facts.find((f) => f.id === id)?.label;
  return (
    <details className="ai-input">
      <summary>View AI input</summary>
      <p className="muted">
        The draft for {recipientName} was written from these {draft.input_facts.length} of {draft.total_fact_count} facts
        only. No transcript and no other fact reached the AI. Draft log {draft.log_id.slice(0, 8)}.
      </p>
      <ul>
        {draft.input_facts.map((fact) => (
          <li key={fact.id}>
            <strong>{label(fact.id) ?? fact.fact_key}</strong>: {fact.text}
            {draft.used_fact_ids.includes(fact.id) && <span className="used-tag">used</span>}
          </li>
        ))}
      </ul>
      <details>
        <summary>How the database filters this</summary>
        <pre>{POLICY_EXCERPT}</pre>
      </details>
    </details>
  );
}
