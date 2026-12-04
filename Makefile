# ==============================================================================
# MultiBind Application Makefile
# ------------------------------------------------------------------------------
# Thin developer wrapper around Meson, TypeScript typechecking, and GJS tooling.
# ==============================================================================

APP_NAME = multibind
APP_ID = io.github.polieq.MultiBind
PREFIX ?= $(HOME)/.local
BUILDDIR ?= builddir
SRC_DIR = src
DIST_DIR = dist
DATA_DIR = data
POT_FILE = po/$(APP_NAME).pot

MESON ?= meson
NINJA ?= ninja
GJS ?= gjs
TSC := $(shell if [ -x ./node_modules/.bin/tsc ]; then echo ./node_modules/.bin/tsc; elif command -v tsc >/dev/null 2>&1; then echo tsc; fi)

GREEN := $(shell printf '\033[0;32m')
NC := $(shell printf '\033[0m')

.PHONY: all build typecheck check test run dump install uninstall update-translations clean

all: build

$(BUILDDIR)/build.ninja:
	$(MESON) setup $(BUILDDIR) --prefix="$(PREFIX)"

build: $(BUILDDIR)/build.ninja
	$(MESON) compile -C $(BUILDDIR)
	@rm -rf $(DIST_DIR)
	@mkdir -p $(DIST_DIR)
	@cp -r $(BUILDDIR)/js/. $(DIST_DIR)/

typecheck:
	@if [ -z "$(TSC)" ]; then \
		echo "Error: TypeScript compiler (tsc) not found. Install it via 'npm install' or globally." >&2; \
		exit 1; \
	fi
	$(TSC) --noEmit --project $(SRC_DIR)

check: typecheck build
	glib-compile-schemas --strict --dry-run $(DATA_DIR)
	desktop-file-validate $(BUILDDIR)/data/$(APP_ID).desktop
	appstreamcli validate --no-net $(BUILDDIR)/data/$(APP_ID).metainfo.xml
	@echo "$(GREEN)TypeScript, GSettings schema, desktop entry, and AppStream metadata validated.$(NC)"

test: build
	$(MESON) test -C $(BUILDDIR) --print-errorlogs

run: build
	MULTIBIND_PKGDATADIR="$(CURDIR)/$(BUILDDIR)/js" \
	MULTIBIND_LOCALEDIR="$(CURDIR)/$(BUILDDIR)/po" \
	GSETTINGS_SCHEMA_DIR="$(CURDIR)/$(BUILDDIR)/data" \
	"$(CURDIR)/$(BUILDDIR)/$(APP_NAME)"

dump: build
	$(GJS) -m scripts/dump.js

install: build
	$(MESON) configure $(BUILDDIR) --prefix="$(PREFIX)"
	$(MESON) compile -C $(BUILDDIR)
	$(MESON) install -C $(BUILDDIR) $(if $(DESTDIR),--destdir "$(DESTDIR)")
	@echo "$(GREEN)MultiBind installed to $(PREFIX).$(NC)"

uninstall:
	@if [ -f $(BUILDDIR)/build.ninja ]; then \
		$(NINJA) -C $(BUILDDIR) uninstall; \
	fi
	rm -rf "$(DESTDIR)$(PREFIX)/share/$(APP_NAME)"
	@echo "$(GREEN)MultiBind uninstalled from $(PREFIX).$(NC)"

update-translations: build
	$(MESON) compile -C $(BUILDDIR) $(APP_NAME)-pot
	@for f in ./po/*.po; do \
		if [ -f "$$f" ]; then \
			msgmerge --no-location -N "$$f" $(POT_FILE) -o "$$f"; \
		fi; \
	done

clean:
	@echo "Cleaning build artifacts..."
	@rm -rf $(BUILDDIR) $(DIST_DIR) $(SRC_DIR)/build
