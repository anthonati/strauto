# Strauto

Strauto applies your usual edits to new Strava activities after you upload them. Connect your Strava account, turn on a rule, and Strauto updates matching uploads for you.

The first rule **mutes Weight Training activities** by setting Strava's `hide_from_home`. A muted activity no longer shows up in home and club feeds, but it is not private: it still appears on your profile, depending on your Strava visibility setting. Rules only apply to activities you upload after turning them on. Strauto does not edit older activities.

## How it works

1. **Connect:** Strava OAuth asks for `activity:read` and `activity:write` only. Strava tokens stay on the server, and the browser gets a signed session cookie.
2. **Queue:** Strava sends a webhook for each new activity. Strauto saves it to a queue in Postgres and responds right away.
3. **Process:** Every minute, a scheduled job calls `/api/process_events`. The worker takes up to three queued events. It refreshes tokens when needed and checks that the activity belongs to the athlete and matches the rule. If both checks pass, it updates the activity. A failed event is tried up to five times.
4. **Record:** Each run is saved, so the dashboard can show how many activities were checked and updated, a chart of updates over time, the latest result, and any failures. Retries and duplicate webhooks don't count twice.

Disconnecting revokes the Strava token and deletes the athlete's data.

See [architecture](docs/architecture.md) for more detail.

## Layout

| Path | What's there |
| --- | --- |
| `apps/web/src` | React + Vite dashboard |
| `apps/web/api` | Vercel Go functions (one file per endpoint) |
| `apps/web/server` | Shared Go code: OAuth, sessions, webhook, worker, Supabase store |
| `supabase/` | SQL migrations, applied in order, and their tests |
| `docs/` | Architecture and production setup |

## Setup

You need a Supabase project, a Strava API app and a Vercel project whose root directory is `apps/web`.

1. Apply the `supabase/*.sql` migrations in numeric order.
2. Set the variables listed in [`apps/web/.env.example`](apps/web/.env.example). Use a fresh random value for each secret.
3. Register one Strava webhook that points to `https://<your-domain>/hooks/strava/<STRAVA_WEBHOOK_SECRET>`.
4. Schedule a job to `POST /api/process_events` every minute with `Authorization: Bearer <WORKER_SECRET>`.

[Server setup](docs/server-setup.md) gives the exact order, troubleshooting and queue monitoring steps. `/api/health` returns `200` once the configuration is valid. It does not check that Strava or Supabase are reachable.

## Development

```sh
cd apps/web
go run ./api/_local   # Go API on :8080
pnpm dev              # Vite on :5173, proxies /api to :8080
```

Export the variables from a private env file kept outside this repo, with `APP_URL=http://localhost:5173`.

## Tests

From `apps/web`, run `go test ./...`, `go vet ./...`, `pnpm lint` and `pnpm build`.

The database tests in `supabase/tests/` create roles and test data, so only run them against a fresh, disposable Postgres cluster. Never run them against a real project:

```sh
psql -v ON_ERROR_STOP=1 -f supabase/tests/automation_chart.sql "$DATABASE_URL"   # runs every suite
```
