ARG GO_VERSION=1
FROM golang:${GO_VERSION}-bookworm AS builder

WORKDIR /usr/src/app
COPY go.mod ./
RUN go mod download && go mod verify
COPY main.go ./
COPY vectosculpt_studio_pro.html vs.css vs.js help.js version.js CHANGELIST.md ./
COPY assets ./assets
# GIT_SHA is passed in at deploy time (GitHub Actions or `fly deploy --build-arg`)
# and baked into the binary so the running app can report its deployed version.
ARG GIT_SHA=dev
RUN CGO_ENABLED=0 go build -v -ldflags "-X main.gitSHA=${GIT_SHA}" -o /run-app .


FROM debian:bookworm-slim

RUN useradd -m -u 10001 appuser
WORKDIR /usr/src/app
COPY --from=builder /run-app /usr/local/bin/run-app
USER appuser
ENV PORT=8080
EXPOSE 8080
CMD ["run-app"]
