package handler

import (
	"net/http"

	"strauto/server"
)

func QueueHealth(w http.ResponseWriter, r *http.Request) { strauto.QueueHealth(w, r) }
