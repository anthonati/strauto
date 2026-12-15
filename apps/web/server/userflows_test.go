package strauto

// Tests for every request the app's pages make: connecting with Strava, the
// signed-in account, and creating, editing, pausing, resuming and deleting
// automations. Worker cases cover what happens to an upload afterwards.

import (
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
)

type fakeCall struct {
	Method, Path, Query string
	Body                map[string]any
	Raw                 string
}

// fakeBackend stands in for Supabase and Strava. respond returns the status
// and body for each request; every request is recorded.
func fakeBackend(t *testing.T, respond func(call fakeCall) (int, string)) *[]fakeCall {
	t.Helper()
	previous := httpClient
	t.Cleanup(func() { httpClient = previous })
	calls := &[]fakeCall{}
	httpClient = &http.Client{Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) {
		call := fakeCall{Method: req.Method, Path: req.URL.Host + req.URL.Path, Query: req.URL.RawQuery}
		if req.Body != nil {
			raw, _ := io.ReadAll(req.Body)
			call.Raw = string(raw)
			_ = json.Unmarshal(raw, &call.Body)
		}
		*calls = append(*calls, call)
		status, body := respond(call)
		return &http.Response{StatusCode: status, Body: io.NopCloser(strings.NewReader(body)), Header: make(http.Header)}, nil
	})}
	return calls
}

func paths(calls []fakeCall) []string {
	out := make([]string, len(calls))
	for i, c := range calls {
		out[i] = c.Method + " " + c.Path
	}
	return out
}

func oauthCallback(t *testing.T, query string) *httptest.ResponseRecorder {
	t.Helper()
	req := httptest.NewRequest(http.MethodGet, "/api/oauth_callback?state=s1&"+query, nil)
	req.AddCookie(&http.Cookie{Name: stateCookie, Value: "s1"})
	response := httptest.NewRecorder()
	OauthCallback(response, req)
	return response
}

func sessionFrom(response *httptest.ResponseRecorder) *http.Cookie {
	for _, cookie := range response.Result().Cookies() {
		if cookie.Name == sessionCookie && cookie.MaxAge > 0 {
			return cookie
		}
	}
	return nil
}

const tokenResponse = `{"access_token":"access","refresh_token":"refresh","expires_at":9999999999,"scope":"%s","athlete":{"id":42,"firstname":"Alex","lastname":"Runner"}}`

func TestConnectWithStravaSignsTheAthleteIn(t *testing.T) {
	testConfig(t)
	calls := fakeBackend(t, func(call fakeCall) (int, string) {
		switch call.Path {
		case "www.strava.com/oauth/token":
			return 200, strings.Replace(tokenResponse, "%s", "read,activity:read,activity:write", 1)
		case "example.supabase.co/rest/v1/athletes":
			return 201, ""
		}
		t.Fatalf("unexpected request: %s %s", call.Method, call.Path)
		return 0, ""
	})
	response := oauthCallback(t, "code=abc&scope=read,activity:read,activity:write")
	if response.Code != http.StatusFound || response.Header().Get("Location") != "http://localhost:5173/" || sessionFrom(response) == nil {
		t.Fatalf("callback: %d %q", response.Code, response.Header().Get("Location"))
	}
	if got := paths(*calls); len(got) != 2 || got[0] != "POST www.strava.com/oauth/token" || got[1] != "POST example.supabase.co/rest/v1/athletes" {
		t.Fatalf("calls: %v", got)
	}
	save := (*calls)[1]
	if save.Query != "on_conflict=id" || !strings.Contains(save.Raw, `"id":42`) || strings.Contains(save.Raw, "mute_weight_training") {
		t.Fatalf("athlete save: %s %s", save.Query, save.Raw)
	}

	// The new session opens the dashboard.
	fakeBackend(t, func(call fakeCall) (int, string) {
		return 200, `[{"id":42,"first_name":"Alex","last_name":"Runner","automation_subscriptions":[]}]`
	})
	req := httptest.NewRequest(http.MethodGet, "/api/me", nil)
	req.AddCookie(sessionFrom(response))
	me := httptest.NewRecorder()
	Me(me, req)
	if me.Code != 200 || !strings.Contains(me.Body.String(), `"first_name":"Alex"`) || strings.Contains(me.Body.String(), "access") {
		t.Fatalf("me: %d %s", me.Code, me.Body.String())
	}
}

func TestConnectWithStravaFailuresReturnToLogin(t *testing.T) {
	for _, tt := range []struct {
		name, query, scope string
		tokenStatus        int
		saveStatus         int
		wantCode           int
		wantLocation       string
		wantPaths          []string
	}{
		// The Login page shows "Strava connection was cancelled."
		{name: "athlete cancels", query: "error=access_denied", wantCode: 302, wantLocation: "http://localhost:5173/?error=access_denied"},
		// The Login page asks for read and write access; the token is revoked.
		{name: "write access not granted", query: "code=abc&scope=read,activity:read", scope: "read,activity:read", tokenStatus: 200, wantCode: 302,
			wantLocation: "http://localhost:5173/?error=missing_scopes", wantPaths: []string{"POST www.strava.com/oauth/token", "POST www.strava.com/oauth/revoke"}},
		{name: "Strava token exchange fails", query: "code=abc", tokenStatus: 500, wantCode: http.StatusBadGateway,
			wantPaths: []string{"POST www.strava.com/oauth/token"}},
		// Never leave a granted token behind when the account cannot be saved.
		{name: "account cannot be saved", query: "code=abc", scope: "activity:read,activity:write", tokenStatus: 200, saveStatus: 503, wantCode: http.StatusBadGateway,
			wantPaths: []string{"POST www.strava.com/oauth/token", "POST example.supabase.co/rest/v1/athletes", "POST www.strava.com/oauth/revoke"}},
		{name: "code missing", query: "", wantCode: http.StatusBadRequest},
	} {
		t.Run(tt.name, func(t *testing.T) {
			testConfig(t)
			calls := fakeBackend(t, func(call fakeCall) (int, string) {
				switch call.Path {
				case "www.strava.com/oauth/token":
					return tt.tokenStatus, strings.Replace(tokenResponse, "%s", tt.scope, 1)
				case "www.strava.com/oauth/revoke":
					return 200, ""
				case "example.supabase.co/rest/v1/athletes":
					return tt.saveStatus, ""
				}
				return 0, ""
			})
			response := oauthCallback(t, tt.query)
			if response.Code != tt.wantCode || response.Header().Get("Location") != tt.wantLocation || sessionFrom(response) != nil {
				t.Fatalf("callback: %d %q", response.Code, response.Header().Get("Location"))
			}
			if got := paths(*calls); strings.Join(got, ",") != strings.Join(tt.wantPaths, ",") {
				t.Fatalf("calls: %v, want %v", got, tt.wantPaths)
			}
		})
	}
}

func TestMeRequiresAConnectedAthlete(t *testing.T) {
	testConfig(t)
	c, _ := readConfig()
	fakeBackend(t, func(call fakeCall) (int, string) { return 200, `[]` })
	for name, cookie := range map[string]*http.Cookie{
		"no session":           nil,
		"athlete disconnected": {Name: sessionCookie, Value: newSession(c, 42)},
	} {
		req := httptest.NewRequest(http.MethodGet, "/api/me", nil)
		if cookie != nil {
			req.AddCookie(cookie)
		}
		response := httptest.NewRecorder()
		Me(response, req)
		if response.Code != http.StatusUnauthorized {
			t.Fatalf("%s: %d", name, response.Code)
		}
	}
}

const signedInAthlete = `[{"id":42,"access_token":"access","expires_at":9999999999,"automation_subscriptions":[]}]`

func automationRequest(t *testing.T, method, body string) *httptest.ResponseRecorder {
	t.Helper()
	c, _ := readConfig()
	req := httptest.NewRequest(method, "/api/automation", strings.NewReader(body))
	req.Header.Set("Origin", "http://localhost:5173")
	req.AddCookie(&http.Cookie{Name: sessionCookie, Value: newSession(c, 42)})
	response := httptest.NewRecorder()
	Automation(response, req)
	return response
}

// The builder's Save, Pause, Resume and Delete buttons.
func TestAutomationBuilderSavesForTheSignedInAthlete(t *testing.T) {
	saved := `[{"id":7,"rule_type":"rename_activity","name":"Name runs","sport_type":"Run","action_value":"Easy run","enabled":true}]`
	for _, tt := range []struct {
		name, method, body string
		dbStatus           int
		dbBody             string
		wantCode           int
		wantRPC            string
		wantArgs           map[string]any
	}{
		{"create", "POST", `{"id":0,"name":" Name runs ","rule_type":"rename_activity","sport_type":"Run","action_value":" Easy run ","enabled":true}`, 200, saved, 201,
			"rpc/save_automation_v3", map[string]any{"p_owner_id": 42.0, "p_id": 0.0, "p_name": "Name runs", "p_action_value": "Easy run", "p_action_label": "", "p_enabled": true}},
		{"edit", "PATCH", `{"id":7,"name":"Name runs","rule_type":"rename_activity","sport_type":"TrailRun","action_value":"Easy run","conditions":[],"enabled":true}`, 200, saved, 200,
			"rpc/save_automation_v3", map[string]any{"p_id": 7.0, "p_sport_type": "TrailRun"}},
		{"pause", "PATCH", `{"id":7,"name":"Name runs","rule_type":"rename_activity","sport_type":"Run","action_value":"Easy run","conditions":[],"enabled":false}`, 200, saved, 200,
			"rpc/save_automation_v3", map[string]any{"p_id": 7.0, "p_enabled": false}},
		{"resume", "PATCH", `{"id":7,"name":"Name runs","rule_type":"rename_activity","sport_type":"Run","action_value":"Easy run","conditions":[],"enabled":true}`, 200, saved, 200,
			"rpc/save_automation_v3", map[string]any{"p_id": 7.0, "p_enabled": true}},
		{"delete", "DELETE", `{"id":7}`, 200, `true`, 204, "rpc/delete_automation", map[string]any{"p_owner_id": 42.0, "p_id": 7.0}},
		{"create with conditions", "POST", `{"id":0,"name":"Commutes","rule_type":"mark_commute","sport_type":"Ride","action_value":"","conditions":[{"field":"weekday","op":"in","value":[1,2,3,4,5]},{"field":"distance","op":"lte","value":12.5}],"enabled":true}`, 200, saved, 201,
			"rpc/save_automation_v3", map[string]any{"p_rule_type": "mark_commute"}},
		// Rules may overlap now; the first in the athlete's order wins.
		{"overlaps an enabled rule", "POST", `{"id":0,"name":"Mute all","rule_type":"mute_activity","sport_type":"*","action_value":"","enabled":true}`, 200, saved, 201, "rpc/save_automation_v3", nil},
		// A page from the previous release would otherwise erase the rule's conditions.
		{"edit from a page without conditions", "PATCH", `{"id":7,"name":"Name runs","rule_type":"rename_activity","sport_type":"Run","action_value":"Easy run","enabled":false}`, 200, saved, 400, "", nil},
		{"bad conditions", "POST", `{"id":0,"name":"Mute all","rule_type":"mute_activity","sport_type":"*","action_value":"","conditions":[{"field":"distance","op":"gte","value":-1}],"enabled":true}`, 200, saved, 400, "", nil},
		{"rejected by the database", "POST", `{"id":0,"name":"Mute all","rule_type":"mute_activity","sport_type":"*","action_value":"","enabled":true}`, 400, `{}`, 400, "rpc/save_automation_v3", nil},
		// The page maps these to its "limit of 10" and "no longer exists" messages.
		{"over the limit", "POST", `{"id":0,"name":"Mute all","rule_type":"mute_activity","sport_type":"*","action_value":"","enabled":false}`, 422, `{}`, 422, "rpc/save_automation_v3", nil},
		{"edit a deleted rule", "PATCH", `{"id":7,"name":"Mute all","rule_type":"mute_activity","sport_type":"*","action_value":"","conditions":[],"enabled":false}`, 404, `{}`, 404, "rpc/save_automation_v3", nil},
		{"delete a missing rule", "DELETE", `{"id":7}`, 200, `false`, 404, "rpc/delete_automation", nil},
		{"database unavailable", "POST", `{"id":0,"name":"Mute all","rule_type":"mute_activity","sport_type":"*","action_value":"","enabled":false}`, 503, `{}`, http.StatusBadGateway, "rpc/save_automation_v3", nil},
	} {
		t.Run(tt.name, func(t *testing.T) {
			testConfig(t)
			calls := fakeBackend(t, func(call fakeCall) (int, string) {
				if call.Method == "GET" {
					return 200, signedInAthlete
				}
				return tt.dbStatus, tt.dbBody
			})
			response := automationRequest(t, tt.method, tt.body)
			if response.Code != tt.wantCode {
				t.Fatalf("status %d %s", response.Code, response.Body.String())
			}
			if tt.wantRPC == "" {
				if len(*calls) > 1 {
					t.Fatalf("rejected rule reached the database: %v", paths(*calls))
				}
				return
			}
			last := (*calls)[len(*calls)-1]
			if last.Path != "example.supabase.co/rest/v1/"+tt.wantRPC {
				t.Fatalf("calls: %v", paths(*calls))
			}
			for k, v := range tt.wantArgs {
				if last.Body[k] != v {
					t.Fatalf("%s = %v, want %v (%s)", k, last.Body[k], v, last.Raw)
				}
			}
			if tt.wantRPC == "rpc/save_automation_v3" {
				want := `[]`
				if strings.Contains(tt.body, `"weekday"`) {
					want = `[{"field":"weekday","op":"in","value":[1,2,3,4,5]},{"field":"distance","op":"lte","value":12.5}]`
				}
				if got, _ := json.Marshal(last.Body["p_conditions"]); string(got) != want {
					t.Fatalf("p_conditions = %s, want %s", got, want)
				}
			}
			if tt.wantCode == 201 && !strings.Contains(response.Body.String(), `"name":"Name runs"`) {
				t.Fatalf("saved rule not returned: %s", response.Body.String())
			}
		})
	}
}

func TestAutomationBuilderRejectsInvalidRequestsBeforeSaving(t *testing.T) {
	for _, tt := range []struct {
		name, method, body string
		origin             string
		wantCode           int
	}{
		{"blank name", "POST", `{"id":0,"name":"  ","rule_type":"mute_activity","sport_type":"Run","action_value":"","enabled":true}`, "", 400},
		{"name too long", "POST", `{"id":0,"name":"` + strings.Repeat("x", 81) + `","rule_type":"mute_activity","sport_type":"Run","action_value":"","enabled":true}`, "", 400},
		{"rename without a title", "POST", `{"id":0,"name":"Rename","rule_type":"rename_activity","sport_type":"Run","action_value":" ","enabled":true}`, "", 400},
		{"title with a line break", "POST", `{"id":0,"name":"Rename","rule_type":"rename_activity","sport_type":"Run","action_value":"a\nb","enabled":true}`, "", 400},
		{"value on a mute rule", "POST", `{"id":0,"name":"Mute","rule_type":"mute_activity","sport_type":"Run","action_value":"x","enabled":true}`, "", 400},
		{"unknown sport", "POST", `{"id":0,"name":"Mute","rule_type":"mute_activity","sport_type":"Skydive","action_value":"","enabled":true}`, "", 400},
		{"unknown action", "POST", `{"id":0,"name":"Mute","rule_type":"delete_activity","sport_type":"Run","action_value":"","enabled":true}`, "", 400},
		{"enabled missing", "POST", `{"id":0,"name":"Mute","rule_type":"mute_activity","sport_type":"Run","action_value":""}`, "", 400},
		{"unknown field from an old page", "POST", `{"id":0,"name":"Mute","rule_type":"mute_activity","sport_type":"Run","action_value":"","enabled":true,"extra":1}`, "", 400},
		{"create with an ID", "POST", `{"id":7,"name":"Mute","rule_type":"mute_activity","sport_type":"Run","action_value":"","enabled":true}`, "", 400},
		{"edit without an ID", "PATCH", `{"id":0,"name":"Mute","rule_type":"mute_activity","sport_type":"Run","action_value":"","enabled":true}`, "", 400},
		{"delete without an ID", "DELETE", `{"id":0}`, "", 400},
		{"another site", "POST", `{"id":0,"name":"Mute","rule_type":"mute_activity","sport_type":"Run","action_value":"","enabled":true}`, "https://attacker.example", 403},
		{"unsupported method", "PUT", `{}`, "", 405},
	} {
		t.Run(tt.name, func(t *testing.T) {
			testConfig(t)
			c, _ := readConfig()
			calls := fakeBackend(t, func(call fakeCall) (int, string) { return 200, signedInAthlete })
			req := httptest.NewRequest(tt.method, "/api/automation", strings.NewReader(tt.body))
			origin := tt.origin
			if origin == "" {
				origin = "http://localhost:5173"
			}
			req.Header.Set("Origin", origin)
			req.AddCookie(&http.Cookie{Name: sessionCookie, Value: newSession(c, 42)})
			response := httptest.NewRecorder()
			Automation(response, req)
			if response.Code != tt.wantCode {
				t.Fatalf("status %d %s", response.Code, response.Body.String())
			}
			for _, call := range *calls {
				if call.Method != "GET" {
					t.Fatalf("saved despite invalid request: %v", paths(*calls))
				}
			}
		})
	}
}

func TestEnablingIsRefusedUntilProcessingIsConfigured(t *testing.T) {
	testConfig(t)
	t.Setenv("WORKER_SECRET", "")
	calls := fakeBackend(t, func(call fakeCall) (int, string) {
		if call.Method == "GET" {
			return 200, signedInAthlete
		}
		return 200, `[{"id":8,"rule_type":"mute_activity","name":"Mute","sport_type":"Run","action_value":"","enabled":false}]`
	})
	// The page offers "save it paused" instead.
	enabled := automationRequest(t, "POST", `{"id":0,"name":"Mute","rule_type":"mute_activity","sport_type":"Run","action_value":"","enabled":true}`)
	if enabled.Code != http.StatusServiceUnavailable || strings.TrimSpace(enabled.Body.String()) != "automation is not configured" || len(*calls) != 1 {
		t.Fatalf("enabled while unconfigured: %d %q %v", enabled.Code, enabled.Body.String(), paths(*calls))
	}
	paused := automationRequest(t, "POST", `{"id":0,"name":"Mute","rule_type":"mute_activity","sport_type":"Run","action_value":"","enabled":false}`)
	if paused.Code != http.StatusCreated {
		t.Fatalf("paused save: %d %s", paused.Code, paused.Body.String())
	}
}

func TestAutomationBuilderRequiresASession(t *testing.T) {
	testConfig(t)
	fakeBackend(t, func(call fakeCall) (int, string) {
		t.Fatalf("unexpected request: %s %s", call.Method, call.Path)
		return 0, ""
	})
	for _, method := range []string{"GET", "POST", "PATCH", "DELETE"} {
		req := httptest.NewRequest(method, "/api/automation", strings.NewReader(`{}`))
		req.Header.Set("Origin", "http://localhost:5173")
		response := httptest.NewRecorder()
		Automation(response, req)
		if response.Code != http.StatusUnauthorized {
			t.Fatalf("%s without a session: %d", method, response.Code)
		}
	}
}

func TestNewUploadIsQueuedForTheWorker(t *testing.T) {
	for _, tt := range []struct {
		name     string
		dbStatus int
		wantCode int
	}{
		{"queued", 204, 200},
		// A non-200 makes Strava deliver the event again.
		{"queue unavailable", 503, http.StatusBadGateway},
	} {
		t.Run(tt.name, func(t *testing.T) {
			testConfig(t)
			calls := fakeBackend(t, func(call fakeCall) (int, string) { return tt.dbStatus, "" })
			body := `{"owner_id":42,"object_id":2,"subscription_id":9,"object_type":"activity","aspect_type":"create","event_time":1700000000}`
			response := httptest.NewRecorder()
			Webhook(response, httptest.NewRequest(http.MethodPost, "/api/webhook?key=callback-secret", strings.NewReader(body)))
			if response.Code != tt.wantCode || len(*calls) != 1 {
				t.Fatalf("status %d calls %v", response.Code, paths(*calls))
			}
			call := (*calls)[0]
			if call.Path != "example.supabase.co/rest/v1/rpc/enqueue_activity_event" || call.Body["p_owner_id"] != 42.0 ||
				call.Body["p_activity_id"] != 2.0 || call.Body["p_subscription_id"] != 9.0 || call.Body["p_event_time"] != 1700000000.0 {
				t.Fatalf("enqueue: %s %s", call.Path, call.Raw)
			}
		})
	}
}

// What the worker does with an upload, as shown by the dashboard's counts and
// recent runs.
func TestWorkerOutcomesForUploads(t *testing.T) {
	muteLifts := `{"id":11,"rule_type":"mute_activity","name":"Quiet lifts","sport_type":"WeightTraining","action_value":"","enabled":%t}`
	tagRides := `{"id":12,"rule_type":"mark_commute","name":"Tag rides","sport_type":"Ride","action_value":"","enabled":true}`
	for _, tt := range []struct {
		name       string
		rules      string
		activity   string
		wantStrava []string
		wantRuns   []automationRun
		wantErr    bool
	}{
		{"non-matching upload is checked, not changed", "[" + strings.Replace(muteLifts, "%t", "true", 1) + "]",
			`{"id":2,"name":"Lunch Run","sport_type":"Run","athlete":{"id":42}}`,
			[]string{"GET www.strava.com/api/v3/activities/2"}, []automationRun{{11, true, "skipped", "sport_mismatch"}}, false},
		// A second delivery of an upload that was already muted changes nothing.
		{"duplicate delivery after a mute", "[" + strings.Replace(muteLifts, "%t", "true", 1) + "]",
			`{"id":2,"name":"Lift","sport_type":"WeightTraining","hide_from_home":true,"athlete":{"id":42}}`,
			[]string{"GET www.strava.com/api/v3/activities/2"}, []automationRun{{11, true, "skipped", "already_set"}}, false},
		{"paused rule is not checked", "[" + strings.Replace(muteLifts, "%t", "false", 1) + "," + tagRides + "]",
			`{"id":2,"name":"Lift","sport_type":"WeightTraining","athlete":{"id":42}}`,
			[]string{"GET www.strava.com/api/v3/activities/2"}, []automationRun{{12, true, "skipped", "sport_mismatch"}}, false},
		{"every rule paused", "[" + strings.Replace(muteLifts, "%t", "false", 1) + "]", ``, nil, nil, false},
		{"activity no longer available", "[" + strings.Replace(muteLifts, "%t", "true", 1) + "]", `404`,
			[]string{"GET www.strava.com/api/v3/activities/2"}, []automationRun{{11, false, "failed", ""}}, true},
		{"someone else's activity", "[" + strings.Replace(muteLifts, "%t", "true", 1) + "]",
			`{"id":2,"name":"Lift","sport_type":"WeightTraining","athlete":{"id":99}}`,
			[]string{"GET www.strava.com/api/v3/activities/2"}, []automationRun{{11, false, "failed", ""}}, true},
	} {
		t.Run(tt.name, func(t *testing.T) {
			testConfig(t)
			c, _ := readConfig()
			var recorded []automationRun
			var strava []string
			fakeBackend(t, func(call fakeCall) (int, string) {
				switch {
				case call.Path == "example.supabase.co/rest/v1/athletes":
					return 200, `[{"id":42,"access_token":"access","expires_at":9999999999,"automation_subscriptions":` + tt.rules + `}]`
				case call.Path == "example.supabase.co/rest/v1/rpc/record_automation_runs_v2":
					raw, _ := json.Marshal(call.Body["p_runs"])
					_ = json.Unmarshal(raw, &recorded)
					return 204, ""
				case strings.HasPrefix(call.Path, "www.strava.com/"):
					strava = append(strava, call.Method+" "+call.Path)
					if tt.activity == "404" {
						return 404, `{}`
					}
					return 200, tt.activity
				}
				t.Fatalf("unexpected request: %s %s", call.Method, call.Path)
				return 0, ""
			})
			err := processEvent(httptest.NewRequest(http.MethodPost, "/api/process_events", nil), c, queuedEvent{OwnerID: 42, ActivityID: 2})
			if (err != nil) != tt.wantErr {
				t.Fatalf("error = %v", err)
			}
			if strings.Join(strava, ",") != strings.Join(tt.wantStrava, ",") {
				t.Fatalf("Strava calls %v, want %v", strava, tt.wantStrava)
			}
			if len(recorded) != len(tt.wantRuns) {
				t.Fatalf("recorded %+v, want %+v", recorded, tt.wantRuns)
			}
			for i := range recorded {
				if recorded[i] != tt.wantRuns[i] {
					t.Fatalf("recorded %+v, want %+v", recorded, tt.wantRuns)
				}
			}
		})
	}
}

func TestWorkerRefreshesAnExpiringToken(t *testing.T) {
	testConfig(t)
	c, _ := readConfig()
	var order []string
	fakeBackend(t, func(call fakeCall) (int, string) {
		order = append(order, call.Method+" "+call.Path)
		switch {
		case call.Method == "GET" && call.Path == "example.supabase.co/rest/v1/athletes":
			return 200, `[{"id":42,"access_token":"old","refresh_token":"refresh","expires_at":1,"automation_subscriptions":[{"id":11,"rule_type":"mute_activity","name":"Mute","sport_type":"*","action_value":"","enabled":true}]}]`
		case call.Path == "www.strava.com/oauth/token":
			form, _ := url.ParseQuery(call.Raw)
			if form.Get("grant_type") != "refresh_token" || form.Get("refresh_token") != "refresh" {
				t.Fatalf("refresh request: %s", call.Raw)
			}
			return 200, `{"access_token":"new","refresh_token":"refresh2","expires_at":9999999999}`
		case call.Method == "PATCH" && call.Path == "example.supabase.co/rest/v1/athletes":
			if call.Body["access_token"] != "new" || call.Body["refresh_token"] != "refresh2" {
				t.Fatalf("tokens not saved: %s", call.Raw)
			}
			return 204, ""
		case call.Path == "www.strava.com/api/v3/activities/2":
			return 200, `{"id":2,"name":"Run","sport_type":"Run","hide_from_home":true,"athlete":{"id":42}}`
		case call.Path == "example.supabase.co/rest/v1/rpc/record_automation_runs_v2":
			return 204, ""
		}
		t.Fatalf("unexpected request: %s %s", call.Method, call.Path)
		return 0, ""
	})
	previous := httpClient
	httpClient = &http.Client{Transport: roundTripFunc(func(req *http.Request) (*http.Response, error) {
		if strings.HasPrefix(req.URL.Path, "/api/v3/") && req.Header.Get("Authorization") != "Bearer new" {
			t.Fatalf("Strava called with the old token")
		}
		return previous.Transport.RoundTrip(req)
	})}
	if err := processEvent(httptest.NewRequest(http.MethodPost, "/api/process_events", nil), c, queuedEvent{OwnerID: 42, ActivityID: 2}); err != nil {
		t.Fatal(err)
	}
	want := "GET example.supabase.co/rest/v1/athletes,POST www.strava.com/oauth/token,PATCH example.supabase.co/rest/v1/athletes,GET www.strava.com/api/v3/activities/2,POST example.supabase.co/rest/v1/rpc/record_automation_runs_v2"
	if strings.Join(order, ",") != want {
		t.Fatalf("order:\n%v\nwant:\n%s", order, want)
	}
}
