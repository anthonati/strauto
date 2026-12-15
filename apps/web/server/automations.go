package strauto

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"regexp"
	"slices"
	"strings"
	"unicode/utf8"
)

// gearIDPattern matches Strava gear IDs such as b1234567 (bike) or g1234567 (shoes).
var gearIDPattern = regexp.MustCompile(`^[A-Za-z0-9]{1,40}$`)

var sportTypes = []string{"*", "Run", "TrailRun", "VirtualRun", "Walk", "Hike", "Ride",
	"MountainBikeRide", "GravelRide", "EBikeRide", "VirtualRide", "Swim", "WeightTraining",
	"Workout", "Yoga", "Pilates", "Rowing", "Elliptical", "StairStepper", "Crossfit",
	"RockClimbing", "AlpineSki", "NordicSki", "Snowboard"}

func (s automationSubscription) normalized() automationSubscription {
	if s.RuleType == "mute_weight_training" {
		s.RuleType = "mute_activity"
		s.SportType = "WeightTraining"
		if s.Name == "" {
			s.Name = "Mute weight training"
		}
	}
	return s
}

func (s automationSubscription) valid() bool {
	if s.ID < 0 || utf8.RuneCountInString(s.Name) < 1 || utf8.RuneCountInString(s.Name) > 80 || !slices.Contains(sportTypes, s.SportType) {
		return false
	}
	if s.RuleType != "set_gear" && s.ActionLabel != "" || utf8.RuneCountInString(s.ActionLabel) > 100 {
		return false
	}
	switch s.RuleType {
	case "mute_activity", "mark_commute", "mark_trainer":
		return s.ActionValue == ""
	case "rename_activity":
		return utf8.RuneCountInString(s.ActionValue) >= 1 && utf8.RuneCountInString(s.ActionValue) <= 100 && !strings.ContainsAny(s.ActionValue, "\r\n\x00")
	case "set_sport_type":
		return s.ActionValue != "*" && s.ActionValue != s.SportType && slices.Contains(sportTypes, s.ActionValue)
	case "set_gear":
		return gearIDPattern.MatchString(s.ActionValue)
	}
	return false
}

type automationRun struct {
	SubscriptionID int64  `json:"subscription_id"`
	Checked        bool   `json:"checked"`
	Outcome        string `json:"outcome"`
	// Reason says why a skipped run made no change: sport_mismatch or already_set.
	Reason string `json:"reason,omitempty"`
}

// runActivity is what the dashboard shows to identify an activity. It is
// empty when the activity could not be fetched.
type runActivity struct {
	Name      string
	SportType string
}

func recordAutomationRuns(ctx context.Context, c config, ownerID, activityID int64, details runActivity, runs []automationRun) error {
	_, err := dbRequest(ctx, c, http.MethodPost, "rpc/record_automation_runs_v2", map[string]any{
		"p_owner_id": ownerID, "p_activity_id": activityID, "p_activity_name": details.Name,
		"p_activity_sport_type": details.SportType, "p_runs": runs,
	}, nil, nil)
	return err
}

func skipReason(rule automationSubscription, a activity) string {
	if rule = rule.normalized(); rule.SportType != "*" && rule.SportType != a.SportType {
		return "sport_mismatch"
	}
	return "already_set"
}

// All conditions use the original activity. Each supported action owns one
// field, so compatible actions can share a single update and retry safely.
func desiredChange(rule automationSubscription, a activity) (string, any, bool, error) {
	rule = rule.normalized()
	if !rule.valid() {
		return "", nil, false, errors.New("unsupported automation definition")
	}
	if rule.SportType != "*" && rule.SportType != a.SportType {
		return "", nil, false, nil
	}
	switch rule.RuleType {
	case "mute_activity":
		return "hide_from_home", true, !a.HideFromHome, nil
	case "mark_commute":
		return "commute", true, !a.Commute, nil
	case "rename_activity":
		return "name", rule.ActionValue, a.Name != rule.ActionValue, nil
	case "set_sport_type":
		return "sport_type", rule.ActionValue, a.SportType != rule.ActionValue, nil
	case "mark_trainer":
		return "trainer", true, !a.Trainer, nil
	case "set_gear":
		return "gear_id", rule.ActionValue, a.GearID != rule.ActionValue, nil
	}
	return "", nil, false, errors.New("unsupported automation action")
}

func confirmsChange(a activity, field string, value any) bool {
	switch field {
	case "hide_from_home":
		return a.HideFromHome == value
	case "commute":
		return a.Commute == value
	case "name":
		return a.Name == value
	case "sport_type":
		return a.SportType == value
	case "trainer":
		return a.Trainer == value
	case "gear_id":
		return a.GearID == value
	}
	return false
}

// applyAutomations updates details when Strava confirms a new title or sport type.
func applyAutomations(ctx context.Context, token string, a activity, rules []automationSubscription, runs []automationRun, details *runActivity) error {
	changes := map[string]any{}
	fields := make([]string, len(rules))
	for i, rule := range rules {
		field, value, needed, err := desiredChange(rule, a)
		if err != nil {
			return err
		}
		if !needed {
			runs[i].Outcome, runs[i].Reason = "skipped", skipReason(rule, a)
			continue
		}
		if previous, exists := changes[field]; exists && previous != value {
			return errors.New("conflicting automation actions")
		}
		changes[field], fields[i] = value, field
	}
	if len(changes) == 0 {
		return nil
	}
	body, err := json.Marshal(changes)
	if err != nil {
		return err
	}
	var updated activity
	if err := stravaAPI(ctx, http.MethodPut, token, a.ID, body, &updated); err != nil {
		return err
	}
	if updated.ID != a.ID || updated.Athlete.ID != a.Athlete.ID {
		return errors.New("activity update ownership mismatch")
	}
	if updated.Name != "" {
		details.Name = updated.Name
	}
	if updated.SportType != "" {
		details.SportType = updated.SportType
	}
	var confirmationErr error
	for i, field := range fields {
		if field == "" {
			continue
		}
		if confirmsChange(updated, field, changes[field]) {
			runs[i].Outcome = "applied"
		} else {
			confirmationErr = fmt.Errorf("Strava did not confirm all automation changes")
		}
	}
	return confirmationErr
}
