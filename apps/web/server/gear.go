package strauto

import (
	"context"
	"errors"
	"net/http"
	"strings"
	"unicode/utf8"
)

const gearScope = "profile:read_all"
const gearStatePrefix = "gear."

// athleteGear lists the athlete's bikes and shoes. It returns errGearAccess,
// without calling Strava, when the athlete never granted profile:read_all.
func athleteGear(ctx context.Context, c config, a *athlete) ([]gearItem, error) {
	if !hasScopes(a.GrantedScopes, gearScope) {
		return nil, errGearAccess
	}
	if err := freshAccessToken(ctx, c, a); err != nil {
		return nil, err
	}
	return stravaGear(ctx, a.AccessToken)
}

// gearLabel checks that a set_gear rule names the athlete's own gear and
// returns the gear's name to show on the rule. Saving a rule whose gear is
// unchanged needs no Strava call, so pausing still works if access was removed.
// A non-zero status is a client error whose message is safe to return.
func gearLabel(ctx context.Context, c config, a *athlete, rule automationSubscription) (string, int, error) {
	for _, existing := range a.Subscriptions {
		if rule.ID > 0 && existing.ID == rule.ID && existing.RuleType == "set_gear" &&
			existing.ActionValue == rule.ActionValue && existing.ActionLabel != "" {
			return existing.ActionLabel, 0, nil
		}
	}
	gear, err := athleteGear(ctx, c, a)
	if errors.Is(err, errGearAccess) {
		return "", http.StatusForbidden, errors.New("gear access required")
	}
	if err != nil {
		return "", 0, err
	}
	for _, item := range gear {
		if item.ID == rule.ActionValue {
			return truncateRunes(item.Name, 100), 0, nil
		}
	}
	return "", http.StatusBadRequest, errors.New("gear not found")
}

func truncateRunes(s string, n int) string {
	s = strings.TrimSpace(s)
	if utf8.RuneCountInString(s) <= n {
		return s
	}
	return strings.TrimSpace(string([]rune(s)[:n]))
}

// Gear lists the signed-in athlete's bikes and shoes for the rule editor.
// "access" is false until the athlete grants gear access through
// /api/auth_start?access=gear.
func Gear(w http.ResponseWriter, r *http.Request) {
	if !requireMethod(w, r, http.MethodGet) {
		return
	}
	c, ok := configured(w)
	if !ok {
		return
	}
	a, ok := authenticatedAthlete(w, r, c)
	if !ok {
		return
	}
	gear, err := athleteGear(r.Context(), c, &a)
	if errors.Is(err, errGearAccess) {
		writeJSON(w, http.StatusOK, map[string]any{"access": false, "gear": []gearItem{}})
		return
	}
	if err != nil {
		safeError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"access": true, "gear": gear})
}
