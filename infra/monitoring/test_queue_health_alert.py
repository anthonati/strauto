"""Tests for queue_health_alert.py: python3 -m unittest discover -s infra/monitoring"""
import json
import os
import subprocess
import sys
import tempfile
import threading
import unittest
import urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

sys.path.insert(0, os.path.dirname(__file__))
import queue_health_alert as qha  # noqa: E402

SCRIPT = os.path.join(os.path.dirname(__file__), "queue_health_alert.py")
SECRET = "s" * 40
DAY = 24 * 3600

HEALTHY = {"status": "healthy", "issues": []}
FAILED = {"status": "unhealthy", "issues": ["Events exhausted their retries."]}
STALE = {"status": "unhealthy", "issues": ["No worker scheduler run in the last three minutes."]}
DOWN = {"status": "unreachable", "issues": ["The health endpoint could not be read: HTTP 502."]}


class Fake(BaseHTTPRequestHandler):
    """Health endpoint and Telegram API in one server. Class attributes steer it."""
    health = (200, {"healthy": True, "issues": []})
    telegram_status = 200
    sent = []
    auth = []

    def do_GET(self):
        Fake.auth.append(self.headers.get("Authorization"))
        status, body = Fake.health
        data = body.encode() if isinstance(body, str) else json.dumps(body).encode()
        self.send_response(status)
        self.end_headers()
        self.wfile.write(data)

    def do_POST(self):
        form = urllib.parse.parse_qs(self.rfile.read(int(self.headers["Content-Length"])).decode())
        Fake.sent.append((self.path, form["chat_id"][0], form["text"][0]))
        self.send_response(Fake.telegram_status)
        self.end_headers()
        self.wfile.write(b"{}")

    def log_message(self, *args):
        pass


class DecideTests(unittest.TestCase):
    def test_healthy_from_nothing_is_quiet(self):
        message, problem, state = qha.decide({}, HEALTHY, 100)
        self.assertEqual((message, problem, state["status"]), (None, False, "healthy"))

    def test_new_problem_alerts_once_then_reminds_daily(self):
        message, problem, state = qha.decide({}, FAILED, 100)
        self.assertTrue(problem)
        self.assertIn("needs attention", message)
        self.assertIn("Events exhausted their retries.", message)
        message, problem, state = qha.decide(state, FAILED, 100 + DAY - 1)
        self.assertEqual((message, problem), (None, False))
        self.assertEqual(state["alerted_at"], 100)
        message, problem, state = qha.decide(state, FAILED, 100 + DAY)
        self.assertTrue(problem)
        self.assertIn("daily reminder", message)
        self.assertEqual(state["alerted_at"], 100 + DAY)

    def test_changed_issues_alert_again(self):
        _, _, state = qha.decide({}, FAILED, 100)
        message, problem, _ = qha.decide(state, STALE, 200)
        self.assertTrue(problem)
        self.assertIn("No worker scheduler run", message)
        both = {"status": "unhealthy", "issues": FAILED["issues"] + STALE["issues"]}
        _, _, state = qha.decide({}, both, 100)
        reordered = {"status": "unhealthy", "issues": list(reversed(both["issues"]))}
        self.assertEqual(qha.decide(state, reordered, 200)[:2], (None, False))

    def test_recovery_is_announced_only_after_an_alert(self):
        _, _, state = qha.decide({}, FAILED, 100)
        message, problem, state = qha.decide(state, HEALTHY, 200)
        self.assertFalse(problem)
        self.assertIn("recovered", message)
        self.assertEqual(qha.decide(state, HEALTHY, 300)[0], None)

    def test_unreachable_needs_two_runs_in_a_row(self):
        message, problem, state = qha.decide({}, DOWN, 100)
        self.assertEqual((message, problem), (None, False))
        self.assertEqual(qha.decide(state, HEALTHY, 200)[:2], (None, False))  # a blip, never alerted
        message, problem, state = qha.decide(state, DOWN, 200)
        self.assertTrue(problem)
        self.assertIn("could not be read", message)

    def test_blip_during_known_problem_keeps_recovery_notice(self):
        _, _, state = qha.decide({}, FAILED, 100)
        message, problem, state = qha.decide(state, DOWN, 200)
        self.assertEqual((message, problem), (None, False))
        self.assertIn("recovered", qha.decide(state, HEALTHY, 300)[0])


class ScriptTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.server = ThreadingHTTPServer(("127.0.0.1", 0), Fake)
        threading.Thread(target=cls.server.serve_forever, daemon=True).start()
        cls.base = f"http://127.0.0.1:{cls.server.server_port}"

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()

    def setUp(self):
        Fake.health = (200, {"healthy": True, "issues": []})
        Fake.telegram_status = 200
        Fake.sent.clear()
        Fake.auth.clear()
        self.state = os.path.join(tempfile.mkdtemp(), "nested", "state.json")

    def run_script(self, telegram=True, **extra):
        env = {"PATH": os.environ.get("PATH", ""), "QUEUE_HEALTH_URL": self.base + "/api/queue_health",
               "MONITOR_SECRET": SECRET, "QUEUE_HEALTH_STATE": self.state, "QUEUE_HEALTH_RETRY_DELAY": "0",
               "TELEGRAM_API_BASE": self.base}
        if telegram:
            env.update(TELEGRAM_BOT_TOKEN="123:abc", TELEGRAM_CHAT_ID="42")
        env.update(extra)
        return subprocess.run([sys.executable, "-I", SCRIPT], env=env, capture_output=True, text=True, timeout=60)

    def test_healthy_run_sends_nothing_and_passes(self):
        r = self.run_script()
        self.assertEqual(r.returncode, 0, r.stdout)
        self.assertEqual(Fake.sent, [])
        self.assertEqual(Fake.auth, ["Bearer " + SECRET])

    def test_problem_alerts_telegram_fails_run_and_keeps_details_out_of_logs(self):
        Fake.health = (503, {"healthy": False, "issues": ["Events exhausted their retries."]})
        r = self.run_script()
        self.assertEqual(r.returncode, 1)
        self.assertEqual(len(Fake.sent), 1)
        path, chat, text = Fake.sent[0]
        self.assertEqual((path, chat), ("/bot123:abc/sendMessage", "42"))
        self.assertIn("Events exhausted their retries.", text)
        self.assertNotIn("exhausted", r.stdout + r.stderr)
        # The same problem on the next run is quiet and passes.
        r = self.run_script()
        self.assertEqual((r.returncode, len(Fake.sent)), (0, 1))
        # Recovery is announced and passes.
        Fake.health = (200, {"healthy": True, "issues": []})
        r = self.run_script()
        self.assertEqual(r.returncode, 0)
        self.assertIn("recovered", Fake.sent[-1][2])

    def test_failed_telegram_delivery_fails_and_retries_next_run(self):
        Fake.health = (503, {"healthy": False, "issues": ["Events exhausted their retries."]})
        Fake.telegram_status = 500
        r = self.run_script()
        self.assertEqual(r.returncode, 1)
        self.assertNotIn("123:abc", r.stdout + r.stderr)
        Fake.telegram_status = 200
        r = self.run_script()
        self.assertEqual(r.returncode, 1)
        self.assertEqual(len(Fake.sent), 2)  # retried, not suppressed as already sent

    def test_without_telegram_the_failed_run_is_the_alert(self):
        Fake.health = (503, {"healthy": False, "issues": ["Events exhausted their retries."]})
        r = self.run_script(telegram=False)
        self.assertEqual(r.returncode, 1)
        self.assertEqual(Fake.sent, [])

    def test_rejected_secret_alerts_immediately(self):
        Fake.health = (401, "unauthorized")
        r = self.run_script()
        self.assertEqual(r.returncode, 1)
        self.assertIn("secret was rejected", Fake.sent[-1][2])
        self.assertEqual(len(Fake.auth), 1)  # not retried

    def test_outage_alerts_on_second_run(self):
        for status, body in ((502, "service temporarily unavailable"), (503, "server configuration is incomplete"),
                             (200, "<html>login</html>"), (200, {"healthy": True})):
            with self.subTest(status=status, body=body):
                Fake.health = (status, body)
                Fake.sent.clear()
                Fake.auth.clear()
                os.path.exists(self.state) and os.remove(self.state)
                r = self.run_script()
                self.assertEqual((r.returncode, Fake.sent), (0, []))
                self.assertEqual(len(Fake.auth), qha.FETCH_ATTEMPTS)
                r = self.run_script()
                self.assertEqual(r.returncode, 1)
                self.assertIn("could not be read", Fake.sent[-1][2])

    def test_unreachable_host(self):
        r = self.run_script(QUEUE_HEALTH_URL="http://127.0.0.1:9/api/queue_health")
        self.assertEqual(r.returncode, 0)
        r = self.run_script(QUEUE_HEALTH_URL="http://127.0.0.1:9/api/queue_health")
        self.assertEqual(r.returncode, 1)
        self.assertIn("network error", Fake.sent[-1][2])

    def test_missing_configuration_fails(self):
        r = self.run_script(MONITOR_SECRET="")
        self.assertEqual(r.returncode, 1)
        self.assertIn("MONITOR_SECRET", r.stdout)
        self.assertEqual(Fake.auth, [])

    def test_corrupt_state_is_ignored(self):
        os.makedirs(os.path.dirname(self.state), exist_ok=True)
        with open(self.state, "w") as f:
            f.write("not json")
        self.assertEqual(self.run_script().returncode, 0)


if __name__ == "__main__":
    unittest.main()
