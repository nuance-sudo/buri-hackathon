PYTHON ?= python3
LOOP = $(PYTHON) tools/loop/run.py

.PHONY: setup up down seed reset verify logs verify-check-failure

setup:
	$(PYTHON) -m venv .venv
	.venv/bin/python -m pip install --require-hashes -r tools/loop/requirements.txt
	npm --prefix tools/loop ci
	@if [ -z "$$PLAYWRIGHT_CHROMIUM_EXECUTABLE" ]; then cd tools/loop && ./node_modules/.bin/playwright install chromium; fi

up down seed reset verify logs:
	$(LOOP) $@

verify-check-failure:
	$(LOOP) probe
