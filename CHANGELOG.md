# Changelog

All notable changes to **MultiBind** will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [1.0.0-rc] - 2026-12-06

First release candidate for MultiBind 1.0.0, prepared for cross-version GNOME 46+ testing.

### Added
- Standalone GTK4/libadwaita desktop application (`io.github.polieq.MultiBind`) packaged with Meson, with `OnlyShowIn=GNOME;` desktop metadata and Meson version floors (`gjs >= 1.80`, `libadwaita-1 >= 1.5` via pkg-config with a GJS GI fallback).
- GNOME 46+ compatibility layer (`src/ui/compat.ts`) supporting `GTK >= 4.14`, `libadwaita >= 1.5`, and `GJS >= 1.80` with runtime wrappers for `Adw.ShortcutLabel` / `Gtk.ShortcutLabel`, `Adw.Banner` plain-text handling, and `Adw.WrapBox` / `Gtk.Box`.
- Multi-binding inspection and editing for built-in GNOME GSettings `as` schemas (`wm`, `mutter`, `mutter-wayland`, `shell`, `media-keys`).
- Multi-binding support for custom commands (`custom-multi`) by grouping sibling relocatable `custom-keybinding` entries sharing the same name and command, with safe write-before-link and unlink-before-reset ordering.
- Cross-schema shortcut conflict detection with interactive **Cancel** / **Keep Both** / **Reassign** resolution and a dedicated **Conflicts** tab.
- Wayland-inhibited shortcut capture dialog and `PermissionStore` status/recovery flow in **Overview** for `shortcuts-inhibitor`.
- Versioned v2 JSON backup export and dry-run previewed restore (with v1 import compatibility), including order-independent comparison, mandatory preview and explicit trust confirmation when importing new custom shell commands, and warnings for unmodified typing keys or incoming shortcut conflicts.
- Read-only surfacing of static hardware bindings (`*-static`) and single-string Mutter keys (`overlay-key`, `locate-pointer-key`) for conflict visibility.
- Gettext localization in Spanish (`es`), French (`fr`), Russian (`ru`), and Turkish (`tr`).
- GitHub Actions CI workflow (`.github/workflows/ci.yml`) building, typechecking, testing, validating `.po` catalogs, and staging installs on Ubuntu 24.04 (GNOME 46 baseline).
- Project governance and release documentation (`CHANGELOG.md`, `NEWS`, `CONTRIBUTING.md`, `SECURITY.md`, `AUTHORS`).

### Changed
- Modularized backup import/export (`src/ui/backupFlow.ts`) and Overview/permission recovery (`src/ui/overviewPage.ts`) flows out of `src/ui/window.ts`.

### Fixed
- Guarded `org.gnome.settings-daemon.plugins.media-keys:custom-keybindings` reads in `src/core/gsettingsBackend.ts` so GSettings read errors return a structured unavailable result instead of throwing uncaught exceptions.

### Security
- Enforced regular-file verification, a 2 MB backup file size cap, entry/binding count caps, and ASCII control / Unicode BiDi override character rejection when parsing JSON backups.

[Unreleased]: https://github.com/Polieq/multibind/compare/v1.0.0-rc...HEAD
[1.0.0-rc]: https://github.com/Polieq/multibind/releases/tag/v1.0.0-rc
