# Local tests (optional)

These run the real backend code on your own computer, without Supabase.

- `bootstrap.sql`: creates a test database with Supabase-like roles.
- `security_test.sql`: checks the permissions and the alert open/close logic.
- `local_ingest_server.ts`: runs the real ingest function, including the summary step, against that database.
  Start it with `deno run -A test/local_ingest_server.ts`, then use `INGEST_URL=http://127.0.0.1:8787/ingest` with the simulator.

```bash
psql -U postgres -f test/bootstrap.sql
psql -U postgres -d sentinel_test -f supabase/migrations/0001_init.sql
psql -U postgres -d sentinel_test -f test/security_test.sql
deno test supabase/functions/ingest/
```
