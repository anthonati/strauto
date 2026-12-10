package strauto

import (
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// Revoking access from Strava's settings must remove the athlete. Rules, run
// history and queued work go with it through the database's cascades
// (covered by the SQL suites).
func TestStravaDeauthorizationDeletesAthlete(t *testing.T) {
	for _, tt := range []struct {
		name, body string
		dbStatus   int
		wantDelete bool
		wantCode   int
	}{
		{"deauthorized", `{"owner_id":7,"object_id":7,"subscription_id":9,"object_type":"athlete","aspect_type":"update","updates":{"authorized":"false"}}`, 204, true, 200},
		{"any aspect type", `{"owner_id":7,"object_id":7,"subscription_id":9,"object_type":"athlete","aspect_type":"delete","updates":{"authorized":"false"}}`, 204, true, 200},
		{"already gone", `{"owner_id":7,"object_id":7,"subscription_id":9,"object_type":"athlete","aspect_type":"update","updates":{"authorized":"false"}}`, 204, true, 200},
		// A non-200 makes Strava deliver the event again.
		{"database down", `{"owner_id":7,"object_id":7,"subscription_id":9,"object_type":"athlete","aspect_type":"update","updates":{"authorized":"false"}}`, 503, true, http.StatusBadGateway},
		{"other athlete update", `{"owner_id":7,"object_id":7,"subscription_id":9,"object_type":"athlete","aspect_type":"update","updates":{"authorized":"true"}}`, 204, false, 200},
		{"activity cannot deauthorize", `{"owner_id":7,"object_id":3,"subscription_id":9,"object_type":"activity","aspect_type":"update","updates":{"authorized":"false"}}`, 204, false, 200},
	} {
		t.Run(tt.name, func(t *testing.T) {
			testConfig(t)
			previous := httpClient
			t.Cleanup(func() { httpClient = previous })
			deleted := false
			httpClient = &http.Client{Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) {
				if req.Method != http.MethodDelete || req.URL.Path != "/rest/v1/athletes" || req.URL.RawQuery != "id=eq.7" {
					t.Fatalf("unexpected request: %s %s", req.Method, req.URL)
				}
				deleted = true
				return &http.Response{StatusCode: tt.dbStatus, Body: io.NopCloser(strings.NewReader("")), Header: make(http.Header)}, nil
			})}
			response := httptest.NewRecorder()
			Webhook(response, httptest.NewRequest(http.MethodPost, "/api/webhook?key=callback-secret", strings.NewReader(tt.body)))
			if deleted != tt.wantDelete || response.Code != tt.wantCode {
				t.Fatalf("deleted=%t status=%d, want deleted=%t status=%d", deleted, response.Code, tt.wantDelete, tt.wantCode)
			}
		})
	}
}

func TestDisconnectRevokesStravaAccessThenDeletes(t *testing.T) {
	for _, tt := range []struct {
		name         string
		revokeStatus int
		wantDelete   bool
		wantCode     int
	}{
		{"revoked", 200, true, http.StatusNoContent},
		// Keep the account so the athlete can try again rather than leave
		// Strava access in place with no way to revoke it from Strauto.
		{"Strava unavailable", 503, false, http.StatusBadGateway},
	} {
		t.Run(tt.name, func(t *testing.T) {
			testConfig(t)
			c, _ := readConfig()
			previous := httpClient
			t.Cleanup(func() { httpClient = previous })
			var calls []string
			httpClient = &http.Client{Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) {
				body, status := "", 200
				switch {
				case req.Method == http.MethodGet && req.URL.Path == "/rest/v1/athletes":
					body = `[{"id":42,"access_token":"access","refresh_token":"refresh-42","expires_at":9999999999,"automation_subscriptions":[]}]`
				case req.Method == http.MethodPost && req.URL.String() == "https://www.strava.com/oauth/revoke":
					user, pass, ok := req.BasicAuth()
					payload, _ := io.ReadAll(req.Body)
					if !ok || user != "123" || pass != "test-secret" || string(payload) != "token=refresh-42&token_type_hint=refresh_token" {
						t.Errorf("incorrect revoke request: %s", payload)
					}
					status = tt.revokeStatus
				case req.Method == http.MethodDelete && req.URL.Path == "/rest/v1/athletes" && req.URL.RawQuery == "id=eq.42":
					status = 204
				default:
					t.Fatalf("unexpected request: %s %s", req.Method, req.URL)
				}
				calls = append(calls, req.Method+" "+req.URL.Path)
				return &http.Response{StatusCode: status, Body: io.NopCloser(strings.NewReader(body)), Header: make(http.Header)}, nil
			})}
			req := httptest.NewRequest(http.MethodPost, "/api/disconnect", nil)
			req.Header.Set("Origin", "http://localhost:5173")
			req.AddCookie(&http.Cookie{Name: sessionCookie, Value: newSession(c, 42)})
			response := httptest.NewRecorder()
			Disconnect(response, req)
			deleted := len(calls) > 0 && calls[len(calls)-1] == "DELETE /rest/v1/athletes"
			if response.Code != tt.wantCode || deleted != tt.wantDelete {
				t.Fatalf("status=%d calls=%v", response.Code, calls)
			}
			if tt.wantDelete && !strings.Contains(response.Header().Get("Set-Cookie"), "Max-Age=0") {
				t.Fatalf("session cookie not cleared: %q", response.Header().Get("Set-Cookie"))
			}
		})
	}
}

func TestDisconnectRequiresSessionAndOrigin(t *testing.T) {
	testConfig(t)
	c, _ := readConfig()
	previous := httpClient
	t.Cleanup(func() { httpClient = previous })
	httpClient = &http.Client{Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) {
		t.Fatalf("unexpected request: %s %s", req.Method, req.URL)
		return nil, nil
	})}
	crossSite := httptest.NewRequest(http.MethodPost, "/api/disconnect", nil)
	crossSite.Header.Set("Origin", "https://attacker.example")
	crossSite.AddCookie(&http.Cookie{Name: sessionCookie, Value: newSession(c, 42)})
	noSession := httptest.NewRequest(http.MethodPost, "/api/disconnect", nil)
	noSession.Header.Set("Origin", "http://localhost:5173")
	for name, req := range map[string]*http.Request{"cross-site": crossSite, "no session": noSession} {
		response := httptest.NewRecorder()
		Disconnect(response, req)
		if response.Code != http.StatusForbidden && response.Code != http.StatusUnauthorized {
			t.Fatalf("%s: status %d", name, response.Code)
		}
	}
}
