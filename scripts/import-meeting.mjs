// Imports one meeting into My workspace (?workspace=mine). Node 24, no dependencies.
// Usage: node scripts/import-meeting.mjs meeting.json
// meeting.json: { source: "granola"|"wispr"|"manual", external_id, title, held_at, attendees: [names], transcript }
// The import key is read from ~/.parsel/import-token and never printed.
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

// The publishable key is public (see .env.example); SUPABASE_URL / SUPABASE_PUBLISHABLE_KEY override it.
function publicConfig() {
  const lines = readFileSync(new URL("../.env.example", import.meta.url), "utf8").split("\n");
  const env = Object.fromEntries(lines.flatMap((l) => (l.match(/^(\w+)=(.*)$/) ? [[RegExp.$1, RegExp.$2.trim()]] : [])));
  return {
    url: process.env.SUPABASE_URL ?? env.VITE_SUPABASE_URL,
    key: process.env.SUPABASE_PUBLISHABLE_KEY ?? env.VITE_SUPABASE_PUBLISHABLE_KEY,
  };
}

function readToken() {
  try {
    return readFileSync(join(homedir(), ".parsel", "import-token"), "utf8").trim();
  } catch {
    throw new Error("no import key at ~/.parsel/import-token. Create one in My workspace and save it there.");
  }
}

async function main() {
  const file = process.argv[2];
  if (!file) throw new Error("usage: node scripts/import-meeting.mjs meeting.json");
  let meeting;
  try {
    meeting = JSON.parse(readFileSync(file, "utf8"));
  } catch (err) {
    throw new Error(`could not read ${file} as JSON (${err.message}).`);
  }
  const token = readToken();
  const { url, key } = publicConfig();
  const res = await fetch(`${url}/rest/v1/rpc/import_meeting`, {
    method: "POST",
    headers: { apikey: key, "Content-Type": "application/json" },
    body: JSON.stringify({
      p_token: token,
      p_source: meeting.source,
      p_external_id: meeting.external_id,
      p_title: meeting.title,
      p_held_at: meeting.held_at,
      p_attendees: meeting.attendees ?? [],
      p_transcript: meeting.transcript,
    }),
  });
  const body = await res.json().catch(() => null);
  if (!res.ok) throw new Error(body?.message ?? `import failed with HTTP ${res.status}. Try again.`);
  console.log(body.status === "imported" ? "imported" : "already imported");
}

main().catch((err) => {
  console.log(`error: ${err.message}`);
  process.exitCode = 1;
});
