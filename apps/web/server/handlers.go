package strauto

import (
	"context"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"io"
	"log"
	"net/http"
	"net/url"
	"sort"
	"strings"
	"time"
)

func AuthStart(w http.ResponseWriter, r *http.Request) {
	if !requireMethod(w, r, http.MethodGet) {
		return
	}
	c, ok := configured(w)
	if !ok {
		return
	}
	state, err := randomToken()
	if err != nil {
		safeError(w, err)
		return
	}
	scope := "activity:read,activity:write"
	// Gear access is asked for only when someone wants a gear rule. The state
	// remembers the request so the callback can say whether it was granted.
	if r.URL.Query().Get("access") == "gear" {
		scope += "," + gearScope
		state = gearStatePrefix + state
	}
	setCookie(w, c, stateCookie, state, "/api/oauth_callback", 600)
	params := url.Values{
		"client_id": {c.clientID}, "redirect_uri": {c.appURL + "/api/oauth_callback"},
		"response_type": {"code"}, "approval_prompt": {"auto"},
		"scope": {scope}, "state": {state},
	}
	http.Redirect(w, r, "https://www.strava.com/oauth/authorize?"+params.Encode(), http.StatusFound)
}

func OauthCallback(w http.ResponseWriter, r *http.Request) {
	if !requireMethod(w, r, http.MethodGet) {
		return
	}
	c, ok := configured(w)
	if !ok {
		return
	}
	state, cookieErr := r.Cookie(stateCookie)
	setCookie(w, c, stateCookie, "", "/api/oauth_callback", -1)
	gotState := r.URL.Query().Get("state")
	if cookieErr != nil || gotState == "" || subtle.ConstantTimeCompare([]byte(state.Value), []byte(gotState)) != 1 {
		http.Error(w, "invalid OAuth state", http.StatusBadRequest)
		return
	}
	if r.URL.Query().Get("error") != "" {
		http.Redirect(w, r, c.appURL+"/?error=access_denied", http.StatusFound)
		return
	}
	code := r.URL.Query().Get("code")
	if code == "" {
		http.Error(w, "missing authorization code", http.StatusBadRequest)
		return
	}
	token, err := tokenRequest(r.Context(), c, url.Values{"grant_type": {"authorization_code"}, "code": {code}})
	if err != nil {
		safeError(w, err)
		return
	}
	scopes := r.URL.Query().Get("scope")
	if token.Scope != "" {
		scopes = token.Scope
	}
	if token.Athlete.ID <= 0 || !hasScopes(scopes, "activity:read", "activity:write") {
		_ = revokeToken(r.Context(), c, token.RefreshToken)
		http.Redirect(w, r, c.appURL+"/?error=missing_scopes", http.StatusFound)
		return
	}
	if err := saveAthlete(r.Context(), c, token, scopes); err != nil {
		_ = revokeToken(r.Context(), c, token.RefreshToken)
		safeError(w, err)
		return
	}
	setCookie(w, c, sessionCookie, newSession(c, token.Athlete.ID), "/", 30*24*3600)
	if strings.HasPrefix(gotState, gearStatePrefix) {
		result := "declined"
		if hasScopes(scopes, gearScope) {
			result = "connected"
		}
		http.Redirect(w, r, c.appURL+"/?gear="+result, http.StatusFound)
		return
	}
	http.Redirect(w, r, c.appURL+"/", http.StatusFound)
}

func hasScopes(granted string, required ...string) bool {
	set := make(map[string]bool)
	for _, scope := range strings.FieldsFunc(granted, func(r rune) bool { return r == ' ' || r == ',' }) {
		set[scope] = true
	}
	for _, scope := range required {
		if !set[scope] {
			return false
		}
	}
	return true
}

func authenticatedAthlete(w http.ResponseWriter, r *http.Request, c config) (athlete, bool) {
	id, ok := sessionID(r, c)
	if !ok {
		http.Error(w, "not connected", http.StatusUnauthorized)
		return athlete{}, false
	}
	a, err := getAthlete(r.Context(), c, id)
	if err != nil {
		if errors.Is(err, errAthleteNotFound) {
			http.Error(w, "not connected", http.StatusUnauthorized)
		} else {
			safeError(w, err)
		}
		return athlete{}, false
	}
	return a, true
}

func Me(w http.ResponseWriter, r *http.Request) {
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
	writeJSON(w, http.StatusOK, map[string]any{
		"first_name": a.FirstName, "last_name": a.LastName,
		"mute_weight_training": a.MuteWeightTraining,
	})
}

func Automation(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet && r.Method != http.MethodPost && r.Method != http.MethodPatch && r.Method != http.MethodDelete {
		w.Header().Set("Allow", "GET, POST, PATCH, DELETE")
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	c, ok := configured(w)
	if !ok {
		return
	}
	if r.Method != http.MethodGet && !sameOrigin(r, c) {
		http.Error(w, "invalid origin", http.StatusForbidden)
		return
	}
	a, ok := authenticatedAthlete(w, r, c)
	if !ok {
		return
	}
	if r.Method == http.MethodGet {
		summaries, err := automationDashboard(r.Context(), c, a.ID)
		if err != nil {
			safeError(w, err)
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{
			"automations": summaries.Automations, "recent_runs": summaries.RecentRuns,
			"automation_configured": c.automationConfigured(), "max_automations": 10,
		})
		return
	}
	var body struct {
		ID          int64  `json:"id"`
		Name        string `json:"name"`
		RuleType    string `json:"rule_type"`
		SportType   string `json:"sport_type"`
		ActionValue string `json:"action_value"`
		// Sent back by the dashboard; ignored, because the server sets it.
		ActionLabel string          `json:"action_label"`
		Conditions  []ruleCondition `json:"conditions"`
		Enabled     *bool           `json:"enabled"`
	}
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&body); err != nil {
		http.Error(w, "invalid automation; refresh the page and try again", http.StatusBadRequest)
		return
	}
	if decoder.Decode(&struct{}{}) != io.EOF {
		http.Error(w, "invalid automation", http.StatusBadRequest)
		return
	}
	if r.Method == http.MethodDelete {
		if body.ID <= 0 {
			http.Error(w, "invalid automation ID", http.StatusBadRequest)
			return
		}
		deleted, err := deleteAutomation(r.Context(), c, a.ID, body.ID)
		if err != nil {
			safeError(w, err)
		} else if !deleted {
			http.Error(w, "automation not found", http.StatusNotFound)
		} else {
			w.WriteHeader(http.StatusNoContent)
		}
		return
	}
	rule := automationSubscription{ID: body.ID, Name: strings.TrimSpace(body.Name), RuleType: body.RuleType,
		SportType: body.SportType, ActionValue: strings.TrimSpace(body.ActionValue), Conditions: body.Conditions}
	// A page from before conditions existed leaves them out; saving its edit
	// would erase the rule's conditions, so it is asked to refresh instead.
	missingConditions := r.Method == http.MethodPatch && body.Conditions == nil
	if body.Enabled == nil || missingConditions || !rule.valid() || (r.Method == http.MethodPost && body.ID != 0) || (r.Method == http.MethodPatch && body.ID <= 0) {
		http.Error(w, "invalid automation", http.StatusBadRequest)
		return
	}
	rule.Enabled = *body.Enabled
	if rule.Enabled && !c.automationConfigured() {
		http.Error(w, "automation is not configured", http.StatusServiceUnavailable)
		return
	}
	if rule.RuleType == "set_gear" {
		label, status, err := gearLabel(r.Context(), c, &a, rule)
		if err != nil {
			if status == 0 {
				safeError(w, err)
			} else {
				http.Error(w, err.Error(), status)
			}
			return
		}
		rule.ActionLabel = label
	}
	saved, status, err := saveAutomation(r.Context(), c, a.ID, rule)
	if err != nil {
		switch status {
		case http.StatusBadRequest, http.StatusNotFound, http.StatusConflict, http.StatusUnprocessableEntity:
			http.Error(w, "automation could not be saved", status)
		default:
			safeError(w, err)
		}
		return
	}
	status = http.StatusOK
	if r.Method == http.MethodPost {
		status = http.StatusCreated
	}
	writeJSON(w, status, saved)
}

func Disconnect(w http.ResponseWriter, r *http.Request) {
	if !requireMethod(w, r, http.MethodPost) {
		return
	}
	c, ok := configured(w)
	if !ok {
		return
	}
	if !sameOrigin(r, c) {
		http.Error(w, "invalid origin", http.StatusForbidden)
		return
	}
	a, ok := authenticatedAthlete(w, r, c)
	if !ok {
		return
	}
	if err := revokeToken(r.Context(), c, a.RefreshToken); err != nil {
		safeError(w, err)
		return
	}
	if err := deleteAthlete(r.Context(), c, a.ID); err != nil {
		safeError(w, err)
		return
	}
	setCookie(w, c, sessionCookie, "", "/", -1)
	w.WriteHeader(http.StatusNoContent)
}

type webhookEvent struct {
	ObjectType     string            `json:"object_type"`
	AspectType     string            `json:"aspect_type"`
	ObjectID       int64             `json:"object_id"`
	OwnerID        int64             `json:"owner_id"`
	SubscriptionID int64             `json:"subscription_id"`
	EventTime      int64             `json:"event_time"`
	Updates        map[string]string `json:"updates"`
}

func Webhook(w http.ResponseWriter, r *http.Request) {
	c, ok := configured(w)
	if !ok {
		return
	}
	if c.webhookSecret == "" || c.webhookToken == "" {
		http.Error(w, "webhook is not configured", http.StatusServiceUnavailable)
		return
	}
	if r.Method == http.MethodGet {
		// Strava supplies its own query parameters during subscription validation.
		// Authenticate that handshake with its verification token; the callback
		// key below authenticates event deliveries.
		q := r.URL.Query()
		modeOK := q.Get("hub.mode") == "subscribe"
		tokenOK := subtle.ConstantTimeCompare([]byte(q.Get("hub.verify_token")), []byte(c.webhookToken)) == 1
		challengePresent := q.Get("hub.challenge") != ""
		if !modeOK || !tokenOK || !challengePresent {
			log.Printf("Strava webhook verification rejected: mode_ok=%t token_ok=%t challenge_present=%t", modeOK, tokenOK, challengePresent)
			http.Error(w, "invalid verification", http.StatusForbidden)
			return
		}
		writeJSON(w, http.StatusOK, map[string]string{"hub.challenge": q.Get("hub.challenge")})
		return
	}
	if !requireMethod(w, r, http.MethodPost) {
		return
	}
	if subtle.ConstantTimeCompare([]byte(r.URL.Query().Get("key")), []byte(c.webhookSecret)) != 1 {
		http.Error(w, "invalid webhook key", http.StatusForbidden)
		return
	}
	var event webhookEvent
	if err := json.NewDecoder(io.LimitReader(r.Body, 16<<10)).Decode(&event); err != nil || event.OwnerID <= 0 || event.SubscriptionID <= 0 {
		http.Error(w, "invalid event", http.StatusBadRequest)
		return
	}
	if c.subscriptionID == 0 || event.SubscriptionID != c.subscriptionID {
		http.Error(w, "unknown subscription", http.StatusForbidden)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 1500*time.Millisecond)
	defer cancel()
	// Strava documents only that deauthorization events carry
	// "authorized": "false", so the aspect type is not relied on. Strava
	// retries a delivery that does not get a 200, so a failed delete is retried.
	if event.ObjectType == "athlete" && event.Updates["authorized"] == "false" {
		if err := deleteAthlete(ctx, c, event.OwnerID); err != nil {
			safeError(w, err)
			return
		}
	} else if event.ObjectType == "activity" && event.AspectType == "create" && event.ObjectID > 0 {
		if err := enqueueEvent(ctx, c, event.OwnerID, event.ObjectID, event.SubscriptionID, event.EventTime); err != nil {
			safeError(w, err)
			return
		}
	} else if event.ObjectType == "activity" && event.AspectType == "update" && event.ObjectID > 0 && (event.Updates["title"] != "" || event.Updates["type"] != "") {
		// Keep recent runs recognizable after an edit in Strava. Rules are not re-run.
		if err := updateRunActivity(ctx, c, event.OwnerID, event.ObjectID, event.Updates["title"], event.Updates["type"]); err != nil {
			safeError(w, err)
			return
		}
	}
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func ProcessEvents(w http.ResponseWriter, r *http.Request) {
	if !requireMethod(w, r, http.MethodPost) {
		return
	}
	c, ok := configured(w)
	if !ok {
		return
	}
	if c.workerSecret == "" || subtle.ConstantTimeCompare([]byte(r.Header.Get("Authorization")), []byte("Bearer "+c.workerSecret)) != 1 {
		http.Error(w, "unauthorized", http.StatusUnauthorized)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 50*time.Second)
	defer cancel()
	r = r.WithContext(ctx)
	events, err := claimEvents(r.Context(), c)
	if err != nil {
		safeError(w, err)
		return
	}
	processed, retrying, failed := 0, 0, 0
	for _, event := range events {
		err := processEvent(r, c, event)
		if saveErr := finishEvent(r.Context(), c, event, err); saveErr != nil {
			safeError(w, saveErr)
			return
		}
		switch {
		case err == nil:
			processed++
		case event.Attempts >= 5:
			failed++
		default:
			retrying++
		}
	}
	if len(events) > 0 {
		log.Printf("Activity worker completed: processed=%d retrying=%d failed=%d", processed, retrying, failed)
	}
	writeJSON(w, http.StatusOK, map[string]int{"processed": processed, "retrying": retrying, "failed": failed})
}

// freshAccessToken refreshes the athlete's Strava token when it is about to expire.
func freshAccessToken(ctx context.Context, c config, a *athlete) error {
	if a.ExpiresAt > time.Now().Add(5*time.Minute).Unix() {
		return nil
	}
	token, err := tokenRequest(ctx, c, url.Values{"grant_type": {"refresh_token"}, "refresh_token": {a.RefreshToken}})
	if err != nil {
		return err
	}
	if err := updateTokens(ctx, c, a.ID, token); err != nil {
		return err
	}
	a.AccessToken, a.RefreshToken, a.ExpiresAt = token.AccessToken, token.RefreshToken, token.ExpiresAt
	return nil
}

func processEvent(r *http.Request, c config, event queuedEvent) (processErr error) {
	a, err := getAthlete(r.Context(), c, event.OwnerID)
	if err != nil {
		if errors.Is(err, errAthleteNotFound) {
			return nil
		}
		return err
	}
	rules := []automationSubscription{}
	for _, rule := range a.Subscriptions {
		if rule.Enabled {
			rules = append(rules, rule.normalized())
		}
	}
	if len(rules) == 0 {
		return nil
	}
	// The athlete's order decides which rule wins when two set the same field.
	sort.SliceStable(rules, func(i, j int) bool {
		if rules[i].Position != rules[j].Position {
			return rules[i].Position < rules[j].Position
		}
		return rules[i].ID < rules[j].ID
	})
	runs := make([]automationRun, len(rules))
	for i, rule := range rules {
		runs[i] = automationRun{SubscriptionID: rule.ID, Outcome: "failed"}
	}
	var details runActivity
	defer func() {
		// Do not acknowledge the queue row until its dashboard history is saved.
		if err := recordAutomationRuns(r.Context(), c, a.ID, event.ActivityID, details, runs); err != nil {
			processErr = errors.Join(processErr, err)
		}
	}()
	if err := freshAccessToken(r.Context(), c, &a); err != nil {
		return err
	}
	activity, err := stravaActivity(r.Context(), a.AccessToken, event.ActivityID)
	if err != nil {
		return err
	}
	if activity.ID != event.ActivityID || activity.Athlete.ID != event.OwnerID {
		return errors.New("activity ownership mismatch")
	}
	details = runActivity{Name: activity.Name, SportType: activity.SportType}
	for i := range runs {
		runs[i].Checked = true
	}
	return applyAutomations(r.Context(), a.AccessToken, activity, rules, runs, &details)
}

// AutomationOrder saves the order of the signed-in athlete's rules. The body
// lists every rule ID once, first rule first. 409 means the list is stale.
func AutomationOrder(w http.ResponseWriter, r *http.Request) {
	if !requireMethod(w, r, http.MethodPut) {
		return
	}
	c, ok := configured(w)
	if !ok {
		return
	}
	if !sameOrigin(r, c) {
		http.Error(w, "invalid origin", http.StatusForbidden)
		return
	}
	a, ok := authenticatedAthlete(w, r, c)
	if !ok {
		return
	}
	var body struct {
		IDs []int64 `json:"ids"`
	}
	decoder := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1024))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(&body); err != nil || decoder.Decode(&struct{}{}) != io.EOF || len(body.IDs) == 0 || len(body.IDs) > 10 {
		http.Error(w, "invalid order", http.StatusBadRequest)
		return
	}
	status, err := reorderAutomations(r.Context(), c, a.ID, body.IDs)
	if err != nil {
		if status == http.StatusConflict {
			http.Error(w, "automation list changed", http.StatusConflict)
		} else {
			safeError(w, err)
		}
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
