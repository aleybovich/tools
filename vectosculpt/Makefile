# VectoSculpt — developer tasks
#
# End-to-end tests live in ./tests (Playwright, black-box browser tests that load
# the editor straight from the local HTML file — no server needed).

TESTS_DIR := tests

.PHONY: help sync test-setup test test-headed test-ui test-report test-clean

help:
	@echo "Targets:"
	@echo "  make sync         After a version bump: regenerate changelog.js + cache tokens"
	@echo "  make test-setup   Install test deps + Chromium (run once)"
	@echo "  make test         Run the Playwright e2e suite (headless)"
	@echo "  make test-headed  Run the suite with a visible browser"
	@echo "  make test-ui      Open the Playwright UI runner"
	@echo "  make test-report  Open the last HTML test report"
	@echo "  make test-clean   Remove test artifacts (results/reports)"

## Release bookkeeping: CHANGELIST.md -> changelog.js, version.js -> ?v= tokens in index.html.
sync:
	node sync-version.js

## Install Node deps and the Chromium browser used by the tests.
test-setup:
	cd $(TESTS_DIR) && npm install && npx playwright install chromium

## Run the full suite headless. Auto-installs deps first if node_modules is missing.
test:
	@if [ ! -d "$(TESTS_DIR)/node_modules" ]; then \
		echo ">> node_modules missing — running test-setup first"; \
		$(MAKE) test-setup; \
	fi
	cd $(TESTS_DIR) && npx playwright test

# Watch mode: one visible window, tests run one at a time, slowed so you can see them.
# Override the pace with e.g. `make test-headed SLOWMO=600`.
test-headed:
	cd $(TESTS_DIR) && HEADED=1 npx playwright test

test-ui:
	cd $(TESTS_DIR) && npx playwright test --ui

test-report:
	cd $(TESTS_DIR) && npx playwright show-report

test-clean:
	rm -rf $(TESTS_DIR)/test-results $(TESTS_DIR)/playwright-report
