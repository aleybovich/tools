package main

import (
	"embed"
	"encoding/json"
	"log"
	"net/http"
	"os"
	"strings"
)

// gitSHA is injected at build time via -ldflags "-X main.gitSHA=<sha>".
// It falls back to "dev" for local `go run` builds where no SHA is provided.
var gitSHA = "dev"

//go:embed vectosculpt_studio_pro.html vs.css vs.js help.js version.js CHANGELIST.md assets
var embeddedFiles embed.FS

// Our own assets referenced from the page. Each gets a ?v=<gitSHA> cache-busting
// query so a new build serves a new URL while unchanged builds stay cached.
var bustedAssets = []string{"vs.css", "version.js", "help.js", "vs.js"}

// buildIndexHTML returns the page HTML with ?v=<gitSHA> appended to our own asset
// URLs. Vendored libraries under assets/ are already versioned by their path.
func buildIndexHTML() []byte {
	b, err := embeddedFiles.ReadFile("vectosculpt_studio_pro.html")
	if err != nil {
		log.Fatalf("read index html: %v", err)
	}
	s := string(b)
	for _, a := range bustedAssets {
		s = strings.Replace(s, `"`+a+`"`, `"`+a+`?v=`+gitSHA+`"`, 1)
	}
	return []byte(s)
}

// cacheHeaders sets Cache-Control for static files. In dev (no real SHA) nothing is
// cached so edits show on reload. In prod, anything carrying a ?v= token or served
// from the version-pinned assets/ tree is immutable; everything else must revalidate.
func cacheHeaders(next http.Handler, dev bool) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case dev:
			w.Header().Set("Cache-Control", "no-cache")
		case r.URL.Query().Has("v") || strings.HasPrefix(r.URL.Path, "/assets/"):
			w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
		default:
			w.Header().Set("Cache-Control", "no-cache")
		}
		next.ServeHTTP(w, r)
	})
}

func main() {
	port := os.Getenv("PORT")
	if port == "" {
		port = "8080"
	}
	dev := gitSHA == "dev"
	indexHTML := buildIndexHTML()

	mux := http.NewServeMux()
	mux.Handle("/", cacheHeaders(http.FileServerFS(embeddedFiles), dev))
	mux.HandleFunc("/{$}", func(w http.ResponseWriter, r *http.Request) {
		// The page holds the ?v= tokens, so it must never be cached stale.
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.Header().Set("Cache-Control", "no-cache")
		_, _ = w.Write(indexHTML)
	})
	mux.HandleFunc("/api/version", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.Header().Set("Cache-Control", "no-store")
		_ = json.NewEncoder(w).Encode(map[string]string{"sha": gitSHA})
	})

	log.Printf("listening on :%s (build %s)", port, gitSHA)
	log.Fatal(http.ListenAndServe(":"+port, mux))
}
