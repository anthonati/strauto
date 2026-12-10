package strauto

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
)

type roundTripFunc func(*http.Request) (*http.Response, error)

func (f roundTripFunc) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func testConfig(t *testing.T) {
	t.Helper()
	t.Setenv("APP_URL", "http://localhost:5173")
	t.Setenv("STRAVA_CLIENT_ID", "123")
	t.Setenv("STRAVA_CLIENT_SECRET", "test-secret")
	t.Setenv("SUPABASE_URL", "https://example.supabase.co")
	t.Setenv("SUPABASE_SECRET_KEY", "")
	t.Setenv("SUPABASE_SERVICE_ROLE_KEY", "test-key")
	t.Setenv("SESSION_SECRET", strings.Repeat("x", 32))
	t.Setenv("STRAVA_WEBHOOK_VERIFY_TOKEN", "verify-token")
	t.Setenv("STRAVA_WEBHOOK_SECRET", "callback-secret")
	t.Setenv("STRAVA_WEBHOOK_SUBSCRIPTION_ID", "9")
	t.Setenv("WORKER_SECRET", "worker-secret")
}

func TestHealthReflectsConfiguration(t *testing.T) {
	testConfig(t)
	ready := httptest.NewRecorder()
	Health(ready, httptest.NewRequest(http.MethodGet, "/api/health", nil))
	if ready.Code != http.StatusOK || !strings.Contains(ready.Body.String(), `"automation_configured":true`) {
		t.Fatalf("configured health: %d %s", ready.Code, ready.Body.String())
	}
	t.Setenv("STRAVA_WEBHOOK_SUBSCRIPTION_ID", "")
	partial := httptest.NewRecorder()
	Health(partial, httptest.NewRequest(http.MethodGet, "/api/health", nil))
	if partial.Code != http.StatusOK || !strings.Contains(partial.Body.String(), `"automation_configured":false`) {
		t.Fatalf("partially configured health: %d %s", partial.Code, partial.Body.String())
	}
	t.Setenv("SESSION_SECRET", "short")
	unready := httptest.NewRecorder()
	Health(unready, httptest.NewRequest(http.MethodGet, "/api/health", nil))
	if unready.Code != http.StatusServiceUnavailable || strings.Contains(unready.Body.String(), "SESSION_SECRET") {
		t.Fatalf("unconfigured health: %d %s", unready.Code, unready.Body.String())
	}
}

func TestSupabaseSecretKeyUsesApiKeyHeader(t *testing.T) {
	testConfig(t)
	t.Setenv("SUPABASE_SECRET_KEY", "sb_secret_test")
	c, err := readConfig()
	if err != nil {
		t.Fatal(err)
	}
	previous := httpClient
	t.Cleanup(func() { httpClient = previous })
	httpClient = &http.Client{Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) {
		if req.Header.Get("apikey") != "sb_secret_test" || req.Header.Get("Authorization") != "" {
			t.Errorf("incorrect Supabase auth headers: %v", req.Header)
		}
		return &http.Response{StatusCode: http.StatusOK, Header: make(http.Header), Body: io.NopCloser(strings.NewReader("[]"))}, nil
	})}
	var rows []athlete
	if _, err := dbRequest(httptest.NewRequest(http.MethodGet, "/", nil).Context(), c, http.MethodGet, "athletes", nil, nil, &rows); err != nil {
		t.Fatal(err)
	}
}

func TestOAuthStartAndStateRejection(t *testing.T) {
	testConfig(t)
	start := httptest.NewRecorder()
	AuthStart(start, httptest.NewRequest(http.MethodGet, "/api/auth_start", nil))
	if start.Code != http.StatusFound {
		t.Fatalf("start status = %d", start.Code)
	}
	location, err := url.Parse(start.Header().Get("Location"))
	if err != nil || location.Host != "www.strava.com" || location.Query().Get("scope") != "activity:read,activity:write" {
		t.Fatalf("unexpected authorization URL: %s", start.Header().Get("Location"))
	}
	if len(start.Result().Cookies()) != 1 || start.Result().Cookies()[0].Value != location.Query().Get("state") {
		t.Fatal("OAuth state cookie did not match redirect state")
	}
	callback := httptest.NewRecorder()
	req := httptest.NewRequest(http.MethodGet, "/api/oauth_callback?state=wrong&code=secret-code", nil)
	req.AddCookie(start.Result().Cookies()[0])
	OauthCallback(callback, req)
	if callback.Code != http.StatusBadRequest || strings.Contains(callback.Body.String(), "secret-code") {
		t.Fatalf("invalid state response: %d %s", callback.Code, callback.Body.String())
	}
}

func TestSessionRejectsTampering(t *testing.T) {
	testConfig(t)
	c, err := readConfig()
	if err != nil {
		t.Fatal(err)
	}
	req := httptest.NewRequest(http.MethodGet, "/api/me", nil)
	req.AddCookie(&http.Cookie{Name: sessionCookie, Value: newSession(c, 42)})
	if id, ok := sessionID(req, c); !ok || id != 42 {
		t.Fatal("valid session rejected")
	}
	req = httptest.NewRequest(http.MethodGet, "/api/me", nil)
	req.AddCookie(&http.Cookie{Name: sessionCookie, Value: newSession(c, 42) + "x"})
	if _, ok := sessionID(req, c); ok {
		t.Fatal("tampered session accepted")
	}
}

func TestWebhookVerificationUsesStravaToken(t *testing.T) {
	testConfig(t)
	for _, tt := range []struct {
		name  string
		query string
		want  int
	}{
		{"strava handshake without callback key", "hub.mode=subscribe&hub.challenge=abc&hub.verify_token=verify-token", http.StatusOK},
		{"handshake with callback key", "key=callback-secret&hub.mode=subscribe&hub.challenge=abc&hub.verify_token=verify-token", http.StatusOK},
		{"missing token", "key=callback-secret&hub.mode=subscribe&hub.challenge=abc", http.StatusForbidden},
		{"wrong token", "key=callback-secret&hub.mode=subscribe&hub.challenge=abc&hub.verify_token=wrong", http.StatusForbidden},
		{"missing challenge", "hub.mode=subscribe&hub.verify_token=verify-token", http.StatusForbidden},
		{"wrong mode", "hub.mode=unsubscribe&hub.challenge=abc&hub.verify_token=verify-token", http.StatusForbidden},
	} {
		t.Run(tt.name, func(t *testing.T) {
			response := httptest.NewRecorder()
			Webhook(response, httptest.NewRequest(http.MethodGet, "/api/webhook?"+tt.query, nil))
			if response.Code != tt.want {
				t.Fatalf("verification status: %d %s", response.Code, response.Body.String())
			}
			if tt.want == http.StatusOK && strings.TrimSpace(response.Body.String()) != `{"hub.challenge":"abc"}` {
				t.Fatalf("unexpected challenge response: %s", response.Body.String())
			}
		})
	}
}

func TestWebhookEventsRequireCallbackKeyAndSubscription(t *testing.T) {
	testConfig(t)
	for _, tt := range []struct {
		name  string
		query string
		body  string
		want  int
	}{
		{"missing key", "", `{"owner_id":1,"subscription_id":9}`, http.StatusForbidden},
		{"verification token cannot authorize events", "hub.verify_token=verify-token", `{"owner_id":1,"subscription_id":9}`, http.StatusForbidden},
		{"wrong key", "key=wrong", `{"owner_id":1,"subscription_id":9}`, http.StatusForbidden},
		{"wrong subscription", "key=callback-secret", `{"owner_id":1,"subscription_id":10}`, http.StatusForbidden},
		{"authenticated ignored event", "key=callback-secret", `{"owner_id":1,"subscription_id":9,"object_type":"activity","aspect_type":"update"}`, http.StatusOK},
	} {
		t.Run(tt.name, func(t *testing.T) {
			response := httptest.NewRecorder()
			Webhook(response, httptest.NewRequest(http.MethodPost, "/api/webhook?"+tt.query, strings.NewReader(tt.body)))
			if response.Code != tt.want {
				t.Fatalf("event status: %d %s", response.Code, response.Body.String())
			}
		})
	}
}

func TestProcessEventMutesMatchingStravaActivity(t *testing.T) {
	testConfig(t)
	c, err := readConfig()
	if err != nil {
		t.Fatal(err)
	}
	previous := httpClient
	t.Cleanup(func() { httpClient = previous })
	muted := false
	httpClient = &http.Client{Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) {
		body := ""
		status := http.StatusOK
		switch {
		case req.URL.Host == "example.supabase.co" && req.Method == http.MethodGet:
			body = `[{"id":1,"access_token":"access","refresh_token":"refresh","expires_at":9999999999,"automation_subscriptions":[{"id":11,"rule_type":"mute_weight_training","enabled":true}]}]`
		case req.URL.Path == "/rest/v1/rpc/record_automation_runs_v2":
			var batch struct {
				Runs []automationRun `json:"p_runs"`
			}
			if err := json.NewDecoder(req.Body).Decode(&batch); err != nil || len(batch.Runs) != 1 || batch.Runs[0] != (automationRun{SubscriptionID: 11, Checked: true, Outcome: "applied"}) {
				t.Errorf("incorrect run history: %+v (%v)", batch, err)
			}
			body = `null`
		case req.URL.Host == "www.strava.com" && req.Method == http.MethodGet:
			body = `{"id":2,"sport_type":"WeightTraining","hide_from_home":false,"athlete":{"id":1}}`
		case req.URL.Host == "www.strava.com" && req.Method == http.MethodPut:
			payload, readErr := io.ReadAll(req.Body)
			if readErr != nil || string(payload) != `{"hide_from_home":true}` || req.Header.Get("Authorization") != "Bearer access" {
				t.Errorf("incorrect Strava update: %s", payload)
			}
			muted = true
			body = `{"id":2,"hide_from_home":true,"athlete":{"id":1}}`
		default:
			t.Errorf("unexpected request: %s %s", req.Method, req.URL)
			status = http.StatusNotFound
		}
		return &http.Response{StatusCode: status, Header: make(http.Header), Body: io.NopCloser(strings.NewReader(body))}, nil
	})}
	if err := processEvent(httptest.NewRequest(http.MethodPost, "/api/process_events", nil), c, queuedEvent{OwnerID: 1, ActivityID: 2}); err != nil {
		t.Fatal(err)
	}
	if !muted {
		t.Fatal("matching activity was not muted")
	}
}

func TestActivityEditsInStravaRefreshRunDetails(t *testing.T) {
	testConfig(t)
	previous := httpClient
	t.Cleanup(func() { httpClient = previous })
	var got map[string]any
	httpClient = &http.Client{Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) {
		if req.URL.Path != "/rest/v1/rpc/update_run_activity" {
			t.Fatalf("unexpected request: %s %s", req.Method, req.URL)
		}
		if err := json.NewDecoder(req.Body).Decode(&got); err != nil {
			t.Fatal(err)
		}
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader("1")), Header: make(http.Header)}, nil
	})}
	for _, tt := range []struct {
		name, body string
		want       map[string]any
	}{
		{"title", `{"owner_id":1,"subscription_id":9,"object_id":2,"object_type":"activity","aspect_type":"update","updates":{"title":"Hill repeats"}}`,
			map[string]any{"p_owner_id": float64(1), "p_activity_id": float64(2), "p_activity_name": "Hill repeats", "p_activity_sport_type": ""}},
		{"type", `{"owner_id":1,"subscription_id":9,"object_id":2,"object_type":"activity","aspect_type":"update","updates":{"type":"WeightTraining"}}`,
			map[string]any{"p_owner_id": float64(1), "p_activity_id": float64(2), "p_activity_name": "", "p_activity_sport_type": "WeightTraining"}},
		// Visibility changes carry no details to refresh.
		{"privacy only", `{"owner_id":1,"subscription_id":9,"object_id":2,"object_type":"activity","aspect_type":"update","updates":{"private":"true"}}`, nil},
	} {
		t.Run(tt.name, func(t *testing.T) {
			got = nil
			response := httptest.NewRecorder()
			Webhook(response, httptest.NewRequest(http.MethodPost, "/api/webhook?key=callback-secret", strings.NewReader(tt.body)))
			if response.Code != http.StatusOK {
				t.Fatalf("event status: %d %s", response.Code, response.Body.String())
			}
			if len(got) != len(tt.want) {
				t.Fatalf("refresh %v, want %v", got, tt.want)
			}
			for k, v := range tt.want {
				if got[k] != v {
					t.Fatalf("refresh %v, want %v", got, tt.want)
				}
			}
		})
	}
}
