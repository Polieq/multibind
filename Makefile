# ==============================================================================
# MultiBind GNOME Shell Extension Makefile
# ------------------------------------------------------------------------------
# Compile TypeScript, pack, test, and manage the MultiBind GNOME Shell extension.
# ==============================================================================

EXT_NAME = multibind
UUID = $(EXT_NAME)@multibind.github.io
SCHEMA_FILE = schemas/org.gnome.shell.extensions.$(EXT_NAME).gschema.xml
BUNDLE = $(UUID).shell-extension.zip
POT_FILE = ./po/$(EXT_NAME).pot

SRC_DIR = src
DIST_DIR = dist
BUILD_DIR = $(SRC_DIR)/build
GJS = gjs
TSC := $(shell if [ -x ./node_modules/.bin/tsc ]; then echo ./node_modules/.bin/tsc; elif command -v tsc >/dev/null 2>&1; then echo tsc; else echo "npx -p typescript tsc"; fi)

GREEN := $(shell printf '\033[0;32m')
NC := $(shell printf '\033[0m')

.PHONY: all build compile typecheck pack check install enable disable prefs nested clean update-translations listen test dump

all: build

build: pack

clean:
	@echo "Cleaning artifacts..."
	@rm -rf $(DIST_DIR) $(BUILD_DIR) $(BUNDLE)

typecheck:
	$(TSC) --noEmit --project $(SRC_DIR)

compile:
	@bash scripts/transpile.sh

pack: compile
	@echo "$(GREEN)Packing extension...$(NC)"
	@cd $(DIST_DIR) && gnome-extensions pack --force \
		--schema=$(SCHEMA_FILE) \
		--extra-source=config.js \
		--extra-source=core \
		--extra-source=ui \
		--extra-source=stylesheet.css \
		--extra-source=README.md \
		. && mv $(BUNDLE) ..
	@echo "$(GREEN)Extension packed: $(BUNDLE)$(NC)"

check: typecheck
	@glib-compile-schemas --strict --dry-run schemas
	@echo "$(GREEN)TypeScript and GSettings schema validated.$(NC)"

test: compile
	$(GJS) -m tests/runTests.js

dump: compile
	$(GJS) -m scripts/dump.js

install: pack
	@gnome-extensions install $(BUNDLE) --force
	@echo "$(GREEN)Extension installed!$(NC)"
	@echo "Note (Wayland): on a first-time install, log out and log back in before running 'make enable' or 'make prefs', or test inside 'make nested'."

enable:
	@gnome-extensions enable $(UUID)
	@echo "$(GREEN)Extension enabled!$(NC)"

disable:
	@gnome-extensions disable $(UUID)
	@echo "$(GREEN)Extension disabled!$(NC)"

prefs:
	@gnome-extensions prefs $(UUID)

nested:
	dbus-run-session -- gnome-shell --devkit --wayland

update-translations: compile
	@xgettext -L JavaScript --no-wrap --no-location --sort-by-file --from-code=UTF-8 \
		-k_ -kN_ -o $(POT_FILE) $$(find $(DIST_DIR) -name "*.js" | sort) --package-name $(EXT_NAME)
	@for f in ./po/*.po; do \
		if [ -f "$$f" ]; then \
			msgmerge --no-location -N "$$f" $(POT_FILE) -o "$$f"; \
		fi; \
	done

listen:
	journalctl -o cat -f "$$(which gnome-shell)" | grep --line-buffered "MultiBind"
