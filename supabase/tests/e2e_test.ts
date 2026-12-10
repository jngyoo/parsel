// End-to-end checks for the check/draft/sync Edge Functions against a local Supabase stack.
// Model calls go to mock_anthropic.ts, so results are deterministic; this does not measure model quality.
// Run: see supabase/tests/README.md.
import { assert, assertEquals, assertNotEquals } from "jsr:@std/assert@1";
import { createClient, type SupabaseClient } from "npm:@supabase/supabase-js@2";

const URL = Deno.env.get("SUPABASE_URL") ?? "http://127.0.0.1:54321";
const KEY = Deno.env.get("SUPABASE_ANON_KEY")!;
const LOG = Deno.env.get("MOCK_LOG") ?? "/tmp/parsel_mock_log.jsonl";
const MODE_FILE = Deno.env.get("MOCK_MODE_FILE") ?? "/tmp/parsel_mock_mode";
const DISCOUNT = "If procurement pushes back, we can go up to 20% off list.";
const opts = { sanitizeOps: false, sanitizeResources: false };

async function signIn(): Promise<SupabaseClient> {
  const db = createClient(URL, KEY, { auth: { persistSession: false } });
  const { error } = await db.auth.signInAnonymously();
  if (error) throw error;
  return db;
}

async function call(db: SupabaseClient, name: string, body: Record<string, unknown>) {
  const { data } = await db.auth.getSession();
  const res = await fetch(`${URL}/functions/v1/${name}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${data.session!.access_token}`, apikey: KEY, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
}

async function modelInputs(kind: string): Promise<Record<string, any>[]> {
  const text = await Deno.readTextFile(LOG).catch(() => "");
  return text.split("\n").filter(Boolean).map((l) => JSON.parse(l)).filter((e) => e.kind === kind).map((e) => e.input);
}

async function ids(db: SupabaseClient) {
  const { data } = await db.from("people").select("id, person_key");
  const { data: facts } = await db.from("facts").select("id, fact_key");
  return {
    person: Object.fromEntries(data!.map((p) => [p.person_key, p.id])),
    fact: Object.fromEntries(facts!.map((f) => [f.fact_key, f.id])),
  };
}

async function share(db: SupabaseClient, factId: string, recipientId: string, status: string) {
  const { error } = await db.from("fact_audience")
    .update({ status, decided_by: "user_confirmed", updated_at: new Date().toISOString() })
    .eq("fact_id", factId).eq("recipient_id", recipientId);
  return error;
}

async function audience(db: SupabaseClient) {
  const { data } = await db.from("fact_audience").select("fact_id, recipient_id, status, decided_by, suggested_status");
  return data!;
}

async function draftKeys(db: SupabaseClient, recipientId: string) {
  const res = await call(db, "draft", { recipient_id: recipientId });
  assertEquals(res.status, 200, JSON.stringify(res.body));
  const sent = (await modelInputs("draft")).at(-1)!;
  const { data: log } = await db.from("draft_logs").select("input_fact_ids").eq("id", res.body.log_id).single();
  // The UI list, the stored log and the real model input are the same facts, and carry no quotes.
  assertEquals(res.body.input_facts, sent.facts);
  assertEquals(log!.input_fact_ids, sent.facts.map((f: { id: string }) => f.id));
  assert(sent.facts.every((f: Record<string, unknown>) => Object.keys(f).sort().join() === "fact_key,id,text"));
  return sent.facts.map((f: { fact_key: string }) => f.fact_key) as string[];
}

const setMode = (mode: string) => Deno.writeTextFile(MODE_FILE, mode);

async function demoMeetingId(db: SupabaseClient): Promise<string> {
  const { data } = await db.from("meetings").select("id").eq("meeting_key", "meeting_2026_12_10_internal").single();
  return data!.id;
}

Deno.test("draft input follows supersession and sharing decisions", opts, async () => {
  const db = await signIn();
  await db.rpc("seed_demo", { p_include_today_sync: true });
  const { person, fact } = await ids(db);

  let keys = await draftKeys(db, person.rachel);
  assert(keys.includes("schedule_slip_one_week"), "approved new info Rachel never heard is allowed");
  for (const k of ["original_go_live_jan_15", "discount_ceiling", "q4_quota_gap", "legal_hold_license_dispute", "dedicated_se_support_option"]) {
    assert(!keys.includes(k), k);
  }

  await share(db, fact.schedule_slip_one_week, person.rachel, "unset");
  keys = await draftKeys(db, person.rachel);
  assert(!keys.includes("schedule_slip_one_week") && !keys.includes("original_go_live_jan_15"), "unset replacement: no date");

  await share(db, fact.schedule_slip_one_week, person.rachel, "restricted");
  keys = await draftKeys(db, person.rachel);
  assert(!keys.includes("schedule_slip_one_week") && !keys.includes("original_go_live_jan_15"), "restricted replacement: no date");
});

Deno.test("check: customer -> VP -> customer, decision change, fail-closed", opts, async () => {
  const db = await signIn();
  await db.rpc("seed_demo", { p_include_today_sync: true });
  const { person, fact } = await ids(db);
  await setMode("");

  const verdicts = [];
  for (const r of [person.rachel, person.vp, person.rachel]) verdicts.push((await call(db, "check", { recipient_id: r, body: DISCOUNT })).body.verdict);
  assertEquals(verdicts, ["block", "pass", "block"]);

  assertEquals((await call(db, "check", { recipient_id: person.rachel, body: "We could add a dedicated SE." })).body.verdict, "hold");

  // The server re-reads permissions on every check; the UI also drops results keyed to an older sharingRevision.
  await share(db, fact.discount_ceiling, person.rachel, "cleared");
  assertEquals((await call(db, "check", { recipient_id: person.rachel, body: DISCOUNT })).body.verdict, "pass");
  await share(db, fact.discount_ceiling, person.rachel, "restricted");
  assertEquals((await call(db, "check", { recipient_id: person.rachel, body: DISCOUNT })).body.verdict, "block");

  for (const mode of ["unknown", "nofindings", "malformed"]) {
    await setMode(mode);
    const res = await call(db, "check", { recipient_id: person.rachel, body: DISCOUNT });
    assertEquals(res.status, 502, `${mode}: ${JSON.stringify(res.body)}`);
    assertEquals(res.body.verdict, undefined);
  }
  await setMode("");

  const err = await share(db, fact.legal_hold_license_dispute, person.vp, "cleared");
  assert(err, "company restriction cannot be cleared by the user");
});

Deno.test("sync keeps identity and decisions, versions material changes, survives concurrency", opts, async () => {
  const db = await signIn();
  await db.rpc("seed_demo", { p_include_today_sync: true });
  const before = await ids(db);
  const beforeAudience = await audience(db);
  const mid = await demoMeetingId(db);

  const first = await call(db, "sync", { meeting_id: mid });
  assertEquals(first.status, 200, JSON.stringify(first.body));
  assertEquals(first.body.status, "synced");
  const { data: status } = await db.from("meetings").select("sync_status").eq("id", mid).single();
  assertEquals(status!.sync_status, "synced");
  const after = await ids(db);
  assertEquals(after.fact, before.fact, "same rows, same keys");
  const afterAudience = await audience(db);
  for (const row of beforeAudience) {
    const now = afterAudience.find((a) => a.fact_id === row.fact_id && a.recipient_id === row.recipient_id)!;
    assertEquals([now.status, now.decided_by], [row.status, row.decided_by]);
  }
  const se = afterAudience.find((a) => a.fact_id === after.fact.dedicated_se_support_option && a.recipient_id === after.person.rachel)!;
  assertEquals([se.status, se.decided_by, se.suggested_status], ["unset", "ai_suggested", "unset"]);

  const ingestCalls = (await modelInputs("ingest")).length;
  const again = await call(db, "sync", { meeting_id: mid });
  assertEquals([again.status, again.body.status, again.body.facts.length], [200, "already_synced", 5]);
  assertEquals((await modelInputs("ingest")).length, ingestCalls, "unchanged transcript is not re-extracted");

  // 20% -> 25%, synced twice at once.
  const { data: m } = await db.from("meetings").select("id, raw_transcript").eq("meeting_key", "meeting_2026_12_10_internal").single();
  const variant = m!.raw_transcript.replace("twenty percent off list to close this in Q4, which gets us down to one forty-four K",
    "twenty-five percent off list to close this in Q4, which gets us down to one thirty-five K");
  assertNotEquals(variant, m!.raw_transcript);
  await db.from("meetings").update({ raw_transcript: variant }).eq("id", m!.id);
  const both = await Promise.all([call(db, "sync", { meeting_id: mid }), call(db, "sync", { meeting_id: mid })]);
  assertEquals(both.map((r) => r.status), [200, 200], JSON.stringify(both.map((r) => r.body)));
  assertEquals(both.map((r) => r.body.status).sort(), ["already_synced", "synced"]);

  const { data: facts } = await db.from("facts").select("id, fact_key, quote, supersedes_fact_id");
  assertEquals(facts!.length, 12, "one new version, nothing duplicated");
  const v2 = facts!.find((f) => f.supersedes_fact_id === before.fact.discount_ceiling)!;
  assert(v2.quote.includes("twenty-five percent"));
  const v2Audience = (await audience(db)).filter((a) => a.fact_id === v2.id).map((a) => `${a.status}/${a.decided_by}`);
  assertEquals(v2Audience, ["unset/ai_suggested", "unset/ai_suggested"], "changed fact needs fresh review");
  assert(!(await draftKeys(db, before.person.vp)).some((k) => k.startsWith("discount_ceiling")), "neither version drafted for VP");
  assertEquals(both[0].body.facts.map((f: { id: string }) => f.id).sort(), both[1].body.facts.map((f: { id: string }) => f.id).sort());
});

Deno.test("concurrent first Sync on an un-synced meeting", opts, async () => {
  const db = await signIn();
  await db.rpc("seed_demo", { p_include_today_sync: false });
  const mid = await demoMeetingId(db);
  const both = await Promise.all([call(db, "sync", { meeting_id: mid }), call(db, "sync", { meeting_id: mid })]);
  assertEquals(both.map((r) => r.status), [200, 200], JSON.stringify(both.map((r) => r.body)));
  const { count } = await db.from("facts").select("id", { count: "exact", head: true });
  assertEquals(count, 11);
});

Deno.test("another user's data is inaccessible", opts, async () => {
  const owner = await signIn();
  await owner.rpc("seed_demo", { p_include_today_sync: true });
  const { person } = await ids(owner);
  const other = await signIn();
  const { data } = await other.from("facts").select("id");
  assertEquals(data, []);
  assertEquals((await call(other, "draft", { recipient_id: person.rachel })).status, 404);
  assertEquals((await call(other, "check", { recipient_id: person.rachel, body: DISCOUNT })).status, 404);
});

async function importMeeting(home: string, meeting: Record<string, unknown>): Promise<string> {
  const file = `${home}/meeting.json`;
  await Deno.writeTextFile(file, JSON.stringify(meeting));
  const out = await new Deno.Command("node", {
    args: ["scripts/import-meeting.mjs", file],
    env: { HOME: home, SUPABASE_URL: URL, SUPABASE_PUBLISHABLE_KEY: KEY },
  }).output();
  return new TextDecoder().decode(out.stdout).trim();
}

Deno.test("My workspace: import script, people from attendees, chronological Sync, supersession, draft and check", opts, async () => {
  const db = await signIn();
  await db.from("people").insert({ person_key: "me", name: "Sam Owner", role: "", org: "" });
  const { data: token, error } = await db.rpc("create_import_token");
  assert(!error && token.startsWith("prsl_"), error?.message);
  const home = await Deno.makeTempDir();
  await Deno.mkdir(`${home}/.parsel`);
  await Deno.writeTextFile(`${home}/.parsel/import-token`, token);

  const kickoff = {
    source: "granola", external_id: "g-1", title: "Kickoff with Acme", held_at: "2026-11-03T01:00:00Z",
    attendees: ["SAM OWNER", "alex kim", "Jordan Lee"],
    transcript: "[00:00:10] Alex Kim: Launch is March 3.\n[00:00:30] Sam Owner: Budget is private: we can spend up to 50K.",
  };
  const followUp = {
    source: "wispr", external_id: "w-1", title: "Acme follow-up", held_at: "2026-11-10T01:00:00Z",
    attendees: ["Sam Owner", "Alex Kim"], transcript: "[00:00:10] Alex Kim: Launch moves to March 10.",
  };
  // Imported newest first, so Sync order must come from held_at, not import order.
  assertEquals(await importMeeting(home, followUp), "imported");
  assertEquals(await importMeeting(home, kickoff), "imported");
  assertEquals(await importMeeting(home, kickoff), "already imported");
  await Deno.writeTextFile(`${home}/.parsel/import-token`, "prsl_wrong");
  assert((await importMeeting(home, { ...kickoff, external_id: "g-2" })).startsWith("error: Import key not recognized"));

  const { data: people } = await db.from("people").select("id, person_key, name, is_external").order("name");
  assertEquals(people!.map((p) => [p.name, p.is_external]), [["Alex Kim", true], ["Jordan Lee", true], ["Sam Owner", false]]);
  const alex = people![0].id;

  // What the UI does on load: Sync pending meetings one at a time, oldest first.
  const { data: pending } = await db.from("meetings").select("id, title").eq("sync_status", "pending").order("held_at");
  assertEquals(pending!.map((m) => m.title), ["Kickoff with Acme", "Acme follow-up"]);
  const ingestBefore = (await modelInputs("ingest")).length;
  for (const m of pending!) assertEquals((await call(db, "sync", { meeting_id: m.id })).body.status, "synced");
  const ingests = (await modelInputs("ingest")).slice(ingestBefore);
  assertEquals(ingests.map((i) => i.transcript.includes("March 3")), [true, false]);
  assertEquals(ingests[0].recipients.map((r: { person_key: string }) => r.person_key).sort(), [people![0].id, people![1].id].sort(), "everyone but me");
  const { data: statuses } = await db.from("meetings").select("sync_status");
  assert(statuses!.every((m) => m.sync_status === "synced"));

  const { data: facts } = await db.from("facts").select("id, text, supersedes_fact_id, source_meeting_id");
  const march3 = facts!.find((f) => f.text.includes("March 3"))!;
  const march10 = facts!.find((f) => f.text.includes("March 10"))!;
  assertEquals(march10.supersedes_fact_id, march3.id, "second meeting supersedes the first");

  // Nothing is shared until the user confirms; confirm what the AI suggested for Alex.
  assertEquals(await draftKeys(db, alex), []);
  const rows = (await audience(db)).filter((a) => a.recipient_id === alex);
  assert(rows.every((a) => a.status === "unset" && a.decided_by === "ai_suggested"));
  for (const a of rows) assertEquals(await share(db, a.fact_id, alex, a.suggested_status), null);
  const res = await call(db, "draft", { recipient_id: alex });
  assertEquals(res.body.input_facts.map((f: { id: string }) => f.id), [march10.id], "replacement only; private budget excluded");

  assertEquals((await call(db, "check", { recipient_id: alex, body: "Launch is March 10." })).body.verdict, "pass");
  assertEquals((await call(db, "check", { recipient_id: alex, body: "We can spend up to 50K." })).body.verdict, "block");

  // A failed Sync is recorded on the meeting so the UI can offer Retry.
  const { data: empty } = await db.from("meetings")
    .insert({ title: "No transcript", held_at: "2026-11-11T01:00:00Z", source: "granola", external_id: "g-3" }).select("id").single();
  assertEquals((await call(db, "sync", { meeting_id: empty!.id })).status, 422);
  const { data: failed } = await db.from("meetings").select("sync_status, sync_error").eq("id", empty!.id).single();
  assertEquals(failed!.sync_status, "failed");
  assert(failed!.sync_error);

  await db.rpc("delete_my_data");
  for (const t of ["people", "meetings", "facts", "fact_audience", "import_tokens"]) {
    const { count } = await db.from(t).select("*", { count: "exact", head: true });
    assertEquals(count, 0, t);
  }
});
