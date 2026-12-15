# Production server setup

The examples use `strauto.example.com`; replace it with your own deployment domain. Keep deployment records, account identifiers, and local credentials outside this public repository.

The message `server configuration is incomplete` means the Go API cannot read its required server environment variables. The existing `VITE_API_URL` setting belongs to the old frontend scaffold and does not configure the API. A Strava subscription on a personal account enables creation of a developer app, but it does not provide the app's client ID and secret automatically.

## 1. Prepare the external projects

Create a Supabase project and apply [`001_initial.sql`](../supabase/001_initial.sql), [`002_automation_history.sql`](../supabase/002_automation_history.sql), [`003_queue_operations.sql`](../supabase/003_queue_operations.sql), [`004_automation_chart.sql`](../supabase/004_automation_chart.sql), [`005_automation_builder.sql`](../supabase/005_automation_builder.sql), [`006_run_details.sql`](../supabase/006_run_details.sql), [`007_service_health.sql`](../supabase/007_service_health.sql), [`008_more_actions.sql`](../supabase/008_more_actions.sql), and [`009_rule_conditions.sql`](../supabase/009_rule_conditions.sql) in order. In Supabase **Project Settings → API Keys**, create a secret key (`sb_secret_...`) for the server. The legacy service-role JWT is supported through `SUPABASE_SERVICE_ROLE_KEY`, but new deployments should use `SUPABASE_SECRET_KEY`. Never put either key in a `VITE_` variable or commit it.

Create a Strava API application in the Strava API dashboard. Set **Authorization Callback Domain** to `strauto.example.com` and obtain its client ID and client secret. The app's callback URL is `https://strauto.example.com/api/oauth_callback`.

## 2. Make the deployment ready

In your **Vercel project**, set these variables for the **Production** environment:

| Variable | Value |
| --- | --- |
| `APP_URL` | `https://strauto.example.com` |
| `STRAVA_CLIENT_ID` | Strava application client ID |
| `STRAVA_CLIENT_SECRET` | Strava application client secret |
| `SUPABASE_URL` | Supabase project URL (`https://...supabase.co`) |
| `SUPABASE_SECRET_KEY` | Supabase server secret key (`sb_secret_...`) |
| `SESSION_SECRET` | Fresh random string of at least 32 characters |

Set the remaining server variables before webhook registration: `STRAVA_WEBHOOK_VERIFY_TOKEN`, `STRAVA_WEBHOOK_SECRET`, and `WORKER_SECRET`, each with a distinct random value. Leave `STRAVA_WEBHOOK_SUBSCRIPTION_ID` empty until Strava returns it. A local example for all names is in [`apps/web/.env.example`](../apps/web/.env.example). Use Vercel's secret storage for production and keep local credential files outside the checkout.

Create a **new Production deployment** after setting or changing variables; an earlier deployment does not acquire updated values. `GET https://strauto.example.com/api/health` should then return `200`. Its `status` field is `configured`; `automation_configured` remains `false` until the webhook and worker variables below are all present. If it returns `503`, check Vercel function logs for the missing variable **names**. The endpoint itself deliberately does not reveal them. A `200` means the values passed local validation; it does not prove Supabase or Strava credentials work.

## 3. Connect and process uploads

Use **Connect with Strava** on the deployed site with your own account. This checks the OAuth client and Supabase connection. Enable the mute rule after webhook registration and worker configuration below are complete.

Register one Strava webhook subscription for the API app. Send an HTTP `POST` to `https://www.strava.com/api/v3/push_subscriptions` with form fields:

| Field | Value |
| --- | --- |
| `client_id` | `STRAVA_CLIENT_ID` from the Strava app |
| `client_secret` | `STRAVA_CLIENT_SECRET` from the Strava app |
| `callback_url` | `https://strauto.example.com/hooks/strava/YOUR_STRAVA_WEBHOOK_SECRET` |
| `verify_token` | The value of `STRAVA_WEBHOOK_VERIFY_TOKEN` in Vercel |

Use the actual values, not the variable names, in the request. Strava immediately sends a verification GET to the callback and returns a numeric `id` if it succeeds. Keep the complete callback URL and request private. Each Strava app supports one subscription; if one already exists, inspect it before attempting to create another. Save the returned ID as `STRAVA_WEBHOOK_SUBSCRIPTION_ID` in Vercel, then deploy again. The same webhook subscription handles all athletes authorized to this API app. At this point `/api/health` should report `"automation_configured":true`; this confirms the variables are present, not that events are being delivered.

The verification GET authenticates with `hub.verify_token` and echoes `hub.challenge`. The registered callback has no query string: its secret is a path segment, and Vercel rewrites that segment to the handler's `key` parameter. Strava can supply its verification query without conflicting with the callback URL. Event POSTs require the callback key and the matching subscription ID.

Set a Supabase Cron HTTP job named `strauto-process-events` to `POST https://strauto.example.com/api/process_events` every minute with `Authorization: Bearer YOUR_WORKER_SECRET`. Store the token in Supabase Vault or its secret management. Upload a test Weight Training activity and verify Strava reports `hide_from_home: true`; confirm it no longer appears in followers' feeds. This action does not make the activity private on your profile. Check the `activity_events` table for failed rows if processing does not complete.

## 4. Roll out the automation dashboard

For an existing installation, apply `002_automation_history.sql` before deploying this release. The migration copies existing opt-ins and creates a disabled subscription for new athletes. It keeps `athletes.mute_weight_training` as a compatibility write path: a database trigger updates the subscription whenever the flag changes, so the previous application can continue running during rollout. Subscription records drive the new dashboard and worker reads. Leave that bridge in place until a later migration removes the legacy write path.

Deploy this branch only after the migration succeeds. New code depends on the subscription table and dashboard functions. A code rollback can use the previous release with the additive migration left in place. No production data needs to be deleted for rollback.

After connecting, confirm the dashboard starts with zero counts, then enable the mute rule and upload a Weight Training activity. Refresh the dashboard after processing: checked and updated should each increase by one. A nonmatching upload should add only one checked activity. Replaying the same event should not increase either total. Verify disabling preserves history and disconnecting removes it, including when deauthorization comes from Strava.

Counts begin with the new worker; historical queue results are not backfilled. Failed attempts are visible, but the dashboard is not proof the scheduler is running: verify the Cron job and one real upload separately.

## 5. Monitor and retain queue records

Apply `003_queue_operations.sql` before using these functions. It is compatible with older workers: a database trigger records `completed_at` when an event becomes `done`. Existing completed rows start their retention period at migration time because their exact completion time is unknown.

From an administrative connection or server-side service role, inspect the queue:

```sql
select * from public.activity_queue_health();
```

The result contains counts of pending, processing, done, and failed events, plus the number of due events and the oldest due time. Due work includes expired processing leases and excludes retries scheduled for the future. Investigate any failed events or work overdue by more than ten minutes. Also check scheduler execution and HTTP responses; queue health alone does not prove the worker or Strava is reachable. Client and anonymous roles cannot call this function.

Worker responses distinguish `processed`, `retrying`, and `failed`. `failed` means retries were exhausted; these rows remain available for investigation. Worker logs summarize these counts without activity IDs or upstream error bodies. To be alerted automatically, see [Alert on queue problems](#9-alert-on-queue-problems).

Schedule bounded cleanup in Supabase Cron, for example hourly:

```sql
select cron.schedule(
  'cleanup-completed-activity-events',
  '0 * * * *',
  'select public.cleanup_activity_events(1000);'
);
```

Each call removes at most 1,000 `done` events completed more than 30 days ago and skips rows locked by other transactions. It never removes pending, processing, or failed events, and it does not delete automation history. Clearing a queue row also removes its webhook deduplication record; a very late duplicate may be evaluated again, but durable history still prevents inflated dashboard counts.

## 6. Chart successful automations

Apply `004_automation_chart.sql` before deploying the chart. It records when each activity was first updated and adds the `automation_updates_series` function behind `/api/automation_stats`. It keeps the existing worker working, so applying it before the code is safe. Updates recorded before the migration use their last run time, which is approximate for activities that were retried.

Run its regression tests in a disposable database, never a real project:

```sh
psql -v ON_ERROR_STOP=1 -f supabase/tests/automation_chart.sql "$DATABASE_URL"
```

## 7. Automation builder

Apply `005_automation_builder.sql` before deploying the builder. It adds a name, activity type and action value to each automation, and adds functions to save, delete and list rules. Existing mute rules keep their IDs and history and become "Mute weight training" rules. The previous application keeps working after the migration: its mute toggle still writes through the compatibility trigger, and the worker still finds the mute rule. The migration enables no new rules.

Once the builder is deployed, a page opened from the previous release gets a prompt to refresh when it tries to save. The database rejects more than ten rules per athlete, even if two saves arrive at once. Until `009_rule_conditions.sql`, it also rejected overlapping enabled rules; see section 11.

Run every suite in a disposable database, never a real project:

```sh
psql -v ON_ERROR_STOP=1 -f supabase/tests/automation_builder.sql "$DATABASE_URL"
```

## 8. Run details

Apply `006_run_details.sql` before deploying the release that shows run details. It adds the activity's title and sport type, and the reason a rule made no change, to each recent run. Recent runs can then say "Not weight training" or "Already muted" instead of "No change needed". The migration only adds columns and functions, so the previous release keeps working after it is applied. Runs recorded earlier have no details and keep the old wording. When an athlete edits an activity's title or type in Strava, the activity update webhook copies the new value onto runs already recorded for it. This makes no Strava API calls and does not re-run rules, so a skip reason still describes the activity as it was when it was checked. Activity descriptions and tokens are still not stored, and disconnecting removes the details along with the rest of the run history.

The worker records runs with `record_automation_runs_v2`, which does not exist until the migration is applied, so deploying the release first would stop queue rows from being acknowledged.

Run every suite in a disposable database, never a real project:

```sh
psql -v ON_ERROR_STOP=1 -f supabase/tests/run_details.sql "$DATABASE_URL"
```

## 9. Alert on queue problems

Apply `007_service_health.sql`. It adds `public.service_health()`, a read-only, server-only function that reports a problem when:

- any event has exhausted its retries (`failed`);
- due work is more than ten minutes overdue;
- there is not exactly one active Supabase Cron job named `strauto-process-events`, or pg_cron is not installed;
- that job has not started a run in the last three minutes, or its latest run failed.

It returns aggregate counts only. Applying it changes no data, and older releases ignore it.

Set `MONITOR_SECRET` on the deployment to a fresh random value of at least 32 characters, then redeploy. `GET /api/queue_health` with `Authorization: Bearer <MONITOR_SECRET>` returns `200` when healthy and `503` with the list of issues otherwise. It returns `401` while the secret is unset, too short, or wrong, so the endpoint stays closed until you configure it.

The scheduled workflow `.github/workflows/queue-health.yml` calls the endpoint every 15 minutes. In the GitHub repository settings, add these Actions secrets:

| Secret | Value |
| --- | --- |
| `QUEUE_HEALTH_URL` | `https://strauto.example.com/api/queue_health` |
| `MONITOR_SECRET` | the same value as the deployment |
| `TELEGRAM_BOT_TOKEN` | optional: a Telegram bot's token |
| `TELEGRAM_CHAT_ID` | optional: the chat the bot should post to |

Then add the repository variable `QUEUE_HEALTH_ENABLED` with the value `true`, and run the workflow once by hand from the Actions tab to confirm it passes.

The workflow alerts when a problem first appears or changes, once a day while it lasts, and when the service recovers. An unreachable endpoint is reported only after two runs in a row fail, which rides out a single cold start or network blip. A run that raises an alert fails, so GitHub's failed-workflow email is a second channel; without the Telegram secrets it is the only one. Issue details go only to Telegram, because Actions logs of a public repository are public. GitHub runs scheduled workflows on a best-effort basis, often several minutes late, and disables them after 60 days without repository activity; re-enable it from the Actions tab if that happens.

Run the database suite in a disposable database, never a real project:

```sh
psql -v ON_ERROR_STOP=1 -f supabase/tests/service_health.sql "$DATABASE_URL"
```

## 10. Sport type, trainer and gear actions

Apply `008_more_actions.sql` before deploying the release with these actions. The release saves rules through `save_automation_v2`, which does not exist until the migration is applied. The migration only adds a column, a function and wider checks, so the previous release keeps working after it is applied.

Three actions join mute, rename and mark as commute:

- **Change sport type** sets `sport_type` to one of the listed sports. It must differ from the sport the rule checks for. Strava keeps the recorded distance, time and segments.
- **Mark as trainer** sets `trainer` to true.
- **Set gear** sets `gear_id` to one of the athlete's bikes or shoes.

As before, all rules are checked against the activity as uploaded, their changes are sent in one update, and each changed field must come back from Strava before a run counts as updated.

Listing gear needs Strava's `profile:read_all` scope, which Strauto does not ask for when someone connects. The rule editor asks for it only when someone chooses **Set gear**: its **Connect your gear** link starts `/api/auth_start?access=gear`, which requests the usual scopes plus `profile:read_all`. Afterwards the athlete returns to `/?gear=connected` or, if they unticked the permission, `/?gear=declined`. No Strava app settings change.

`GET /api/gear` lists the signed-in athlete's bikes and shoes. It returns `{"access": false}` without calling Strava until the scope has been granted, and also when Strava rejects the request because the athlete removed the permission. When a gear rule is saved, the server checks the gear against that list and stores its name to show on the rule. Pausing, resuming or renaming a gear rule whose gear is unchanged needs no Strava call, so it still works after the permission is removed. Applying gear to activities needs only `activity:write`.

Run every suite in a disposable database, never a real project:

```sh
psql -v ON_ERROR_STOP=1 -f supabase/tests/more_actions.sql "$DATABASE_URL"
```

## 11. Rule conditions and order

Apply `009_rule_conditions.sql` before deploying the release with conditions. The release saves rules through `save_automation_v3` and reorders them through `reorder_automations`, which do not exist until the migration is applied. The migration adds two columns, a check, a trigger and functions, and widens the run reasons, so the previous release keeps working after it is applied. Existing rules get no conditions, and their order follows when they were created.

Each rule can carry up to ten conditions, all of which must match, in addition to its activity type. They are stored as JSON and checked by the same rules in the database (`automation_conditions_valid`) and the server:

| Condition | Value |
| --- | --- |
| `distance` `gte` / `lte` | miles, more than 0 and at most 1,000, up to two decimals |
| `moving_time` `gte` / `lte` | whole minutes, 1 to 2,880 |
| `weekday` `in` | ISO day numbers, Monday 1 to Sunday 7 |
| `start_time` `between` | two different `HH:MM` times; the window includes the first and excludes the second, and runs past midnight when the first is later |
| `trainer`, `commute`, `manual` `is` | `true` or `false` |
| `device_name` `contains` | 1 to 60 characters, matched ignoring case |

Each field and operator may appear once, and a minimum may not exceed its maximum. Day and time use Strava's `start_date_local`, the athlete's wall-clock time where the activity started. Conditions are checked against the activity as uploaded, before any rule changes it.

The database no longer rejects enabled rules that could change the same field for the same activities. Instead, rules run in the athlete's order (`position`). The first matching rule claims its field, even when the activity already has its value; a later matching rule that wants a different value is recorded as skipped with the reason `overridden`, and one that wants the same value is harmless. A rule whose conditions do not match is recorded as skipped with `condition_mismatch`. New rules go to the end of the list. `PUT /api/automation_order` with `{"ids": [...]}`, listing every one of the athlete's rules once, saves a new order; it returns `409` if the list is out of date.

`save_automation_v2` stays for the previous release and keeps its overlap check, so a rule saved from an old page still cannot overlap. It leaves existing conditions unchanged.

Run every suite in a disposable database, never a real project:

```sh
psql -v ON_ERROR_STOP=1 -f supabase/tests/rule_conditions.sql "$DATABASE_URL"
```
