package handler

import (
	"net/http"

	"strauto/server"
)

func Gear(w http.ResponseWriter, r *http.Request) { strauto.Gear(w, r) }
