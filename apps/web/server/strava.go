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
	"sort"
	"strconv"
	"strings"
	"time"
)

var httpClient = &http.Client{Timeout: 8 * time.Second}

type stravaToken struct {
	AccessToken  string `json:"access_token"`
	RefreshToken string `json:"refresh_token"`
	ExpiresAt    int64  `json:"expires_at"`
	Scope        string `json:"scope"`
	Athlete      struct {
		ID        int64  `json:"id"`
		FirstName string `json:"firstname"`
		LastName  string `json:"lastname"`
	} `json:"athlete"`
}

func tokenRequest(ctx context.Context, c config, fields url.Values) (stravaToken, error) {
	fields.Set("client_id", c.clientID)
	fields.Set("client_secret", c.clientSecret)
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, "https://www.strava.com/oauth/token", strings.NewReader(fields.Encode()))
	if err != nil {
		return stravaToken{}, err
	}
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	resp, err := httpClient.Do(req)
	if err != nil {
		return stravaToken{}, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return stravaToken{}, fmt.Errorf("Strava token request returned %d", resp.StatusCode)
	}
	var token stravaToken
	if err := json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(&token); err != nil {
		return stravaToken{}, err
	}
	if token.AccessToken == "" || token.RefreshToken == "" || token.ExpiresAt == 0 {
		return stravaToken{}, fmt.Errorf("incomplete Strava token response")
	}
	return token, nil
}

func stravaActivity(ctx context.Context, accessToken string, id int64) (activity, error) {
	var a activity
	if err := stravaAPI(ctx, http.MethodGet, accessToken, id, nil, &a); err != nil {
		return a, err
	}
	return a, nil
}

func stravaAPI(ctx context.Context, method, accessToken string, id int64, body []byte, result any) error {
	_, err := stravaRequest(ctx, method, accessToken, "activities/"+strconv.FormatInt(id, 10), body, result)
	return err
}

// stravaRequest returns the HTTP status with any error, so callers can tell a
// revoked permission (401/403) from an outage.
func stravaRequest(ctx context.Context, method, accessToken, path string, body []byte, result any) (int, error) {
	req, err := http.NewRequestWithContext(ctx, method, "https://www.strava.com/api/v3/"+path, bytes.NewReader(body))
	if err != nil {
		return 0, err
	}
	req.Header.Set("Authorization", "Bearer "+accessToken)
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	resp, err := httpClient.Do(req)
	if err != nil {
		return 0, err
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return resp.StatusCode, fmt.Errorf("Strava request returned %d", resp.StatusCode)
	}
	if result != nil {
		return resp.StatusCode, json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(result)
	}
	return resp.StatusCode, nil
}

type gearItem struct {
	ID      string `json:"id"`
	Name    string `json:"name"`
	Kind    string `json:"kind"` // bike or shoe
	Primary bool   `json:"primary"`
	Retired bool   `json:"retired"`
}

// errGearAccess means the athlete has not granted profile:read_all, which
// Strava requires before it lists their bikes and shoes.
var errGearAccess = errors.New("gear access not granted")

func stravaGear(ctx context.Context, accessToken string) ([]gearItem, error) {
	var profile struct {
		Bikes []gearItem `json:"bikes"`
		Shoes []gearItem `json:"shoes"`
	}
	status, err := stravaRequest(ctx, http.MethodGet, accessToken, "athlete", nil, &profile)
	if status == http.StatusUnauthorized || status == http.StatusForbidden {
		return nil, errGearAccess
	}
	if err != nil {
		return nil, err
	}
	gear := []gearItem{}
	for kind, items := range map[string][]gearItem{"bike": profile.Bikes, "shoe": profile.Shoes} {
		for _, item := range items {
			item.Kind, item.Name = kind, strings.TrimSpace(item.Name)
			if item.ID != "" && gearIDPattern.MatchString(item.ID) {
				if item.Name == "" {
					item.Name = "Unnamed " + kind
				}
				gear = append(gear, item)
			}
		}
	}
	// Bikes first, then shoes; active and primary gear before retired gear.
	sort.SliceStable(gear, func(i, j int) bool {
		a, b := gear[i], gear[j]
		if a.Kind != b.Kind {
			return a.Kind == "bike"
		}
		if a.Retired != b.Retired {
			return !a.Retired
		}
		if a.Primary != b.Primary {
			return a.Primary
		}
		return strings.ToLower(a.Name) < strings.ToLower(b.Name)
	})
	return gear, nil
}

type activity struct {
	ID           int64  `json:"id"`
	Name         string `json:"name"`
	SportType    string `json:"sport_type"`
	HideFromHome bool   `json:"hide_from_home"`
	Commute      bool   `json:"commute"`
	Trainer      bool   `json:"trainer"`
	GearID       string `json:"gear_id"`
	// Read by rule conditions.
	Distance       float64 `json:"distance"`
	MovingTime     int64   `json:"moving_time"`
	StartDateLocal string  `json:"start_date_local"`
	Manual         bool    `json:"manual"`
	DeviceName     string  `json:"device_name"`
	Athlete        struct {
		ID int64 `json:"id"`
	} `json:"athlete"`
}
