package strauto

import (
	"net/http"
	"strconv"
	"time"
	_ "time/tzdata" // Serverless hosts may not ship a zoneinfo database.
)

var timeNow = time.Now

// statsWindow maps a range to whole local buckets ending with today.
func statsWindow(rangeKey string, now time.Time, loc *time.Location) (from, to time.Time, bucket string, ok bool) {
	local := now.In(loc)
	today := time.Date(local.Year(), local.Month(), local.Day(), 0, 0, 0, 0, loc)
	to = today.AddDate(0, 0, 1)
	switch rangeKey {
	case "7d":
		return to.AddDate(0, 0, -7), to, "day", true
	case "30d":
		return to.AddDate(0, 0, -30), to, "day", true
	case "90d":
		monday := today.AddDate(0, 0, -((int(today.Weekday()) + 6) % 7))
		return monday.AddDate(0, 0, -7*12), to, "week", true // 13 weeks
	case "12m":
		month := time.Date(local.Year(), local.Month(), 1, 0, 0, 0, 0, loc)
		return month.AddDate(0, -11, 0), to, "month", true
	}
	return time.Time{}, time.Time{}, "", false
}

type statsBucket struct {
	Start  string           `json:"start"`
	Total  int64            `json:"total"`
	ByRule map[string]int64 `json:"by_rule"`
}

// AutomationStats returns the signed-in athlete's successful updates over time.
func AutomationStats(w http.ResponseWriter, r *http.Request) {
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
	query := r.URL.Query()
	rangeKey := query.Get("range")
	if rangeKey == "" {
		rangeKey = "30d"
	}
	tz := query.Get("tz")
	if tz == "" {
		tz = "UTC"
	}
	loc, err := time.LoadLocation(tz)
	if err != nil || tz == "Local" || len(tz) > 64 {
		http.Error(w, "invalid time zone", http.StatusBadRequest)
		return
	}
	from, to, bucket, ok := statsWindow(rangeKey, timeNow(), loc)
	if !ok {
		http.Error(w, "invalid range", http.StatusBadRequest)
		return
	}
	rows, err := automationUpdatesSeries(r.Context(), c, a.ID, from, to, bucket, tz)
	if err != nil {
		safeError(w, err)
		return
	}
	buckets := []statsBucket{}
	index := map[string]int{}
	var total int64
	for _, row := range rows {
		i, seen := index[row.BucketStart]
		if !seen {
			i = len(buckets)
			index[row.BucketStart] = i
			buckets = append(buckets, statsBucket{Start: row.BucketStart, ByRule: map[string]int64{}})
		}
		buckets[i].ByRule[strconv.FormatInt(row.SubscriptionID, 10)] = row.UpdatedCount
		buckets[i].Total += row.UpdatedCount
		total += row.UpdatedCount
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"range": rangeKey, "bucket": bucket, "time_zone": tz, "total": total, "buckets": buckets,
	})
}
