# Edge Function end-to-end tests

`e2e_test.ts` calls the real `check`, `draft`, `sync` and `suggest` functions on a local Supabase stack. Model calls go to `mock_anthropic.ts`, which returns deterministic output and logs every model input, so the tests can compare the exact model input with `draft_logs` and the API response. They do not measure model quality. The My workspace test runs `scripts/import-meeting.mjs`, so `node` (24) must be on `PATH`.

```bash
supabase start                                   # anonymous sign-ins enabled in config
for f in data/schema.sql data/seed_demo.sql supabase/rls.sql supabase/functions.sql supabase/import.sql; do
  psql "postgresql://postgres:postgres@127.0.0.1:54322/postgres" -v ON_ERROR_STOP=1 -f "$f"
done
deno run --allow-net --allow-read --allow-write --allow-env supabase/tests/mock_anthropic.ts &
printf 'ANTHROPIC_API_KEY=mock\nANTHROPIC_BASE_URL=http://host.docker.internal:8787\n' > /tmp/mock.env
supabase functions serve --env-file /tmp/mock.env &
SUPABASE_ANON_KEY=<local anon key from `supabase status`> \
  deno test --allow-net --allow-env --allow-read --allow-write --allow-run supabase/tests/e2e_test.ts
```

The SQL suites run in the SQL editor or psql after the five setup files: `supabase/rls_test.sql`, `supabase/sync_test.sql`.
