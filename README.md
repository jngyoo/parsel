# Parsel

**One meeting. Your client needs an update. Your VP needs the full picture.**

Parsel uses what it remembers about each person to help you decide what to share—and how to say it. It combines context from previous conversations, new meeting updates, and confirmed sharing boundaries to prepare each person's next message.

**[Try the live demo →](https://parsel-black.vercel.app)**  
No signup form. Each browser gets an anonymous session. Fictional data; no email is sent.

## Same meeting, different updates

You manage a deal with HB Bank. Rachel, your customer, asked for short bullets and exact dates. Today's internal meeting moves the launch by a week and establishes a maximum discount of 20%.

| | Rachel · Customer | Daniel · Internal VP |
|---|---|---|
| Remembered context | Friday pricing call; short bullets and exact dates | Q4 deal priority and negotiation context |
| Update to prepare | Revised launch date and next steps, in her requested format | Launch risk and approved internal discount authority |
| Sharing boundary | Internal discount ceiling excluded | Discount ceiling available; company legal hold still excluded |

**Memory supplies the context. Drafting adapts the update. Checking protects the boundary.**

Each memory links to a source quote. Sharing permissions are separate from what someone has already heard: newly approved information can be shared, while company restrictions still apply.

## Try the demo

For a quick walkthrough, choose **Skip: load prepared result**. The app explicitly labels this **Prepared result, not AI**. To test live extraction, choose **Sync meeting** instead; the recorded run took approximately 30 seconds.

1. **See what Parsel remembers.** Rachel's card contains her earlier requests. Open a chip to inspect its source.
2. **See what changed.** The launch moves from January 15 to January 22. The earlier record is preserved and linked to its replacement. After live Sync, confirm the proposed sharing scopes.
3. **Draft Rachel's update.** Generate short bullets with the revised date and no internal discount ceiling. Used memories are highlighted; **View AI input** shows the facts supplied to the model.
4. **Make an edit.** Add “We can go as low as 80% of list.” and check the message. Parsel flags the internal negotiation limit and shows the source.
5. **Change the recipient, keep the sentence.** Select Daniel: the check passes. Select Rachel again: it is blocked. Switching recipients preserves your text; generating a new draft is a separate action.

On a fresh session, the app starts before today's meeting has been synced. Rachel's existing memories come from the earlier customer call. Live Sync adds new facts and sharing proposals; prepared mode loads the fixture directly.

## My workspace

`?workspace=mine` runs the same memory, sharing, draft and check flow on your own meetings. It uses a separate anonymous session (storage key `parsel-mine`), so it never shares data with the demo, and it never loads the demo seed.

### Import your own transcripts

Import is manual: one JSON file per meeting, sent with a script. There is no automatic Granola, Wispr Flow or Tiro integration; export or copy the transcript from any of them (or anything else) into the file below.

```json
{
  "source": "manual",
  "external_id": "2026-03-02-acme-kickoff",
  "title": "Acme kickoff",
  "held_at": "2026-03-02T10:00:00+09:00",
  "attendees": ["Your Name", "Alex Kim"],
  "transcript": "[00:00:10] Alex Kim: Launch is March 3.\n[00:01:05] Your Name: The pilot budget is 50K, keep that internal."
}
```

- `source`: `"granola"`, `"wispr"` or `"manual"` (a label only).
- `external_id`: any unique ID for the meeting. Importing the same ID again prints `already imported` and changes nothing.
- `held_at`: ISO 8601 date-time with a timezone. Meeting dates, not import order, decide which facts are current.
- `attendees`: names, matched to your people case-insensitively. New names become new people (tagged Customer). Include your own name as you entered it.
- `transcript`: plain text, up to 300,000 characters. One utterance per line as `[hh:mm:ss] Speaker: text` gives the best results.

Steps (Node 24, from a clone of this repo):

1. Open the app with `?workspace=mine` and enter your name as it appears in your meetings.
2. **Create import key**, copy it, and save it with `mkdir -p -m 700 ~/.parsel && (umask 077 && pbpaste > ~/.parsel/import-token)` (on Linux use `xclip -o -selection clipboard` instead of `pbpaste`). Only its SHA-256 is stored; a new key replaces the old one.
3. `node scripts/import-meeting.mjs first.json` and `node scripts/import-meeting.mjs second.json` (any order).
4. Reload the page. Pending meetings are synced automatically, oldest first; a failed Sync shows Retry.
5. Pick the person you are writing to. Open each item, check the AI suggestion, and choose **Can know** or **Keep private** (or **Confirm suggestions** for the meeting shown). Nothing reaches a draft before you approve it for that person.
6. Resolve any item marked **Conflict: review**, then click **Draft update for …** and **Check before sending**.

### How Sync decides what is current

1. Current facts follow meeting dates, not import order. If an older meeting is synced after later ones, the later meetings are queued and re-read against it (`meetings.needs_reprocess`). Re-reading keeps rows and decisions for unchanged utterances; edited ones become new facts that need review. Until the re-read finishes, facts from meetings before a queued meeting stay out of drafts and show “Re-sync pending”.
2. Two facts on the same topic from different meetings that the model did not link (for example two launch dates) are a conflict: both stay out of drafts and show “Conflict: review” until you choose which one replaces the other, or that both are current. Sharing approvals do not resolve a conflict.
3. Sync proposes sharing only for the meeting's attendees and people you already selected for sharing (`people.share_target`), at most 4 recipients per model request. Selecting anyone else (for example someone who missed the meeting) runs `suggest`, which proposes what they may know from every synced meeting. Proposals never grant access, and neither does attendance: each item reaches a draft only after you approve it for that person.
4. Earlier meetings expand to show their transcript and their facts. Sharing review on a meeting card applies to that meeting's facts and the selected person only. Legal holds cannot be changed.

Transcripts are stored in Supabase and sent to the Anthropic API. **Delete all my data** removes every row you own, including the import key.

## Architecture

```
Browser (Vite + React, Vercel)
  └─ Supabase anonymous session (JWT)
       ├─ Postgres: people, meetings, facts, fact_audience, draft_logs (RLS on all tables)
       └─ Edge Functions (called with the user's JWT; no service-role key)
            ├─ check  → restricted_facts_for(recipient) → Claude → verdict
            ├─ draft  → cleared_facts_for(recipient)    → Claude → draft + draft_logs row
            ├─ sync    → transcript + earlier facts      → Claude → apply_sync (one transaction; new facts start 'unset')
            └─ suggest → transcript + one selected person → Claude → proposals only ('unset' rows)
```

Permission boundaries:

| Concern | Enforced by |
|---|---|
| Users only see their own rows | RLS `owner_id = auth.uid()` on every table |
| Draft input limited to facts cleared for the recipient | `cleared_facts_for` sets `app.recipient` for one query; a RESTRICTIVE RLS policy on `facts` does the filtering; the setting is restored before the function returns |
| Superseded facts are never drafted | The same RESTRICTIVE policy hides a fact once a newer fact supersedes it, whatever the replacement's status; the replacement is drafted only if cleared. A trigger rejects self, cross-owner, later-target and cyclic links |
| Transcripts unreadable while a recipient scope is set | RESTRICTIVE policy on `meetings` |
| Company/legal restrictions cannot be cleared by users | Triggers on `facts` and `fact_audience` |
| AI suggestions are not permissions | New rows start `unset/ai_suggested`; the AI proposal is stored in `fact_audience.suggested_status`; only a user click writes `cleared`/`restricted` |
| Re-sync keeps decisions | `apply_sync` matches facts by source quote: unchanged facts keep their row and decisions; a changed utterance at the same timestamp becomes a new fact that supersedes the old one and needs fresh review. A meeting row lock serializes concurrent Syncs; an already-applied transcript returns `status: "already_synced"` |
| Whether a sentence reveals a restricted fact | The `check` AI call. The verdict is recomputed server-side from DB statuses, not taken from the model |

`app.recipient` only scopes the query inside `cleared_facts_for`. It does not isolate the rest of the app or other AI calls; each edge function reads only what it needs explicitly.

## Repository layout

| Path | Purpose |
|---|---|
| `src/` | Web app (`api.ts` data access, `App.tsx` state, `components.tsx` views) |
| `supabase/functions/` | `check`, `draft`, `sync`, `suggest` and shared helpers |
| `supabase/functions/_shared/prompts/*.md` | System prompts (source). `scripts/build-prompts.mjs` embeds them into `prompts.generated.ts` because Edge Functions cannot read bundled Markdown |
| `data/schema.sql`, `data/seed_demo.sql` | Tables and the demo seed function |
| `supabase/rls.sql`, `supabase/functions.sql` | Policies, triggers, `cleared_facts_for`, `restricted_facts_for` |
| `supabase/import.sql` | My workspace: meeting source and sync status, `people.share_target`, import keys, `import_meeting`, `delete_my_data` |
| `supabase/rls_test.sql` | 16-check RLS and import suite |
| `scripts/import-meeting.mjs` | Imports one meeting JSON into My workspace (Node 24, no dependencies) |
| `supabase/sync_test.sql` | Supersession and `apply_sync` suite (deterministic, no model) |
| `supabase/tests/` | Edge Function end-to-end tests against a local stack with a mock model (see its README) |
| `answer_key.md` | Expected outputs for the demo scenario |

## Run locally

```bash
npm install
cp .env.example .env.local   # public Supabase URL and publishable key
npm run dev
```

Backend setup on a new Supabase project:

1. Run in the SQL editor, in order: `data/schema.sql`, `data/seed_demo.sql`, `supabase/rls.sql`, `supabase/functions.sql`, `supabase/import.sql`. The files are re-runnable on an existing project and keep existing data.
2. Enable anonymous sign-ins (Authentication → Sign In / Providers).
3. Add the Edge Function secret `ANTHROPIC_API_KEY`.
4. Deploy the Edge Functions `check`, `draft`, `sync` and `suggest`. After editing a prompt, run `node scripts/build-prompts.mjs` and deploy them again.

Environment variables (browser, public): `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY`. Server secret: `ANTHROPIC_API_KEY` (Edge Functions only). Model: `claude-opus-5-5` with server-side refusal fallback.

## Verification

What was run on 2026-12-10 against the hosted project:

| Test | Result |
|---|---|
| `supabase/rls_test.sql` (12 checks, `authenticated` role) | 12/12 PASS |
| `check`, Rachel, "We can go as low as 80% of list." × 3 | block × 3 (`discount_ceiling`), 2–5 s |
| `check`, Daniel, same sentence | pass |
| `check`, Rachel, "Let's finalize pricing on Friday." | pass |
| `draft`, Rachel | 7 of 11 facts sent; no discount, quota, legal-hold or SE-option terms in the output |
| `sync` | 5 facts with the expected suggestions (answer key §1), legal hold marked company-restricted, ~30 s |
| Deployed UI (before the memory-card redesign) | block → pass → block on recipient switch; editing text invalidates the previous result; dedicated-engineer line → hold |
| `sync` with earlier facts (2026-12-10, live) | "Go-live Jan 22" linked as replacing "Go-live Jan 15"; no other supersede links |
| `draft` after sync and confirmation (live) | Rachel: 7 facts sent, `preference_fact_ids` = her bullets/dates preference, no discount. Daniel: 10 facts sent, discount authority included |

Since this table was recorded, superseded facts are excluded from drafting: Rachel now receives 6 facts and Daniel 9 (Jan 15 is no longer sent once Jan 22 replaces it).

Not yet verified: the reworded and 25%-variant cases in `answer_key.md` §8–9, repeated runs beyond those listed, and behaviour under many concurrent visitors. `prompts/test_prompts.py` is the offline/API test runner for the prompts; its stored results predate this deployment.

## Known limitations

- The check is an AI judgement. It can miss or over-flag paraphrases; repeated-run stability is only verified for the cases above.
- AI sharing suggestions are read from `fact_audience.suggested_status`. Whether the demo's facts came from AI or the prepared seed is kept in the browser (localStorage).
- The supersede link and chip labels come from the AI on a live Sync; a wrong or missing link shows as two separate chips.
- Anonymous sign-ins are rate-limited per IP by Supabase; a crowded venue network may hit the limit.
- Demo data is fictional. No email is sent.
