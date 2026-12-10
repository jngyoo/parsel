# Parsel

Parsel keeps a per-person memory of your meetings: what each person heard, what has changed since, and who each fact may be shared with. It drafts each person's next update from that memory and checks the email before you send it.

- **Memory:** every fact records who heard it, its source quote, and which earlier fact it replaces (`facts.supersedes_fact_id`). A new go-live date is shown as "Go-live Jan ~~15~~ → 22" on the card of everyone who heard the old one; the old row is kept.
- **Drafting:** the AI only receives facts cleared for that recipient. Postgres Row Level Security does the filtering.
- **Check before sending:** a separate AI call decides whether your text reveals a fact the recipient is not cleared for, and shows the source quote. The same sentence can be blocked for a client and fine for your VP.

Live demo: https://parsel-black.vercel.app (no login; each browser gets its own anonymous session). Nothing is ever sent.

## Demo scenario

Fictional deal: Minho (account manager) emails Rachel Lin (client, HB Bank) and Daniel Park (internal VP) after an internal meeting where finance approved a discount floor of 20% off list.

1. First load: Rachel's card shows what she said on the Dec 2 call (short bullets with exact dates, pricing call Friday, go-live Jan 15). Daniel's card is empty; today's meeting is not synced.
2. **Sync meeting** → the AI reads today's transcript (~30 s). New facts appear under "What changed", Rachel's card gains "Go-live Jan ~~15~~ → 22 · New", Daniel's card fills in. Sharing stays "Needs approval" until **Confirm suggestions**. **Skip: load prepared result** loads the same facts from `seed_demo(true)` and labels them "Prepared result, not AI".
3. **Draft update for Rachel** → short bullets with the new date, no discount. Tags such as "Personalized format" and "New update" come from the ids the model reports using, filtered to the ids it was given; used memories are outlined on the card. **View AI input** lists the exact facts sent.
4. Add "We can go as low as 80% of list." → **Check before sending** → blocked; the phrase is marked in the text with the source quote one click away.
5. Select Daniel → the text is kept and re-checked → clear. Select Rachel → blocked. Changing recipients never regenerates the draft.

## Architecture

```
Browser (Vite + React, Vercel)
  └─ Supabase anonymous session (JWT)
       ├─ Postgres: people, meetings, facts, fact_audience, draft_logs (RLS on all tables)
       └─ Edge Functions (called with the user's JWT; no service-role key)
            ├─ check  → restricted_facts_for(recipient) → Claude → verdict
            ├─ draft  → cleared_facts_for(recipient)    → Claude → draft + draft_logs row
            └─ sync   → transcript + earlier facts       → Claude → facts with label and supersedes link (sharing 'unset')
```

Permission boundaries:

| Concern | Enforced by |
|---|---|
| Users only see their own rows | RLS `owner_id = auth.uid()` on every table |
| Draft input limited to facts cleared for the recipient | `cleared_facts_for` sets `app.recipient` for one query; a RESTRICTIVE RLS policy on `facts` does the filtering; the setting is restored before the function returns |
| Transcripts unreadable while a recipient scope is set | RESTRICTIVE policy on `meetings` |
| Company/legal restrictions cannot be cleared by users | Triggers on `facts` and `fact_audience` |
| AI suggestions are not permissions | `sync` stores every non-company row as `unset`; only a user click writes `cleared`/`restricted` |
| Whether a sentence reveals a restricted fact | The `check` AI call. The verdict is recomputed server-side from DB statuses, not taken from the model |

`app.recipient` only scopes the query inside `cleared_facts_for`. It does not isolate the rest of the app or other AI calls; each edge function reads only what it needs explicitly.

## Repository layout

| Path | Purpose |
|---|---|
| `src/` | Web app (`api.ts` data access, `App.tsx` state, `components.tsx` views) |
| `supabase/functions/` | `check`, `draft`, `sync` and shared helpers |
| `supabase/functions/_shared/prompts/*.md` | System prompts (source). `scripts/build-prompts.mjs` embeds them into `prompts.generated.ts` because Edge Functions cannot read bundled Markdown |
| `data/schema.sql`, `data/seed_demo.sql` | Tables and the demo seed function |
| `supabase/rls.sql`, `supabase/functions.sql` | Policies, triggers, `cleared_facts_for`, `restricted_facts_for` |
| `supabase/rls_test.sql` | 12-check RLS suite |
| `answer_key.md` | Expected outputs for the demo scenario |

## Run locally

```bash
npm install
cp .env.example .env.local   # public Supabase URL and publishable key
npm run dev
```

Backend setup on a new Supabase project:

1. Run in the SQL editor, in order: `data/schema.sql`, `data/seed_demo.sql`, `supabase/rls.sql`, `supabase/functions.sql`.
2. Enable anonymous sign-ins (Authentication → Sign In / Providers).
3. Add the Edge Function secret `ANTHROPIC_API_KEY`.
4. After editing a prompt, run `node scripts/build-prompts.mjs`, then deploy `check`, `draft` and `sync`.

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

Not yet verified: the reworded and 25%-variant cases in `answer_key.md` §8–9, repeated runs beyond those listed, and behaviour under many concurrent visitors. `prompts/test_prompts.py` is the offline/API test runner for the prompts; its stored results predate this deployment.

## Known limitations

- The check is an AI judgement. It can miss or over-flag paraphrases; repeated-run stability is only verified for the cases above.
- AI suggestions from Sync, and whether today's facts came from AI or the prepared seed, are kept in the browser (localStorage), not in the database.
- The supersede link and chip labels come from the AI on a live Sync; a wrong or missing link shows as two separate chips.
- Anonymous sign-ins are rate-limited per IP by Supabase; a crowded venue network may hit the limit.
- Demo data is fictional. No email is sent.
