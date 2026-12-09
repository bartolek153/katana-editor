# Build das Lambdas (arm64, sem CGO) e da CLI.
VERSION ?= $(shell git rev-parse --short HEAD 2>/dev/null || echo dev)
LDFLAGS := -s -w -X main.version=$(VERSION)
STATICCHECK_VERSION ?= 2026.2.2
GOBUILD := CGO_ENABLED=0 GOOS=linux GOARCH=arm64 go build -trimpath -tags lambda.norpc -ldflags "$(LDFLAGS)"

.PHONY: test lint staticcheck dist cli clean run
test:
	go test -race ./...
lint:
	test -z "$$(gofmt -l .)" && go vet ./...
staticcheck:
	go run honnef.co/go/tools/cmd/staticcheck@$(STATICCHECK_VERSION) ./...
dist: dist/api.zip dist/worker.zip
dist/%.zip: $(shell find . -name '*.go') go.mod go.sum
	@mkdir -p dist/$*
	$(GOBUILD) -o dist/$*/bootstrap ./cmd/$*
	cd dist/$* && rm -f ../$*.zip && touch -d '2000-01-01' bootstrap && zip -q -X ../$*.zip bootstrap
cli:
	go build -ldflags "$(LDFLAGS)" -o bin/katana-cli ./cmd/katana-cli
run:
	go run ./cmd/api -local :8080
clean:
	rm -rf dist bin
