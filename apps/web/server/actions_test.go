package strauto

// Tests for the sport type, trainer and gear actions, the gear list the rule
// editor reads, and the optional gear permission.

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
)

func TestNewActionDefinitions(t *testing.T) {
	rule := func(ruleType, sport, value, label string) automationSubscription {
		return automationSubscription{Name: "Rule", RuleType: ruleType, SportType: sport, ActionValue: value, ActionLabel: label}
	}
	for _, tc := range []struct {
		name  string
		rule  automationSubscription
		valid bool
	}{
		{"sport change", rule("set_sport_type", "Run", "TrailRun", ""), true},
		{"sport change from any", rule("set_sport_type", "*", "Workout", ""), true},
		{"sport change to the same sport", rule("set_sport_type", "Run", "Run", ""), false},
		{"sport change to any", rule("set_sport_type", "Run", "*", ""), false},
		{"sport change to unsupported sport", rule("set_sport_type", "Run", "Kitesurf", ""), false},
		{"trainer", rule("mark_trainer", "Ride", "", ""), true},
		{"trainer with a value", rule("mark_trainer", "Ride", "yes", ""), false},
		{"gear", rule("set_gear", "Ride", "b1234567", "Road bike"), true},
		{"gear before its label is known", rule("set_gear", "Ride", "g42", ""), true},
		{"gear with a bad ID", rule("set_gear", "Ride", "b12/34", ""), false},
		{"gear without an ID", rule("set_gear", "Ride", "", ""), false},
		{"gear with a long label", rule("set_gear", "Ride", "b1", strings.Repeat("x", 101)), false},
		{"label on another action", rule("rename_activity", "Run", "Easy", "Label"), false},
	} {
		if got := tc.rule.valid(); got != tc.valid {
			t.Errorf("%s: valid = %v", tc.name, got)
		}
	}
}

// fakeStravaUpdate answers the activity update with the fields it was sent
// merged over the original, unless confirm is false.
func fakeStravaUpdate(t *testing.T, original activity, confirm bool) *map[string]any {
	t.Helper()
	sent := &map[string]any{}
	fakeBackend(t, func(call fakeCall) (int, string) {
		if call.Method != http.MethodPut || call.Path != "www.strava.com/api/v3/activities/2" {
			t.Fatalf("unexpected request: %s %s", call.Method, call.Path)
		}
		*sent = call.Body
		merged := map[string]any{}
		raw, _ := json.Marshal(original)
		_ = json.Unmarshal(raw, &merged)
		if confirm {
			for k, v := range call.Body {
				merged[k] = v
			}
		}
		out, _ := json.Marshal(merged)
		return 200, string(out)
	})
	return sent
}

func TestWorkerAppliesNewActions(t *testing.T) {
	ride := activity{ID: 2, Name: "Evening Ride", SportType: "Ride", GearID: "b1"}
	ride.Athlete.ID = 1
	rules := []automationSubscription{
		{ID: 1, Name: "Indoor", RuleType: "set_sport_type", SportType: "Ride", ActionValue: "VirtualRide"},
		{ID: 2, Name: "Trainer", RuleType: "mark_trainer", SportType: "Ride"},
		{ID: 3, Name: "Road bike", RuleType: "set_gear", SportType: "*", ActionValue: "b2", ActionLabel: "Road bike"},
		{ID: 4, Name: "Runs only", RuleType: "set_gear", SportType: "Run", ActionValue: "g9"},
	}
	testConfig(t)
	sent := fakeStravaUpdate(t, ride, true)
	runs := make([]automationRun, len(rules))
	details := runActivity{Name: ride.Name, SportType: ride.SportType}
	if err := applyAutomations(context.Background(), "token", ride, rules, runs, &details); err != nil {
		t.Fatal(err)
	}
	// One update carries all three fields, all decided from the original activity.
	if len(*sent) != 3 || (*sent)["sport_type"] != "VirtualRide" || (*sent)["trainer"] != true || (*sent)["gear_id"] != "b2" {
		t.Fatalf("update body: %v", *sent)
	}
	for i, want := range []string{"applied", "applied", "applied", "skipped"} {
		if runs[i].Outcome != want {
			t.Errorf("rule %d outcome %q, want %q", rules[i].ID, runs[i].Outcome, want)
		}
	}
	if runs[3].Reason != "sport_mismatch" {
		t.Errorf("run-only gear rule reason %q", runs[3].Reason)
	}
	// Recent runs show the sport type Strava now reports.
	if details.SportType != "VirtualRide" {
		t.Errorf("details sport type %q", details.SportType)
	}
}

func TestWorkerSkipsAndVerifiesNewActions(t *testing.T) {
	done := activity{ID: 2, SportType: "VirtualRide", Trainer: true, GearID: "b2"}
	done.Athlete.ID = 1
	rules := []automationSubscription{
		{ID: 1, Name: "Indoor", RuleType: "set_sport_type", SportType: "*", ActionValue: "VirtualRide"},
		{ID: 2, Name: "Trainer", RuleType: "mark_trainer", SportType: "*"},
		{ID: 3, Name: "Bike", RuleType: "set_gear", SportType: "*", ActionValue: "b2"},
	}
	testConfig(t)
	fakeBackend(t, func(call fakeCall) (int, string) {
		t.Fatalf("no update expected: %s %s", call.Method, call.Path)
		return 0, ""
	})
	runs := make([]automationRun, len(rules))
	if err := applyAutomations(context.Background(), "token", done, rules, runs, &runActivity{}); err != nil {
		t.Fatal(err)
	}
	for i := range runs {
		if runs[i].Outcome != "skipped" || runs[i].Reason != "already_set" {
			t.Errorf("rule %d: %+v", rules[i].ID, runs[i])
		}
	}

	// Strava ignoring a field means the change failed, for every new action.
	ride := activity{ID: 2, SportType: "Ride"}
	ride.Athlete.ID = 1
	for _, rule := range rules {
		fakeStravaUpdate(t, ride, false)
		runs = make([]automationRun, 1)
		err := applyAutomations(context.Background(), "token", ride, []automationSubscription{rule}, runs, &runActivity{})
		if err == nil || runs[0].Outcome == "applied" {
			t.Errorf("unconfirmed %s: %v %+v", rule.RuleType, err, runs[0])
		}
	}
}

func gearAthlete(scopes, subscriptions string) string {
	return `[{"id":42,"access_token":"access","refresh_token":"refresh","expires_at":9999999999,"granted_scopes":"` + scopes + `","automation_subscriptions":` + subscriptions + `}]`
}

const stravaProfile = `{"id":42,"bikes":[{"id":"b2","name":"Zed retired","primary":false,"retired":true},{"id":"b1","name":" Road bike ","primary":false},{"id":"b3","name":"Gravel","primary":true}],
	"shoes":[{"id":"g7","name":"Pegasus","primary":true},{"id":"bad id","name":"Ignored"}]}`

func gearRequest(t *testing.T) *httptest.ResponseRecorder {
	t.Helper()
	c, _ := readConfig()
	req := httptest.NewRequest(http.MethodGet, "/api/gear", nil)
	req.AddCookie(&http.Cookie{Name: sessionCookie, Value: newSession(c, 42)})
	rec := httptest.NewRecorder()
	Gear(rec, req)
	return rec
}

func TestGearListNeedsTheGearPermission(t *testing.T) {
	testConfig(t)
	calls := fakeBackend(t, func(call fakeCall) (int, string) { return 200, gearAthlete("read,activity:read,activity:write", "[]") })
	rec := gearRequest(t)
	if rec.Code != 200 || rec.Body.String() != "{\"access\":false,\"gear\":[]}\n" {
		t.Fatalf("without permission: %d %s", rec.Code, rec.Body.String())
	}
	if len(*calls) != 1 {
		t.Fatalf("Strava was called without permission: %v", paths(*calls))
	}

	// With the permission: bikes then shoes, retired last, invalid IDs dropped.
	calls = fakeBackend(t, func(call fakeCall) (int, string) {
		if call.Path == "www.strava.com/api/v3/athlete" {
			return 200, stravaProfile
		}
		return 200, gearAthlete("activity:read,activity:write,profile:read_all", "[]")
	})
	rec = gearRequest(t)
	var got struct {
		Access bool       `json:"access"`
		Gear   []gearItem `json:"gear"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil || rec.Code != 200 || !got.Access {
		t.Fatalf("with permission: %d %s", rec.Code, rec.Body.String())
	}
	var order []string
	for _, g := range got.Gear {
		order = append(order, g.ID+":"+g.Kind+":"+g.Name)
	}
	if strings.Join(order, ",") != "b3:bike:Gravel,b1:bike:Road bike,b2:bike:Zed retired,g7:shoe:Pegasus" {
		t.Fatalf("gear order: %v", order)
	}

	// Permission removed in Strava: treated as not granted, not as an outage.
	fakeBackend(t, func(call fakeCall) (int, string) {
		if call.Path == "www.strava.com/api/v3/athlete" {
			return 401, `{"message":"Authorization Error"}`
		}
		return 200, gearAthlete("activity:read,activity:write,profile:read_all", "[]")
	})
	if rec = gearRequest(t); rec.Code != 200 || !strings.Contains(rec.Body.String(), `"access":false`) {
		t.Fatalf("revoked permission: %d %s", rec.Code, rec.Body.String())
	}
	fakeBackend(t, func(call fakeCall) (int, string) {
		if call.Path == "www.strava.com/api/v3/athlete" {
			return 500, `{"message":"secret upstream detail"}`
		}
		return 200, gearAthlete("activity:read,activity:write,profile:read_all", "[]")
	})
	if rec = gearRequest(t); rec.Code != http.StatusBadGateway || strings.Contains(rec.Body.String(), "secret") {
		t.Fatalf("Strava outage: %d %s", rec.Code, rec.Body.String())
	}
}

func TestGearListRefreshesAnExpiredToken(t *testing.T) {
	testConfig(t)
	calls := fakeBackend(t, func(call fakeCall) (int, string) {
		switch call.Path {
		case "www.strava.com/oauth/token":
			return 200, strings.Replace(tokenResponse, "%s", "", 1)
		case "www.strava.com/api/v3/athlete":
			return 200, stravaProfile
		}
		if call.Method == http.MethodPatch {
			return 204, ""
		}
		return 200, strings.Replace(gearAthlete("activity:read,activity:write,profile:read_all", "[]"), "9999999999", "1", 1)
	})
	if rec := gearRequest(t); rec.Code != 200 || !strings.Contains(rec.Body.String(), `"access":true`) {
		t.Fatalf("expired token: %d %s", rec.Code, rec.Body.String())
	}
	if got := strings.Join(paths(*calls), ","); !strings.Contains(got, "POST www.strava.com/oauth/token,PATCH example.supabase.co/rest/v1/athletes,GET www.strava.com/api/v3/athlete") {
		t.Fatalf("calls: %s", got)
	}
}

func TestSavingAGearRuleChecksTheGear(t *testing.T) {
	const withAccess = "activity:read,activity:write,profile:read_all"
	existing := `[{"id":7,"rule_type":"set_gear","name":"Road bike","sport_type":"Ride","action_value":"b1","action_label":"Road bike","enabled":true}]`
	saved := `[{"id":7,"rule_type":"set_gear","name":"Road bike","sport_type":"Ride","action_value":"b1","action_label":"Road bike","enabled":true}]`
	for _, tt := range []struct {
		name, method, body, scopes, subscriptions string
		wantCode                                  int
		wantLabel                                 string // sent to save_automation_v3; empty means no save
		wantStrava                                bool
	}{
		{"new rule, gear listed", "POST", `{"id":0,"name":"Road bike","rule_type":"set_gear","sport_type":"Ride","action_value":"b1","action_label":"Made up","enabled":true}`,
			withAccess, "[]", 201, "Road bike", true},
		{"new rule, no permission", "POST", `{"id":0,"name":"Road bike","rule_type":"set_gear","sport_type":"Ride","action_value":"b1","enabled":true}`,
			"activity:read,activity:write", "[]", 403, "", false},
		{"new rule, someone else's gear", "POST", `{"id":0,"name":"Road bike","rule_type":"set_gear","sport_type":"Ride","action_value":"b999","enabled":true}`,
			withAccess, "[]", 400, "", true},
		// Pausing keeps working after the permission is removed: same gear, no Strava call.
		{"pause, gear unchanged", "PATCH", `{"id":7,"name":"Road bike","rule_type":"set_gear","sport_type":"Ride","action_value":"b1","action_label":"Road bike","conditions":[],"enabled":false}`,
			"activity:read,activity:write", existing, 200, "Road bike", false},
		{"edit, new gear", "PATCH", `{"id":7,"name":"Shoes","rule_type":"set_gear","sport_type":"Run","action_value":"g7","conditions":[],"enabled":true}`,
			withAccess, existing, 200, "Pegasus", true},
	} {
		t.Run(tt.name, func(t *testing.T) {
			testConfig(t)
			var label any
			strava := false
			calls := fakeBackend(t, func(call fakeCall) (int, string) {
				switch call.Path {
				case "www.strava.com/api/v3/athlete":
					strava = true
					return 200, stravaProfile
				case "example.supabase.co/rest/v1/rpc/save_automation_v3":
					label = call.Body["p_action_label"]
					return 200, saved
				}
				return 200, gearAthlete(tt.scopes, tt.subscriptions)
			})
			rec := automationRequest(t, tt.method, tt.body)
			if rec.Code != tt.wantCode {
				t.Fatalf("status %d %s (calls %v)", rec.Code, rec.Body.String(), paths(*calls))
			}
			if strava != tt.wantStrava {
				t.Fatalf("Strava called = %v", strava)
			}
			if tt.wantLabel == "" && label != nil || tt.wantLabel != "" && label != tt.wantLabel {
				t.Fatalf("saved label %v, want %q", label, tt.wantLabel)
			}
		})
	}
}

func TestGearPermissionIsAskedForSeparately(t *testing.T) {
	testConfig(t)
	start := func(query string) (url.Values, string) {
		rec := httptest.NewRecorder()
		AuthStart(rec, httptest.NewRequest(http.MethodGet, "/api/auth_start"+query, nil))
		location, _ := url.Parse(rec.Header().Get("Location"))
		var state string
		for _, cookie := range rec.Result().Cookies() {
			if cookie.Name == stateCookie {
				state = cookie.Value
			}
		}
		return location.Query(), state
	}
	params, state := start("")
	if params.Get("scope") != "activity:read,activity:write" || strings.HasPrefix(state, gearStatePrefix) {
		t.Fatalf("plain connect: %v %q", params, state)
	}
	params, state = start("?access=gear")
	if params.Get("scope") != "activity:read,activity:write,profile:read_all" || !strings.HasPrefix(state, gearStatePrefix) || params.Get("state") != state {
		t.Fatalf("gear connect: %v %q", params, state)
	}

	for _, tt := range []struct{ granted, want string }{
		{"read,activity:read,activity:write,profile:read_all", "http://localhost:5173/?gear=connected"},
		{"read,activity:read,activity:write", "http://localhost:5173/?gear=declined"},
	} {
		fakeBackend(t, func(call fakeCall) (int, string) {
			if call.Path == "www.strava.com/oauth/token" {
				return 200, strings.Replace(tokenResponse, "%s", tt.granted, 1)
			}
			return 201, ""
		})
		req := httptest.NewRequest(http.MethodGet, "/api/oauth_callback?state=gear.s1&code=abc&scope="+url.QueryEscape(tt.granted), nil)
		req.AddCookie(&http.Cookie{Name: stateCookie, Value: "gear.s1"})
		rec := httptest.NewRecorder()
		OauthCallback(rec, req)
		if rec.Code != http.StatusFound || rec.Header().Get("Location") != tt.want || sessionFrom(rec) == nil {
			t.Fatalf("granted %q: %d %q", tt.granted, rec.Code, rec.Header().Get("Location"))
		}
	}
}
