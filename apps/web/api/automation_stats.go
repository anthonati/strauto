package handler

import (
	"net/http"

	"strauto/server"
)

func AutomationStats(w http.ResponseWriter, r *http.Request) { strauto.AutomationStats(w, r) }
