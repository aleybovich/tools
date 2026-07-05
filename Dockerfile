ARG GO_VERSION=1
FROM golang:${GO_VERSION}-bookworm AS builder

WORKDIR /usr/src/app
COPY go.mod ./
RUN go mod download && go mod verify
COPY main.go ./
RUN CGO_ENABLED=0 go build -v -o /run-app .


FROM debian:bookworm-slim

RUN useradd -m -u 10001 appuser
WORKDIR /usr/src/app
COPY --from=builder /run-app /usr/local/bin/run-app
COPY vectosculpt_studio_pro.html ./vectosculpt_studio_pro.html
COPY assets ./assets
USER appuser
ENV PORT=8080
EXPOSE 8080
CMD ["run-app"]
