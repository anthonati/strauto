package handler

import (
	"net/http"

	"strauto/server"
)

func AutomationOrder(w http.ResponseWriter, r *http.Request) { strauto.AutomationOrder(w, r) }
