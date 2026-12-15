package strauto

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
)

type athlete struct {
	ID                 int64                    `json:"id"`
	FirstName          string                   `json:"first_name"`
	LastName           string                   `json:"last_name"`
	AccessToken        string                   `json:"access_token"`
	RefreshToken       string                   `json:"refresh_token"`
	ExpiresAt          int64                    `json:"expires_at"`
	GrantedScopes      string                   `json:"granted_scopes"`
	MuteWeightTraining bool                     `json:"mute_weight_training"`
	Subscriptions      []automationSubscription `json:"automation_subscriptions"`
}

type automationSubscription struct {
	ID          int64  `json:"id"`
	RuleType    string `json:"rule_type"`
	Name        string `json:"name"`
	SportType   string `json:"sport_type"`
	ActionValue string `json:"action_value"`
	// ActionLabel is the gear's name for set_gear rules, set by the server.
	ActionLabel string `json:"action_label"`
	// Conditions must all match, in addition to SportType.
	Conditions []ruleCondition `json:"conditions"`
	// Position orders rules; when two set the same field differently, the first wins.
	Position int  `json:"position"`
	Enabled  bool `json:"enabled"`
}

type automationSummary struct {
	automationSubscription
	ActivitiesChecked int64   `json:"activities_checked"`
	ActivitiesUpdated int64   `json:"activities_updated"`
	FailedActivities  int64   `json:"failed_activities"`
	LastRunAt         *string `json:"last_run_at"`
	LastOutcome       *string `json:"last_outcome"`
}

func (a athlete) muteSubscription() automationSubscription {
	for _, subscription := range a.Subscriptions {
		if subscription.RuleType == "mute_weight_training" {
			return subscription
		}
	}
	return automationSubscription{}
}

type queuedEvent struct {
	ID         int64 `json:"id"`
	OwnerID    int64 `json:"owner_id"`
	ActivityID int64 `json:"activity_id"`
	Attempts   int   `json:"attempts"`
}

var errAthleteNotFound = errors.New("athlete not found")

func dbRequest(ctx context.Context, c config, method, path string, body any, headers map[string]string, result any) (int, error) {
	var data []byte
	var err error
	if body != nil {
		data, err = json.Marshal(body)
		if err != nil {
			return 0, err
		}
	}
	req, err := http.NewRequestWithContext(ctx, method, c.supabaseURL+"/rest/v1/"+path, bytes.NewReader(data))
	if err != nil {
		return 0, err
	}
	req.Header.Set("apikey", c.supabaseKey)
	if !strings.HasPrefix(c.supabaseKey, "sb_secret_") {
		// Legacy service-role keys are JWTs; current secret keys are not.
		req.Header.Set("Authorization", "Bearer "+c.supabaseKey)
	}
	req.Header.Set("Content-Type", "application/json")
	for k, v := range headers {
		req.Header.Set(k, v)
	}
	resp, err := httpClient.Do(req)
	if err != nil {
		return 0, err
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return resp.StatusCode, fmt.Errorf("database request returned %d", resp.StatusCode)
	}
	if result != nil {
		if err := json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(result); err != nil {
			return resp.StatusCode, err
		}
	}
	return resp.StatusCode, nil
}

func getAthlete(ctx context.Context, c config, id int64) (athlete, error) {
	var rows []athlete
	path := "athletes?id=eq." + strconv.FormatInt(id, 10) + "&select=*,automation_subscriptions(*)&limit=1"
	_, err := dbRequest(ctx, c, http.MethodGet, path, nil, nil, &rows)
	if err != nil {
		return athlete{}, err
	}
	if len(rows) == 0 {
		return athlete{}, errAthleteNotFound
	}
	a := rows[0]
	a.MuteWeightTraining = a.muteSubscription().Enabled
	return a, nil
}

type recentRun struct {
	AutomationID   int64  `json:"automation_id"`
	AutomationName string `json:"automation_name"`
	ActivityID     int64  `json:"activity_id"`
	Outcome        string `json:"outcome"`
	LastRunAt      string `json:"last_run_at"`
	Checked        bool   `json:"checked"`
	Updated        bool   `json:"updated"`
	RuleType       string `json:"rule_type"`
	RuleSportType  string `json:"rule_sport_type"`
	// Saved when the run was recorded; empty for runs recorded before 006.
	ActivityName      string `json:"activity_name"`
	ActivitySportType string `json:"activity_sport_type"`
	SkipReason        string `json:"skip_reason"`
}

type automationOverview struct {
	Automations []automationSummary `json:"automations"`
	RecentRuns  []recentRun         `json:"recent_runs"`
}

func automationDashboard(ctx context.Context, c config, ownerID int64) (automationOverview, error) {
	data := automationOverview{Automations: []automationSummary{}, RecentRuns: []recentRun{}}
	_, err := dbRequest(ctx, c, http.MethodPost, "rpc/automation_overview", map[string]any{"p_owner_id": ownerID}, nil, &data)
	for i := range data.Automations {
		data.Automations[i].automationSubscription = data.Automations[i].automationSubscription.normalized()
	}
	for i, run := range data.RecentRuns {
		rule := automationSubscription{RuleType: run.RuleType, SportType: run.RuleSportType, Name: run.AutomationName}.normalized()
		data.RecentRuns[i].RuleType, data.RecentRuns[i].RuleSportType = rule.RuleType, rule.SportType
	}
	return data, err
}

func saveAutomation(ctx context.Context, c config, ownerID int64, rule automationSubscription) (automationSubscription, int, error) {
	var rows []automationSubscription
	conditions := rule.Conditions
	if conditions == nil {
		conditions = []ruleCondition{}
	}
	status, err := dbRequest(ctx, c, http.MethodPost, "rpc/save_automation_v3", map[string]any{
		"p_owner_id": ownerID, "p_id": rule.ID, "p_name": rule.Name,
		"p_rule_type": rule.RuleType, "p_sport_type": rule.SportType,
		"p_action_value": rule.ActionValue, "p_action_label": rule.ActionLabel,
		"p_conditions": conditions, "p_enabled": rule.Enabled,
	}, nil, &rows)
	if err != nil {
		return automationSubscription{}, status, err
	}
	if len(rows) != 1 {
		return automationSubscription{}, 500, errors.New("unexpected automation save result")
	}
	return rows[0].normalized(), status, nil
}

// reorderAutomations sets the order of all the athlete's rules. It returns
// status 409 when ids is not exactly their current set of rules.
func reorderAutomations(ctx context.Context, c config, ownerID int64, ids []int64) (int, error) {
	return dbRequest(ctx, c, http.MethodPost, "rpc/reorder_automations", map[string]any{"p_owner_id": ownerID, "p_ids": ids}, nil, nil)
}

func deleteAutomation(ctx context.Context, c config, ownerID, id int64) (bool, error) {
	var deleted bool
	_, err := dbRequest(ctx, c, http.MethodPost, "rpc/delete_automation", map[string]any{"p_owner_id": ownerID, "p_id": id}, nil, &deleted)
	return deleted, err
}

// updateRunActivity copies a title or sport type edited in Strava onto runs
// already recorded for that activity.
func updateRunActivity(ctx context.Context, c config, ownerID, activityID int64, name, sportType string) error {
	_, err := dbRequest(ctx, c, http.MethodPost, "rpc/update_run_activity", map[string]any{
		"p_owner_id": ownerID, "p_activity_id": activityID,
		"p_activity_name": name, "p_activity_sport_type": sportType,
	}, nil, nil)
	return err
}

func saveAthlete(ctx context.Context, c config, token stravaToken, scopes string) error {
	row := map[string]any{
		"id": token.Athlete.ID, "first_name": token.Athlete.FirstName,
		"last_name": token.Athlete.LastName, "access_token": token.AccessToken,
		"refresh_token": token.RefreshToken, "expires_at": token.ExpiresAt,
		"granted_scopes": scopes,
	}
	// Omit the subscription flag so reconnecting does not turn a rule off.
	_, err := dbRequest(ctx, c, http.MethodPost, "athletes?on_conflict=id", []any{row}, map[string]string{"Prefer": "resolution=merge-duplicates,return=minimal"}, nil)
	return err
}

func updateTokens(ctx context.Context, c config, id int64, token stravaToken) error {
	path := "athletes?id=eq." + strconv.FormatInt(id, 10)
	_, err := dbRequest(ctx, c, http.MethodPatch, path, map[string]any{
		"access_token": token.AccessToken, "refresh_token": token.RefreshToken, "expires_at": token.ExpiresAt,
	}, nil, nil)
	return err
}

func deleteAthlete(ctx context.Context, c config, id int64) error {
	path := "athletes?id=eq." + strconv.FormatInt(id, 10)
	_, err := dbRequest(ctx, c, http.MethodDelete, path, nil, nil, nil)
	return err
}

func enqueueEvent(ctx context.Context, c config, ownerID, activityID, subscriptionID, eventTime int64) error {
	row := map[string]any{"p_owner_id": ownerID, "p_activity_id": activityID, "p_subscription_id": subscriptionID, "p_event_time": eventTime}
	_, err := dbRequest(ctx, c, http.MethodPost, "rpc/enqueue_activity_event", row, nil, nil)
	return err
}

func claimEvents(ctx context.Context, c config) ([]queuedEvent, error) {
	var events []queuedEvent
	_, err := dbRequest(ctx, c, http.MethodPost, "rpc/claim_activity_events", map[string]any{"batch_size": 3}, nil, &events)
	return events, err
}

func finishEvent(ctx context.Context, c config, event queuedEvent, processErr error) error {
	status := "done"
	nextAttempt := time.Now().UTC()
	if processErr != nil {
		status = "pending"
		if event.Attempts >= 5 {
			status = "failed"
		}
		// Each claim increments attempts. The delay bounds retries during an outage.
		nextAttempt = nextAttempt.Add(time.Duration(1<<min(event.Attempts, 5)) * time.Minute)
	}
	path := "activity_events?id=eq." + strconv.FormatInt(event.ID, 10)
	_, err := dbRequest(ctx, c, http.MethodPatch, path, map[string]any{
		"status": status, "next_attempt_at": nextAttempt.Format(time.RFC3339),
	}, nil, nil)
	return err
}

func revokeToken(ctx context.Context, c config, refreshToken string) error {
	form := url.Values{"token": {refreshToken}, "token_type_hint": {"refresh_token"}}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, "https://www.strava.com/oauth/revoke", bytes.NewBufferString(form.Encode()))
	if err != nil {
		return err
	}
	req.SetBasicAuth(c.clientID, c.clientSecret)
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	resp, err := httpClient.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("Strava revoke returned %d", resp.StatusCode)
	}
	return nil
}

type seriesRow struct {
	BucketStart    string `json:"bucket_start"`
	SubscriptionID int64  `json:"subscription_id"`
	UpdatedCount   int64  `json:"updated_count"`
}

func automationUpdatesSeries(ctx context.Context, c config, ownerID int64, from, to time.Time, bucket, tz string) ([]seriesRow, error) {
	var rows []seriesRow
	_, err := dbRequest(ctx, c, http.MethodPost, "rpc/automation_updates_series", map[string]any{
		"p_owner_id": ownerID, "p_from": from.UTC().Format(time.RFC3339),
		"p_to": to.UTC().Format(time.RFC3339), "p_bucket": bucket, "p_tz": tz,
	}, nil, &rows)
	return rows, err
}
