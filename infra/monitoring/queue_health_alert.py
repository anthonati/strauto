#!/usr/bin/env python3
"""Check Strauto's queue health endpoint and alert on changes.

Run by .github/workflows/queue-health.yml. Standard library only.

Environment:
  QUEUE_HEALTH_URL     full URL of /api/queue_health (required)
  MONITOR_SECRET       the deployment's MONITOR_SECRET (required)
  TELEGRAM_BOT_TOKEN   optional; with TELEGRAM_CHAT_ID, alerts are sent there
  TELEGRAM_CHAT_ID
  QUEUE_HEALTH_STATE   state file kept between runs (default .queue-health/state.json)

Exit status 1 means a new problem, a daily reminder, or a failed alert delivery:
the workflow run fails, so the platform's failure email is a second channel.
An unchanged problem that was already reported exits 0 to avoid repeated alerts.

Output stays generic because workflow logs may be public: issue details go
only to Telegram, never to stdout.
"""
import json
import os
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

REMIND_AFTER = 24 * 3600
# One failed fetch can be a cold start or a network blip; alert on the second run.
UNREACHABLE_RUNS_BEFORE_ALERT = 2
FETCH_ATTEMPTS = 3
RETRY_DELAY = float(os.environ.get("QUEUE_HEALTH_RETRY_DELAY", "15"))
TIMEOUT = 30


def fetch(url, secret):
    """Return {"status": "healthy"|"unhealthy"|"unreachable", "issues": [...]}."""
    reason = "no response"
    for attempt in range(FETCH_ATTEMPTS):
        if attempt:
            time.sleep(RETRY_DELAY)
        req = urllib.request.Request(url, headers={"Authorization": f"Bearer {secret}", "Accept": "application/json"})
        try:
            with urllib.request.urlopen(req, timeout=TIMEOUT) as resp:
                code, body = resp.status, resp.read(1 << 16)
        except urllib.error.HTTPError as e:
            code, body = e.code, e.read(1 << 16)
        except (urllib.error.URLError, OSError) as e:
            reason = f"network error ({type(e).__name__})"
            continue
        if code == 401:
            # Not transient: the secret differs between the deployment and the monitor.
            return {"status": "unhealthy", "issues": ["The monitor's secret was rejected (HTTP 401)."]}
        if code in (200, 503):
            try:
                report = json.loads(body)
            except ValueError:
                report = None
            if isinstance(report, dict) and isinstance(report.get("issues"), list):
                issues = [str(i) for i in report["issues"]]
                if code == 200 and report.get("healthy") is True and not issues:
                    return {"status": "healthy", "issues": []}
                return {"status": "unhealthy", "issues": issues or ["The health report was not healthy."]}
        reason = f"HTTP {code}"
    return {"status": "unreachable", "issues": [f"The health endpoint could not be read: {reason}."]}


def decide(previous, current, now):
    """Return (message or None, problem alert?, new state). Pure, for tests."""
    previous = previous or {}
    state = {"status": current["status"], "issues": current["issues"], "checked_at": now}
    if current["status"] == "healthy":
        if previous.get("alerted_at"):
            return "✅ Strauto recovered: the queue and worker schedule are healthy again.", False, state
        return None, False, state

    streak = previous.get("unreachable_runs", 0) + 1 if current["status"] == "unreachable" else 0
    state["unreachable_runs"] = streak
    if current["status"] == "unreachable" and streak < UNREACHABLE_RUNS_BEFORE_ALERT:
        # Carry an earlier alert forward so recovery is still announced.
        if previous.get("alerted_at"):
            state["alerted_at"] = previous["alerted_at"]
            state["alerted_issues"] = previous.get("alerted_issues", [])
        return None, False, state

    alerted_at = previous.get("alerted_at")
    same = alerted_at and sorted(previous.get("alerted_issues", [])) == sorted(current["issues"])
    if same and now - alerted_at < REMIND_AFTER:
        state["alerted_at"], state["alerted_issues"] = alerted_at, previous.get("alerted_issues", [])
        return None, False, state
    title = "⚠️ Strauto still has a problem (daily reminder):" if same else "⚠️ Strauto needs attention:"
    lines = "\n".join(f"• {issue}" for issue in current["issues"])
    stamp = time.strftime("%Y-%m-%d %H:%M UTC", time.gmtime(now))
    state["alerted_at"], state["alerted_issues"] = now, current["issues"]
    return f"{title}\n{lines}\nChecked {stamp}.", True, state


def send_telegram(token, chat_id, text):
    base = os.environ.get("TELEGRAM_API_BASE", "https://api.telegram.org")
    data = urllib.parse.urlencode({"chat_id": chat_id, "text": text, "disable_web_page_preview": "true"}).encode()
    try:
        with urllib.request.urlopen(f"{base}/bot{token}/sendMessage", data=data, timeout=TIMEOUT) as resp:
            return 200 <= resp.status < 300
    except urllib.error.HTTPError as e:
        print(f"Telegram delivery failed (HTTP {e.code}).")
    except (urllib.error.URLError, OSError) as e:
        # Never print the exception text: the request URL contains the bot token.
        print(f"Telegram delivery failed ({type(e).__name__}).")
    return False


def load_state(path):
    try:
        with open(path) as f:
            state = json.load(f)
        return state if isinstance(state, dict) else {}
    except (OSError, ValueError):
        return {}


def save_state(path, state):
    os.makedirs(os.path.dirname(path) or ".", exist_ok=True)
    with open(path, "w") as f:
        json.dump(state, f)


def main():
    url, secret = os.environ.get("QUEUE_HEALTH_URL", ""), os.environ.get("MONITOR_SECRET", "")
    missing = [name for name, value in (("QUEUE_HEALTH_URL", url), ("MONITOR_SECRET", secret)) if not value]
    if missing:
        print("Monitoring is not configured: missing " + ", ".join(missing) + ".")
        return 1
    path = os.environ.get("QUEUE_HEALTH_STATE", ".queue-health/state.json")
    previous = load_state(path)
    current = fetch(url, secret)
    message, problem, state = decide(previous, current, int(time.time()))
    failed = problem
    if message:
        token, chat = os.environ.get("TELEGRAM_BOT_TOKEN", ""), os.environ.get("TELEGRAM_CHAT_ID", "")
        if token and chat:
            if send_telegram(token, chat, message):
                print("Alert sent." if problem else "Recovery notice sent.")
            else:
                failed = True
                # Keep the old state so the next run tries again.
                state = dict(previous, unreachable_runs=state.get("unreachable_runs", 0))
        else:
            print("Telegram is not configured; relying on the failed run's email.")
            if not problem:
                print("Recovery notice not sent.")
        if problem:
            print("A problem was found; details were sent to the configured alert channel.")
    else:
        print("No alert needed.")
    save_state(path, state)
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
