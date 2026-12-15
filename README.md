# Strauto

Strauto applies your usual edits to new Strava activities after you upload them. Connect your Strava account, turn on a rule, and Strauto updates matching uploads for you.

Build up to ten rules. Each rule checks an activity type (or any activity), optionally narrowed by conditions, and performs one action. Every condition must match:

- **Distance** at least or at most a number of miles.
- **Moving time** at least or at most a number of minutes.
- **Day of the week** and **start time** window, in the activity's local time. A window such as 22:00 to 05:00 runs past midnight.
- **Trainer**, **commute** or **manual entry** is or isn't set.
- **Device name** contains some text, ignoring case.

The action is one of:

- **Mute in feeds:** sets Strava's `hide_from_home`. A muted activity no longer shows up in home and club feeds, but it is not private: it still appears on your profile, depending on your Strava visibility setting.
- **Rename:** replaces the title with text you choose.
- **Mark as commute:** sets Strava's commute flag.
- **Change sport type:** switches the activity to another sport type, such as rides recorded indoors to virtual rides.
- **Mark as trainer:** sets Strava's trainer flag.
- **Set gear:** assigns one of your bikes or shoes. Listing your gear needs one extra Strava permission, which Strauto asks for only when you create a gear rule.

Rules can be paused, edited, deleted and reordered. Rules run in your order: when two matching rules change the same field to different values, the first one wins and the later one is recorded as skipped. Rules only apply to activities you upload after turning them on. Strauto does not edit older activities.

## How it works

1. **Connect:** Strava OAuth asks for `activity:read` and `activity:write` only. Gear rules add `profile:read_all`, asked for when you first create one, because Strava lists bikes and shoes only with that scope. Strava tokens stay on the server, and the browser gets a signed session cookie.
2. **Queue:** Strava sends a webhook for each new activity. Strauto saves it to a queue in Postgres and responds right away.
3. **Process:** Every minute, a scheduled job calls `/api/process_events`. The worker takes up to three queued events. It refreshes tokens when needed and checks that the activity belongs to the athlete and matches each enabled rule. It combines the changes into one Strava update and checks that Strava confirmed each one. A failed event is tried up to five times.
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
4. Schedule a job named `strauto-process-events` to `POST /api/process_events` every minute with `Authorization: Bearer <WORKER_SECRET>`.
5. Optionally, set `MONITOR_SECRET` and enable the scheduled queue health check (`.github/workflows/queue-health.yml`) to be alerted when the queue or worker schedule fails.

[Server setup](docs/server-setup.md) gives the exact order, troubleshooting and queue monitoring steps. `/api/health` returns `200` once the configuration is valid. It does not check that Strava or Supabase are reachable.

## Development

```sh
cd apps/web
go run ./api/_local   # Go API on :8080
pnpm dev              # Vite on :5173, proxies /api to :8080
```

Export the variables from a private env file kept outside this repo, with `APP_URL=http://localhost:5173`.

## Tests

From `apps/web`, run `go test ./...`, `go vet ./...`, `pnpm lint`, `pnpm test` and `pnpm build`.

`pnpm test` runs the frontend tests with Vitest and Testing Library. They render the real pages against a fake API (`src/test/fakeApi.ts`) and use them the way a person would: by visible labels, buttons and messages.

`pnpm build && pnpm test:e2e` runs the browser tests with Playwright against the production build, on desktop and phone sizes, with the API faked in the browser (`e2e/fakeApi.ts`). They check what only a real browser shows: the chart's bars render, a rule survives a reload, and the dark theme and page widths are right. Locally they use an installed Chrome; CI installs Playwright's Chromium.

The database tests in `supabase/tests/` create roles and test data, so only run them against a fresh, disposable Postgres cluster. Never run them against a real project:

```sh
psql -v ON_ERROR_STOP=1 -f supabase/tests/rule_conditions.sql "$DATABASE_URL"   # runs every suite
```

`python3 -m unittest discover -s infra/monitoring` tests the queue health alert script against a fake endpoint and a fake Telegram API.

GitHub Actions runs all of these on every pull request and on pushes to `master` (`.github/workflows/ci.yml`). The database suites run there in a throwaway Postgres service container.
