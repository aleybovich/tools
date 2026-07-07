package main

import (
	"embed"
	"encoding/json"
	"log"
	"net/http"
	"os"
)

// gitSHA is injected at build time via -ldflags "-X main.gitSHA=<sha>".
// It falls back to "dev" for local `go run` builds where no SHA is provided.
var gitSHA = "dev"

//go:embed vectosculpt_studio_pro.html vs.css vs.js help.js version.js CHANGELIST.md assets
var embeddedFiles embed.FS

func main() {
	port := os.Getenv("PORT")
	if port == "" {
		port = "8080"
	}

	mux := http.NewServeMux()
	mux.Handle("/", http.FileServerFS(embeddedFiles))
	mux.HandleFunc("/{$}", func(w http.ResponseWriter, r *http.Request) {
		http.ServeFileFS(w, r, embeddedFiles, "vectosculpt_studio_pro.html")
	})
	mux.HandleFunc("/api/version", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.Header().Set("Cache-Control", "no-store")
		_ = json.NewEncoder(w).Encode(map[string]string{"sha": gitSHA})
	})

	log.Printf("listening on :%s (build %s)", port, gitSHA)
	log.Fatal(http.ListenAndServe(":"+port, mux))
}
