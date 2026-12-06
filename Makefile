PYTHON ?= python3
LOOP = $(PYTHON) tools/loop/run.py
EMULATOR = $(PYTHON) tools/aws-emulator/run.py

.PHONY: setup up down seed reset verify logs verify-check-failure setup-emulator verify-emulator logs-emulator

setup:
	$(PYTHON) -m venv .venv
	.venv/bin/python -m pip install --require-hashes -r tools/loop/requirements.txt
	npm ci
	npm --prefix tools/loop ci
	npm --prefix apps/web ci
	@if [ -z "$$PLAYWRIGHT_CHROMIUM_EXECUTABLE" ]; then cd tools/loop && ./node_modules/.bin/playwright install chromium; fi

up down seed reset verify logs:
	$(LOOP) $@

verify-check-failure:
	$(LOOP) probe

setup-emulator:
	$(PYTHON) -m venv tools/aws-emulator/.venv
	tools/aws-emulator/.venv/bin/python -m pip install --require-hashes -r tools/aws-emulator/requirements.txt
	npm ci
	npm --prefix infra/cdk ci

verify-emulator:
	$(EMULATOR) verify

logs-emulator:
	$(EMULATOR) logs
