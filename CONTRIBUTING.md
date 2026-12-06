# Contributing to MultiBind

Thank you for your interest in contributing to **MultiBind**! This guide covers prerequisites, coding standards, architecture rules, testing, and how to submit changes.

## Prerequisites

- **Target platform:** GNOME 46+ (Wayland)
- **Runtime:** `gjs >= 1.80`, `gtk4 >= 4.14`, `libadwaita-1 >= 1.5`, `glib-2.0` / `gio-2.0`
- **Build & validation:** `meson >= 1.0.0`, `ninja`, `make`, `glib-compile-schemas`, `node` / `npm` (for the `typescript` devDependency)
- **Optional validation & i18n tools:** `desktop-file-validate`, `appstreamcli`, `gettext` (`xgettext`, `msgmerge`, `msgfmt`)

## Quick Start

```bash
# Install TypeScript compiler devDependency
npm install

# Compile TypeScript, schemas, translations, and metadata into builddir/ (and mirror JS to dist/)
make build

# Typecheck TypeScript and validate GSettings schema, .desktop entry, and AppStream metadata
make check

# Run the read-only unit test suite and metadata validators via Meson
make test

# Inspect discovered GNOME keybindings in the terminal (read-only)
make dump

# Launch MultiBind locally from builddir without installing
make run
```

## Architecture & Coding Rules

1. **Keep `src/core/` UI-free:** Modules under `src/core/` must never import `Gtk`, `Gdk`, `Adw`, or any module in `src/ui/` so core logic remains runnable from `scripts/dump.js` and headless unit tests.
2. **GNOME 46+ compatibility:** Use helpers from `src/ui/compat.ts` (`createShortcutLabel`, `createBanner`, `setBannerTitle`, `createWrapBox`) rather than directly instantiating post-libadwaita-1.5 APIs.
3. **Explicit `.js` ESM imports:** All relative TypeScript imports must use explicit `.js` extensions (required by GJS ESM at runtime).
4. **Formatting & style:** Follow `.editorconfig` and `.prettierrc.json` (4-space indentation for TS/JS, single quotes, semicolons, trailing commas). Follow the [GNOME Human Interface Guidelines](https://developer.gnome.org/hig/).
5. **No live GSettings writes in tests:** Automated tests and read-only inspection paths must never write to the user's dconf/GSettings database. Use injected mock backends in `tests/`.
6. **Build & POT manifests:** When adding or renaming `.ts` files, update `ts_sources` in `meson.build` and, if the file contains translatable strings, `po/POTFILES` (keep both sorted alphabetically).

## Commit Messages

MultiBind uses [Conventional Commits](https://www.conventionalcommits.org/) with lowercase scopes:

```text
feat(ui): add shortcut filter badge
fix(gsettings): handle missing relocatable schema gracefully
refactor(ui): simplify overview statistics layout
docs(readme): update build prerequisites
test(core): cover backup collision edge cases
chore(i18n): refresh Turkish translations
```

Common scopes: `core`, `ui`, `gsettings`, `conflicts`, `i18n`, `build`, `docs`, `tests`.

## Translations

Translatable strings live in `po/` (`es`, `fr`, `ru`, `tr`).

```bash
# Regenerate po/multibind.pot and merge updated strings into po/*.po
make update-translations

# Validate every catalog compiles cleanly
for f in po/*.po; do msgfmt --check --statistics -o /dev/null "$f"; done
```

Keep all UI strings wrapped with `_()` / `ngettext()` from `src/ui/i18n.ts` and preserve positional placeholders (`%1$s`, `%2$d`) for translators.

## Releases & Changelog

- **Ongoing changes:** Record notable user-facing changes under `## [Unreleased]` in `CHANGELOG.md` (following [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), grouped by `Added`, `Changed`, `Fixed`, `Deprecated`, `Removed`, or `Security` and written around user impact). Leave `NEWS` for tagged releases only.
- **Cutting a new release (`X.Y.Z`):**
  1. Bump the version in `meson.build`, `src/config.ts`, `package.json`, and add a dated `<release version="X.Y.Z" date="YYYY-MM-DD">` entry in `data/io.github.polieq.MultiBind.metainfo.xml.in`.
  2. In `CHANGELOG.md`, move the `## [Unreleased]` entries into `## [X.Y.Z] - YYYY-MM-DD`, retain an empty `## [Unreleased]` section above it, and update the bottom tag/compare links for `vX.Y.Z`.
  3. In `NEWS`, prepend a concise GNOME-style `MultiBind X.Y.Z (YYYY-MM-DD)` summary matching the release date and highlights, referencing `CHANGELOG.md` for full details.
  4. Confirm `make build`, `make check`, `make test`, and `make dump` pass cleanly before tagging `vX.Y.Z`.

## Pull Request Checklist

Before opening a pull request, confirm:

- [ ] `make build`, `make check`, `make test`, and `make dump` succeed cleanly.
- [ ] Behavioral changes in `src/core/` or `src/ui/compat.ts` include unit tests in `tests/`.
- [ ] `meson.build` and `po/POTFILES` reflect any added or moved source files.
- [ ] Documentation (`README.md`, `CHANGELOG.md` under `## [Unreleased]`) is updated for user-facing or architectural changes (and `NEWS` is updated when releasing a new version).
- [ ] Commits are atomic and follow Conventional Commits.
