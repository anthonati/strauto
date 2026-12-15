package strauto

import (
	"context"
	"crypto/subtle"
	"log"
	"net/http"
	"time"
)

// minMonitorSecret keeps a guessable token from exposing operational state.
const minMonitorSecret = 32

type serviceHealth struct {
	Healthy bool     `json:"healthy"`
	Issues  []string `json:"issues"`
	Queue   struct {
		Pending          int64 `json:"pending"`
		Processing       int64 `json:"processing"`
		Failed           int64 `json:"failed"`
		Due              int64 `json:"due"`
		OldestDueSeconds int64 `json:"oldest_due_seconds"`
	} `json:"queue"`
	Scheduler struct {
		Jobs                int64   `json:"jobs"`
		ActiveJobs          int64   `json:"active_jobs"`
		LastStatus          *string `json:"last_status"`
		SecondsSinceLastRun *int64  `json:"seconds_since_last_run"`
	} `json:"scheduler"`
}

// QueueHealth lets an external monitor check the queue and worker schedule.
// It returns 200 when healthy and 503 with the issues otherwise. Only
// aggregate counts are returned: no athlete, activity or token data.
func QueueHealth(w http.ResponseWriter, r *http.Request) {
	if !requireMethod(w, r, http.MethodGet) {
		return
	}
	c, ok := configured(w)
	if !ok {
		return
	}
	if len(c.monitorSecret) < minMonitorSecret {
		if c.monitorSecret != "" {
			log.Printf("MONITOR_SECRET is shorter than %d characters; queue health is disabled", minMonitorSecret)
		}
		http.Error(w, "unauthorized", http.StatusUnauthorized)
		return
	}
	if subtle.ConstantTimeCompare([]byte(r.Header.Get("Authorization")), []byte("Bearer "+c.monitorSecret)) != 1 {
		http.Error(w, "unauthorized", http.StatusUnauthorized)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), 20*time.Second)
	defer cancel()
	var report serviceHealth
	if _, err := dbRequest(ctx, c, http.MethodPost, "rpc/service_health", map[string]any{}, nil, &report); err != nil {
		safeError(w, err)
		return
	}
	if report.Issues == nil {
		report.Issues = []string{}
	}
	status := http.StatusOK
	if !report.Healthy || len(report.Issues) > 0 {
		report.Healthy = false
		status = http.StatusServiceUnavailable
	}
	writeJSON(w, status, report)
}
