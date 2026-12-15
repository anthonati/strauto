package strauto

// Tests for rule conditions, the order rules run in, and saving that order.

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func conditions(t *testing.T, raw string) []ruleCondition {
	t.Helper()
	var out []ruleCondition
	if err := json.Unmarshal([]byte(raw), &out); err != nil {
		t.Fatalf("%s: %v", raw, err)
	}
	return out
}

// These mirror the valid and invalid sets in supabase/tests/rule_conditions.sql.
func TestConditionValidation(t *testing.T) {
	for _, raw := range []string{
		`[]`,
		`[{"field":"distance","op":"gte","value":3.1},{"field":"distance","op":"lte","value":26.2}]`,
		`[{"field":"distance","op":"gte","value":5},{"field":"distance","op":"lte","value":5}]`,
		`[{"field":"moving_time","op":"gte","value":1},{"field":"moving_time","op":"lte","value":2880}]`,
		`[{"field":"weekday","op":"in","value":[1,2,3,4,5,6,7]}]`,
		`[{"field":"start_time","op":"between","value":["22:00","05:30"]}]`,
		`[{"field":"trainer","op":"is","value":true},{"field":"commute","op":"is","value":false},{"field":"manual","op":"is","value":false}]`,
		`[{"field":"device_name","op":"contains","value":"Garmin Edge"}]`,
	} {
		if !validConditions(conditions(t, raw)) {
			t.Errorf("refused %s", raw)
		}
	}
	for _, raw := range []string{
		`[{"field":"distance","op":"gte","value":0}]`,
		`[{"field":"distance","op":"gte","value":-1}]`,
		`[{"field":"distance","op":"gte","value":1000.01}]`,
		`[{"field":"distance","op":"gte","value":1.234}]`,
		`[{"field":"distance","op":"gte","value":"5"}]`,
		`[{"field":"distance","op":"gte","value":1e2}]`,
		`[{"field":"distance","op":"gte","value":10},{"field":"distance","op":"lte","value":5}]`,
		`[{"field":"distance","op":"gte","value":5},{"field":"distance","op":"gte","value":6}]`,
		`[{"field":"distance","op":"eq","value":5}]`,
		`[{"field":"moving_time","op":"gte","value":0}]`,
		`[{"field":"moving_time","op":"gte","value":2881}]`,
		`[{"field":"moving_time","op":"gte","value":30.5}]`,
		`[{"field":"moving_time","op":"gte","value":60},{"field":"moving_time","op":"lte","value":30}]`,
		`[{"field":"weekday","op":"in","value":[]}]`,
		`[{"field":"weekday","op":"in","value":[0]}]`,
		`[{"field":"weekday","op":"in","value":[8]}]`,
		`[{"field":"weekday","op":"in","value":[1,1]}]`,
		`[{"field":"weekday","op":"in","value":[1.0]}]`,
		`[{"field":"weekday","op":"in","value":["1"]}]`,
		`[{"field":"start_time","op":"between","value":["06:00","06:00"]}]`,
		`[{"field":"start_time","op":"between","value":["24:00","06:00"]}]`,
		`[{"field":"start_time","op":"between","value":["6:00","07:00"]}]`,
		`[{"field":"start_time","op":"between","value":["06:00"]}]`,
		`[{"field":"trainer","op":"is","value":"true"}]`,
		`[{"field":"commute","op":"is","value":1}]`,
		`[{"field":"device_name","op":"contains","value":""}]`,
		`[{"field":"device_name","op":"contains","value":" Garmin"}]`,
		`[{"field":"device_name","op":"contains","value":"` + strings.Repeat("x", 61) + `"}]`,
		`[{"field":"title","op":"contains","value":"Run"}]`,
	} {
		if validConditions(conditions(t, raw)) {
			t.Errorf("accepted %s", raw)
		}
	}
	many := make([]ruleCondition, 11)
	for i := range many {
		many[i] = ruleCondition{Field: "device_name", Op: "contains", Value: json.RawMessage(`"x"`)}
	}
	if validConditions(many) {
		t.Error("accepted 11 conditions")
	}
}

func TestConditionsMatchActivities(t *testing.T) {
	// Saturday 2026-12-12 06:30 local time; Strava's "Z" is not UTC here.
	ride := activity{ID: 2, SportType: "Ride", Distance: 5 * metersPerMile, MovingTime: 1800,
		StartDateLocal: "2026-12-12T06:30:00Z", Trainer: true, DeviceName: "Garmin Edge 540"}
	sunday := ride
	sunday.StartDateLocal = "2026-12-13T23:59:00Z"
	for _, tc := range []struct {
		name, raw string
		a         activity
		want      bool
	}{
		{"distance at least, exact", `{"field":"distance","op":"gte","value":5}`, ride, true},
		{"distance at least, short", `{"field":"distance","op":"gte","value":5.01}`, ride, false},
		{"distance at most, exact", `{"field":"distance","op":"lte","value":5}`, ride, true},
		{"distance at most, long", `{"field":"distance","op":"lte","value":4.99}`, ride, false},
		{"moving time at least, exact", `{"field":"moving_time","op":"gte","value":30}`, ride, true},
		{"moving time at least, short", `{"field":"moving_time","op":"gte","value":31}`, ride, false},
		{"moving time at most", `{"field":"moving_time","op":"lte","value":29}`, ride, false},
		{"weekday Saturday", `{"field":"weekday","op":"in","value":[6,7]}`, ride, true},
		{"weekday weekdays only", `{"field":"weekday","op":"in","value":[1,2,3,4,5]}`, ride, false},
		{"Sunday is 7", `{"field":"weekday","op":"in","value":[7]}`, sunday, true},
		{"Sunday is not 0 or 1", `{"field":"weekday","op":"in","value":[1]}`, sunday, false},
		{"window includes its start", `{"field":"start_time","op":"between","value":["06:30","07:00"]}`, ride, true},
		{"window excludes its end", `{"field":"start_time","op":"between","value":["06:00","06:30"]}`, ride, false},
		{"window past midnight, early", `{"field":"start_time","op":"between","value":["22:00","07:00"]}`, ride, true},
		{"window past midnight, late", `{"field":"start_time","op":"between","value":["22:00","07:00"]}`, sunday, true},
		{"window past midnight, outside", `{"field":"start_time","op":"between","value":["22:00","06:00"]}`, ride, false},
		{"trainer is", `{"field":"trainer","op":"is","value":true}`, ride, true},
		{"trainer is not", `{"field":"trainer","op":"is","value":false}`, ride, false},
		{"commute is not", `{"field":"commute","op":"is","value":false}`, ride, true},
		{"manual is", `{"field":"manual","op":"is","value":true}`, ride, false},
		{"device contains, any case", `{"field":"device_name","op":"contains","value":"edge"}`, ride, true},
		{"device does not contain", `{"field":"device_name","op":"contains","value":"Wahoo"}`, ride, false},
		{"no start time", `{"field":"weekday","op":"in","value":[6]}`, activity{SportType: "Ride"}, false},
	} {
		c := conditions(t, "["+tc.raw+"]")[0]
		if got := c.matches(tc.a); got != tc.want {
			t.Errorf("%s: matches = %v", tc.name, got)
		}
	}
}

func TestWorkerChecksConditions(t *testing.T) {
	ride := activity{ID: 2, Name: "Morning Ride", SportType: "Ride", Distance: 8 * metersPerMile,
		StartDateLocal: "2026-12-14T07:45:00Z"} // a Monday
	ride.Athlete.ID = 1
	commute := conditions(t, `[{"field":"weekday","op":"in","value":[1,2,3,4,5]},{"field":"start_time","op":"between","value":["06:00","09:00"]},{"field":"distance","op":"lte","value":12}]`)
	long := conditions(t, `[{"field":"distance","op":"gte","value":20}]`)
	rules := []automationSubscription{
		{ID: 1, Name: "Commute", RuleType: "mark_commute", SportType: "Ride", Conditions: commute},
		{ID: 2, Name: "Long ride", RuleType: "mute_activity", SportType: "Ride", Conditions: long},
	}
	testConfig(t)
	sent := fakeStravaUpdate(t, ride, true)
	runs := make([]automationRun, len(rules))
	if err := applyAutomations(context.Background(), "token", ride, rules, runs, &runActivity{}); err != nil {
		t.Fatal(err)
	}
	if len(*sent) != 1 || (*sent)["commute"] != true {
		t.Fatalf("update body: %v", *sent)
	}
	if runs[0].Outcome != "applied" || runs[1].Outcome != "skipped" || runs[1].Reason != "condition_mismatch" {
		t.Fatalf("runs: %+v", runs)
	}
}

func TestFirstRuleWinsWhenRulesDisagree(t *testing.T) {
	run := activity{ID: 2, Name: "Morning Run", SportType: "Run"}
	run.Athlete.ID = 1
	rename := func(id int64, name string) automationSubscription {
		return automationSubscription{ID: id, Name: "Rule", RuleType: "rename_activity", SportType: "*", ActionValue: name}
	}
	testConfig(t)
	sent := fakeStravaUpdate(t, run, true)
	rules := []automationSubscription{rename(1, "Easy run"), rename(2, "Workout"), rename(3, "Easy run"),
		{ID: 4, Name: "Mute", RuleType: "mute_activity", SportType: "*"}}
	runs := make([]automationRun, len(rules))
	if err := applyAutomations(context.Background(), "token", run, rules, runs, &runActivity{}); err != nil {
		t.Fatal(err)
	}
	if len(*sent) != 2 || (*sent)["name"] != "Easy run" || (*sent)["hide_from_home"] != true {
		t.Fatalf("update body: %v", *sent)
	}
	want := []automationRun{{Outcome: "applied"}, {Outcome: "skipped", Reason: "overridden"}, {Outcome: "applied"}, {Outcome: "applied"}}
	for i := range want {
		if runs[i].Outcome != want[i].Outcome || runs[i].Reason != want[i].Reason {
			t.Errorf("rule %d: %+v, want %+v", rules[i].ID, runs[i], want[i])
		}
	}

	// The first rule still wins when the activity already has its value.
	named := run
	named.Name = "Easy run"
	fakeBackend(t, func(call fakeCall) (int, string) {
		t.Fatalf("no update expected: %s %s", call.Method, call.Path)
		return 0, ""
	})
	runs = make([]automationRun, 2)
	if err := applyAutomations(context.Background(), "token", named, rules[:2], runs, &runActivity{}); err != nil {
		t.Fatal(err)
	}
	if runs[0].Reason != "already_set" || runs[1].Reason != "overridden" {
		t.Fatalf("runs: %+v", runs)
	}
}

func TestWorkerRunsRulesInTheAthletesOrder(t *testing.T) {
	testConfig(t)
	c, _ := readConfig()
	var put map[string]any
	var recorded []automationRun
	fakeBackend(t, func(call fakeCall) (int, string) {
		switch {
		case call.Path == "example.supabase.co/rest/v1/athletes":
			return 200, `[{"id":1,"access_token":"access","expires_at":9999999999,"automation_subscriptions":[
				{"id":1,"rule_type":"rename_activity","name":"Older","sport_type":"*","action_value":"Older","position":2,"enabled":true},
				{"id":2,"rule_type":"rename_activity","name":"Moved up","sport_type":"*","action_value":"Moved up","position":1,"enabled":true}]}]`
		case call.Path == "example.supabase.co/rest/v1/rpc/record_automation_runs_v2":
			raw, _ := json.Marshal(call.Body["p_runs"])
			_ = json.Unmarshal(raw, &recorded)
			return 200, `null`
		case call.Method == http.MethodGet:
			return 200, `{"id":2,"name":"Run","sport_type":"Run","athlete":{"id":1}}`
		case call.Method == http.MethodPut:
			put = call.Body
			return 200, `{"id":2,"name":"Moved up","sport_type":"Run","athlete":{"id":1}}`
		}
		t.Fatalf("unexpected request: %s %s", call.Method, call.Path)
		return 0, ""
	})
	if err := processEvent(httptest.NewRequest(http.MethodPost, "/api/process_events", nil), c, queuedEvent{OwnerID: 1, ActivityID: 2}); err != nil {
		t.Fatal(err)
	}
	if put["name"] != "Moved up" {
		t.Fatalf("update: %v", put)
	}
	if len(recorded) != 2 || recorded[0].SubscriptionID != 2 || recorded[1].Reason != "overridden" {
		t.Fatalf("recorded: %+v", recorded)
	}
}

func orderRequest(t *testing.T, method, origin, body string) *httptest.ResponseRecorder {
	t.Helper()
	c, _ := readConfig()
	req := httptest.NewRequest(method, "/api/automation_order", strings.NewReader(body))
	req.Header.Set("Origin", origin)
	req.AddCookie(&http.Cookie{Name: sessionCookie, Value: newSession(c, 42)})
	rec := httptest.NewRecorder()
	AutomationOrder(rec, req)
	return rec
}

func TestSavingTheRuleOrder(t *testing.T) {
	for _, tc := range []struct {
		name, method, origin, body string
		dbStatus, wantCode         int
		wantDB                     bool
	}{
		{"saved", http.MethodPut, "http://localhost:5173", `{"ids":[3,1,2]}`, 204, 204, true},
		{"list changed", http.MethodPut, "http://localhost:5173", `{"ids":[3,1]}`, 409, 409, true},
		{"database unavailable", http.MethodPut, "http://localhost:5173", `{"ids":[1]}`, 503, http.StatusBadGateway, true},
		{"empty", http.MethodPut, "http://localhost:5173", `{"ids":[]}`, 0, 400, false},
		{"too many", http.MethodPut, "http://localhost:5173", `{"ids":[1,2,3,4,5,6,7,8,9,10,11]}`, 0, 400, false},
		{"unknown field", http.MethodPut, "http://localhost:5173", `{"ids":[1],"owner":7}`, 0, 400, false},
		{"other site", http.MethodPut, "https://evil.example", `{"ids":[1]}`, 0, 403, false},
		{"wrong method", http.MethodPost, "http://localhost:5173", `{"ids":[1]}`, 0, 405, false},
	} {
		t.Run(tc.name, func(t *testing.T) {
			testConfig(t)
			calls := fakeBackend(t, func(call fakeCall) (int, string) {
				if call.Method == http.MethodGet {
					return 200, signedInAthlete
				}
				return tc.dbStatus, ``
			})
			rec := orderRequest(t, tc.method, tc.origin, tc.body)
			if rec.Code != tc.wantCode {
				t.Fatalf("status %d %s", rec.Code, rec.Body.String())
			}
			var last fakeCall
			if len(*calls) > 0 {
				last = (*calls)[len(*calls)-1]
			}
			reached := last.Path == "example.supabase.co/rest/v1/rpc/reorder_automations"
			if reached != tc.wantDB {
				t.Fatalf("calls: %v", paths(*calls))
			}
			if reached {
				ids, _ := json.Marshal(last.Body["p_ids"])
				if last.Body["p_owner_id"] != 42.0 || !strings.HasPrefix(tc.body, `{"ids":`+string(ids)) {
					t.Fatalf("args: %s", last.Raw)
				}
			}
		})
	}
}
