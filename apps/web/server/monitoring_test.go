package strauto

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

const testMonitorSecret = "monitor-secret-monitor-secret-0123"

// fakeServiceHealth answers rpc/service_health with body and counts the calls.
func fakeServiceHealth(t *testing.T, status int, body string) *int {
	t.Helper()
	calls := 0
	previous := httpClient
	t.Cleanup(func() { httpClient = previous })
	httpClient = &http.Client{Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) {
		calls++
		if req.Method != http.MethodPost || req.URL.Path != "/rest/v1/rpc/service_health" {
			t.Errorf("unexpected database request %s %s", req.Method, req.URL.Path)
		}
		if status == 0 {
			return nil, errors.New("connection refused")
		}
		return &http.Response{StatusCode: status, Header: make(http.Header), Body: io.NopCloser(strings.NewReader(body))}, nil
	})}
	return &calls
}

func queueHealthRequest(t *testing.T, method, auth string) *httptest.ResponseRecorder {
	t.Helper()
	req := httptest.NewRequest(method, "/api/queue_health", nil)
	if auth != "" {
		req.Header.Set("Authorization", auth)
	}
	rec := httptest.NewRecorder()
	QueueHealth(rec, req)
	return rec
}

func TestQueueHealthRequiresMonitorSecret(t *testing.T) {
	testConfig(t)
	calls := fakeServiceHealth(t, http.StatusOK, `{"healthy":true,"issues":[]}`)
	for name, tc := range map[string]struct{ secret, auth string }{
		"unset secret":          {"", "Bearer "},
		"short secret":          {"short", "Bearer short"},
		"missing header":        {testMonitorSecret, ""},
		"wrong secret":          {testMonitorSecret, "Bearer " + strings.Repeat("x", len(testMonitorSecret))},
		"worker secret refused": {testMonitorSecret, "Bearer worker-secret"},
		"no bearer prefix":      {testMonitorSecret, testMonitorSecret},
	} {
		t.Setenv("MONITOR_SECRET", tc.secret)
		if rec := queueHealthRequest(t, http.MethodGet, tc.auth); rec.Code != http.StatusUnauthorized {
			t.Errorf("%s: status %d", name, rec.Code)
		}
	}
	if *calls != 0 {
		t.Fatalf("unauthorized requests reached the database %d times", *calls)
	}
	t.Setenv("MONITOR_SECRET", testMonitorSecret)
	if rec := queueHealthRequest(t, http.MethodPost, "Bearer "+testMonitorSecret); rec.Code != http.StatusMethodNotAllowed {
		t.Fatalf("POST status %d", rec.Code)
	}
}

func TestQueueHealthReportsHealthyAndUnhealthy(t *testing.T) {
	testConfig(t)
	t.Setenv("MONITOR_SECRET", testMonitorSecret)
	auth := "Bearer " + testMonitorSecret

	fakeServiceHealth(t, http.StatusOK, `{"healthy":true,"issues":[],"queue":{"pending":1,"processing":0,"failed":0,"due":1,"oldest_due_seconds":30},
		"scheduler":{"jobs":1,"active_jobs":1,"last_status":"succeeded","seconds_since_last_run":12},"extra":"dropped"}`)
	rec := queueHealthRequest(t, http.MethodGet, auth)
	if rec.Code != http.StatusOK || rec.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("healthy: %d %v %s", rec.Code, rec.Header(), rec.Body.String())
	}
	var got map[string]any
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
		t.Fatal(err)
	}
	if got["healthy"] != true || got["extra"] != nil || got["queue"].(map[string]any)["due"] != float64(1) ||
		got["scheduler"].(map[string]any)["last_status"] != "succeeded" {
		t.Fatalf("healthy body: %s", rec.Body.String())
	}

	fakeServiceHealth(t, http.StatusOK, `{"healthy":false,"issues":["Events exhausted their retries."],"queue":{"failed":2},
		"scheduler":{"jobs":1,"active_jobs":1,"last_status":null,"seconds_since_last_run":null}}`)
	rec = queueHealthRequest(t, http.MethodGet, auth)
	if rec.Code != http.StatusServiceUnavailable || !strings.Contains(rec.Body.String(), `"issues":["Events exhausted their retries."]`) ||
		!strings.Contains(rec.Body.String(), `"healthy":false`) {
		t.Fatalf("unhealthy: %d %s", rec.Code, rec.Body.String())
	}

	// Issues always win, even if the healthy flag disagrees.
	fakeServiceHealth(t, http.StatusOK, `{"healthy":true,"issues":["Latest worker scheduler run failed."]}`)
	if rec = queueHealthRequest(t, http.MethodGet, auth); rec.Code != http.StatusServiceUnavailable || !strings.Contains(rec.Body.String(), `"healthy":false`) {
		t.Fatalf("contradictory report: %d %s", rec.Code, rec.Body.String())
	}
	// A report without issues or a healthy flag is not proof of health.
	fakeServiceHealth(t, http.StatusOK, `{}`)
	if rec = queueHealthRequest(t, http.MethodGet, auth); rec.Code != http.StatusServiceUnavailable || !strings.Contains(rec.Body.String(), `"issues":[]`) {
		t.Fatalf("empty report: %d %s", rec.Code, rec.Body.String())
	}
}

func TestQueueHealthHidesDatabaseFailures(t *testing.T) {
	testConfig(t)
	t.Setenv("MONITOR_SECRET", testMonitorSecret)
	for _, status := range []int{0, http.StatusNotFound, http.StatusInternalServerError} {
		fakeServiceHealth(t, status, `{"message":"function public.service_health does not exist","hint":"secret detail"}`)
		rec := queueHealthRequest(t, http.MethodGet, "Bearer "+testMonitorSecret)
		if rec.Code != http.StatusBadGateway || strings.Contains(rec.Body.String(), "service_health") || strings.Contains(rec.Body.String(), "secret") {
			t.Fatalf("database status %d: %d %s", status, rec.Code, rec.Body.String())
		}
	}
	t.Setenv("SESSION_SECRET", "short")
	if rec := queueHealthRequest(t, http.MethodGet, "Bearer "+testMonitorSecret); rec.Code != http.StatusServiceUnavailable {
		t.Fatalf("unconfigured server: %d", rec.Code)
	}
}
