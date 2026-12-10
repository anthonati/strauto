package strauto

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestStatsWindow(t *testing.T) {
	la, _ := time.LoadLocation("America/Los_Angeles")
	// Wednesday, Dec 2, 2026 at 23:30 in Los Angeles (Dec 3 in UTC).
	now := time.Date(2026, 12, 3, 7, 30, 0, 0, time.UTC)
	for _, tc := range []struct {
		key, from, to, bucket string
	}{
		{"7d", "2026-11-26", "2026-12-03", "day"},
		{"30d", "2026-11-03", "2026-12-03", "day"},
		{"90d", "2026-09-07", "2026-12-03", "week"},
		{"12m", "2026-01-01", "2026-12-03", "month"},
	} {
		from, to, bucket, ok := statsWindow(tc.key, now, la)
		if !ok || from.Format("2006-01-02") != tc.from || to.Format("2006-01-02") != tc.to || bucket != tc.bucket {
			t.Errorf("%s: %s..%s %s ok=%v", tc.key, from, to, bucket, ok)
		}
		if from.Location() != la || from.Hour() != 0 {
			t.Errorf("%s: window does not start at local midnight: %s", tc.key, from)
		}
		if to.Sub(from) > 400*24*time.Hour {
			t.Errorf("%s: window longer than the database allows", tc.key)
		}
	}
	if from, _, _, _ := statsWindow("90d", now, la); from.Weekday() != time.Monday {
		t.Errorf("weekly window starts on %s", from.Weekday())
	}
	if _, _, _, ok := statsWindow("5y", now, la); ok {
		t.Error("unknown range accepted")
	}
}

func TestAutomationStatsUsesSessionOwnerAndValidatesInput(t *testing.T) {
	testConfig(t)
	c, _ := readConfig()
	previous, previousNow := httpClient, timeNow
	t.Cleanup(func() { httpClient, timeNow = previous, previousNow })
	timeNow = func() time.Time { return time.Date(2026, 12, 3, 7, 30, 0, 0, time.UTC) }
	calls, seriesCalls := 0, 0
	httpClient = &http.Client{Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) {
		calls++
		body := ""
		switch req.URL.Path {
		case "/rest/v1/athletes":
			if req.URL.Query().Get("id") != "eq.42" {
				t.Fatalf("incorrect athlete filter: %s", req.URL)
			}
			body = `[{"id":42,"access_token":"do-not-expose","automation_subscriptions":[{"id":11,"rule_type":"mute_weight_training","enabled":true}]}]`
		case "/rest/v1/rpc/automation_updates_series":
			seriesCalls++
			var params map[string]any
			if err := json.NewDecoder(req.Body).Decode(&params); err != nil {
				t.Fatal(err)
			}
			if params["p_owner_id"] != float64(42) || params["p_bucket"] != "day" || params["p_tz"] != "America/Los_Angeles" ||
				params["p_from"] != "2026-11-26T08:00:00Z" || params["p_to"] != "2026-12-03T08:00:00Z" {
				t.Fatalf("unexpected series params: %v", params)
			}
			body = `[{"bucket_start":"2026-11-26","subscription_id":11,"updated_count":0},
				{"bucket_start":"2026-11-27","subscription_id":11,"updated_count":2},
				{"bucket_start":"2026-11-27","subscription_id":12,"updated_count":1}]`
		default:
			t.Fatalf("stats made an unexpected request: %s", req.URL)
		}
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(body)), Header: make(http.Header)}, nil
	})}

	unauth := httptest.NewRecorder()
	AutomationStats(unauth, httptest.NewRequest(http.MethodGet, "/api/automation_stats", nil))
	if unauth.Code != http.StatusUnauthorized || calls != 0 {
		t.Fatalf("unauthenticated request: %d, calls=%d", unauth.Code, calls)
	}

	get := func(query string) *httptest.ResponseRecorder {
		req := httptest.NewRequest(http.MethodGet, "/api/automation_stats"+query, nil)
		req.AddCookie(&http.Cookie{Name: sessionCookie, Value: newSession(c, 42)})
		rec := httptest.NewRecorder()
		AutomationStats(rec, req)
		return rec
	}
	for _, query := range []string{"?range=5y", "?range=7d&tz=Mars/Olympus", "?range=7d&tz=Local", "?range=7d&tz=../../etc/passwd"} {
		if rec := get(query); rec.Code != http.StatusBadRequest {
			t.Errorf("%s: got %d, want 400", query, rec.Code)
		}
	}
	if seriesCalls != 0 {
		t.Fatal("invalid input reached the series query")
	}

	rec := get("?range=7d&tz=America/Los_Angeles&owner_id=99")
	var got struct {
		Range, Bucket string
		Total         int64
		Buckets       []statsBucket
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil || rec.Code != 200 {
		t.Fatalf("stats response: %d %s", rec.Code, rec.Body.String())
	}
	if strings.Contains(rec.Body.String(), "do-not-expose") || got.Range != "7d" || got.Bucket != "day" || got.Total != 3 ||
		len(got.Buckets) != 2 || got.Buckets[1].Total != 3 || got.Buckets[1].ByRule["12"] != 1 || got.Buckets[0].Total != 0 {
		t.Fatalf("unexpected stats: %s", rec.Body.String())
	}

	post := httptest.NewRecorder()
	AutomationStats(post, httptest.NewRequest(http.MethodPost, "/api/automation_stats", nil))
	if post.Code != http.StatusMethodNotAllowed {
		t.Fatalf("POST allowed: %d", post.Code)
	}
}
