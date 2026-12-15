package strauto

import (
	"encoding/json"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

// ruleCondition is one extra test a rule applies after its activity type.
// Every condition must match. The rules mirror automation_conditions_valid
// in 009_rule_conditions.sql: distances are miles (up to two decimals),
// moving times whole minutes, weekdays ISO numbers (Monday is 1), and start
// times "HH:MM" in the activity's local time, as a [from, to) window that may
// cross midnight.
type ruleCondition struct {
	Field string          `json:"field"`
	Op    string          `json:"op"`
	Value json.RawMessage `json:"value"`
}

const metersPerMile = 1609.344
const maxConditions = 10

var (
	milesPattern   = regexp.MustCompile(`^[0-9]+(\.[0-9]{1,2})?$`)
	minutesPattern = regexp.MustCompile(`^[0-9]+$`)
	clockPattern   = regexp.MustCompile(`^([01][0-9]|2[0-3]):[0-5][0-9]$`)
	dayPattern     = regexp.MustCompile(`^[1-7]$`)
)

func (c ruleCondition) number() (float64, bool) {
	raw := strings.TrimSpace(string(c.Value))
	pattern := milesPattern
	if c.Field == "moving_time" {
		pattern = minutesPattern
	}
	if !pattern.MatchString(raw) {
		return 0, false
	}
	n, err := strconv.ParseFloat(raw, 64)
	if err != nil {
		return 0, false
	}
	if c.Field == "distance" {
		return n, n > 0 && n <= 1000
	}
	return n, n >= 1 && n <= 2880
}

func (c ruleCondition) weekdays() ([]int, bool) {
	var days []int
	if json.Unmarshal(c.Value, &days) != nil || len(days) < 1 || len(days) > 7 {
		return nil, false
	}
	seen := map[int]bool{}
	for _, d := range days {
		if d < 1 || d > 7 || seen[d] {
			return nil, false
		}
		seen[d] = true
	}
	// Reject 1.0 or "1": only plain integers, as the database checks.
	for _, part := range strings.Split(strings.Trim(strings.TrimSpace(string(c.Value)), "[]"), ",") {
		if !dayPattern.MatchString(strings.TrimSpace(part)) {
			return nil, false
		}
	}
	return days, true
}

func (c ruleCondition) window() (int, int, bool) {
	var times []string
	if json.Unmarshal(c.Value, &times) != nil || len(times) != 2 || times[0] == times[1] ||
		!clockPattern.MatchString(times[0]) || !clockPattern.MatchString(times[1]) {
		return 0, 0, false
	}
	return clockMinutes(times[0]), clockMinutes(times[1]), true
}

func clockMinutes(s string) int {
	h, _ := strconv.Atoi(s[:2])
	m, _ := strconv.Atoi(s[3:])
	return h*60 + m
}

func (c ruleCondition) flag() (bool, bool) {
	var b bool
	raw := strings.TrimSpace(string(c.Value))
	return b, (raw == "true" || raw == "false") && json.Unmarshal(c.Value, &b) == nil
}

func (c ruleCondition) text() (string, bool) {
	var s string
	if json.Unmarshal(c.Value, &s) != nil || s != strings.TrimSpace(s) {
		return "", false
	}
	n := utf8.RuneCountInString(s)
	return s, n >= 1 && n <= 60
}

func (c ruleCondition) valid() bool {
	switch c.Field + ":" + c.Op {
	case "distance:gte", "distance:lte", "moving_time:gte", "moving_time:lte":
		_, ok := c.number()
		return ok
	case "weekday:in":
		_, ok := c.weekdays()
		return ok
	case "start_time:between":
		_, _, ok := c.window()
		return ok
	case "trainer:is", "commute:is", "manual:is":
		_, ok := c.flag()
		return ok
	case "device_name:contains":
		_, ok := c.text()
		return ok
	}
	return false
}

func validConditions(conditions []ruleCondition) bool {
	if len(conditions) > maxConditions {
		return false
	}
	seen := map[string]bool{}
	bounds := map[string]float64{}
	for _, c := range conditions {
		key := c.Field + ":" + c.Op
		if seen[key] || !c.valid() {
			return false
		}
		seen[key] = true
		if n, ok := c.number(); ok && (c.Field == "distance" || c.Field == "moving_time") {
			bounds[key] = n
		}
	}
	for _, field := range []string{"distance", "moving_time"} {
		low, hasLow := bounds[field+":gte"]
		high, hasHigh := bounds[field+":lte"]
		if hasLow && hasHigh && low > high {
			return false
		}
	}
	return true
}

// localStart reads Strava's start_date_local. Strava writes the athlete's
// local wall-clock time with a "Z" suffix, so it is read as-is, not converted.
func localStart(a activity) (time.Time, bool) {
	t, err := time.Parse(time.RFC3339, a.StartDateLocal)
	return t, err == nil
}

func (c ruleCondition) matches(a activity) bool {
	switch c.Field + ":" + c.Op {
	case "distance:gte":
		n, _ := c.number()
		return a.Distance >= n*metersPerMile
	case "distance:lte":
		n, _ := c.number()
		return a.Distance <= n*metersPerMile
	case "moving_time:gte":
		n, _ := c.number()
		return float64(a.MovingTime) >= n*60
	case "moving_time:lte":
		n, _ := c.number()
		return float64(a.MovingTime) <= n*60
	case "weekday:in":
		start, ok := localStart(a)
		days, _ := c.weekdays()
		if !ok {
			return false
		}
		day := int(start.Weekday())
		if day == 0 {
			day = 7
		}
		for _, d := range days {
			if d == day {
				return true
			}
		}
		return false
	case "start_time:between":
		start, ok := localStart(a)
		from, to, _ := c.window()
		if !ok {
			return false
		}
		at := start.Hour()*60 + start.Minute()
		if from < to {
			return at >= from && at < to
		}
		return at >= from || at < to
	case "trainer:is":
		want, _ := c.flag()
		return a.Trainer == want
	case "commute:is":
		want, _ := c.flag()
		return a.Commute == want
	case "manual:is":
		want, _ := c.flag()
		return a.Manual == want
	case "device_name:contains":
		want, _ := c.text()
		return strings.Contains(strings.ToLower(a.DeviceName), strings.ToLower(want))
	}
	return false
}
