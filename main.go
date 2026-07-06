package main

import (
	"embed"
	"log"
	"net/http"
	"os"
)

//go:embed vectosculpt_studio_pro.html vs.css vs.js help.js assets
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

	log.Printf("listening on :%s", port)
	log.Fatal(http.ListenAndServe(":"+port, mux))
}
