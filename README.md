# MultiBind

**MultiBind** is a GNOME Shell extension for managing multiple alternative keyboard shortcuts per GNOME action.

GNOME's underlying GSettings schemas for window management, Mutter, GNOME Shell, and media keys already store keybindings as string arrays (`as`), allowing multiple shortcuts per action. However, GNOME Settings typically exposes a single shortcut slot per action. MultiBind provides a dedicated, HIG-aligned interface on top of GSettings—without patching GNOME Shell, Mutter, or GNOME Control Center.

## Current Status (Phase 1 — Extension Foundation & Read-Only PoC)

The repository provides the GNOME Shell extension foundation and a **read-only proof of concept**:

- Inspects installed GNOME 51 GSettings schemas safely via `Gio.SettingsSchemaSource`.
- Classifies each action by capability:
  - **Multi-binding (`as`):** Window Manager (`org.gnome.desktop.wm.keybindings`), Mutter (`org.gnome.mutter.keybindings`, `org.gnome.mutter.wayland.keybindings`), GNOME Shell (`org.gnome.shell.keybindings`), and editable Media Keys (`org.gnome.settings-daemon.plugins.media-keys`).
  - **Static hardware bindings (`static-readonly`):** `*-static` keys in `media-keys` (shown for transparency and conflict detection).
  - **Single-binding only (`s`):** Custom shortcuts (`org.gnome.settings-daemon.plugins.media-keys.custom-keybinding`) and single-string Mutter keys (`overlay-key`, `locate-pointer-key`).
- Detects cross-schema accelerator conflicts.
- Provides a lightweight top-bar indicator (`src/extension.ts`) and a libadwaita Preferences UI (`src/prefs.ts`) using `Adw.PreferencesPage`, `Adw.ActionRow`, and `Adw.ShortcutLabel`.
- **Does not modify any user keybindings** in Phase 1.

## Quick Start

### Prerequisites

- GNOME Shell 50 / 51 (Wayland)
- `gjs` (1.90+), `gtk4` (4.24+), `libadwaita-1` (1.10+), `gnome-extensions`, `glib-compile-schemas`, `make`
- `node` / `npm` (or global `tsc`) for TypeScript compilation

### Build, Test & Install

```bash
# Install the TypeScript compiler devDependency
npm install

# Compile TypeScript -> dist/ and pack multibind@multibind.github.io.shell-extension.zip
make build

# Run TypeScript typecheck and validate the extension's GSettings schema
make check

# Run the unit test suite (read-only)
make test

# Inspect discovered GNOME keybindings in the terminal (read-only)
make dump

# Install, enable, and open the extension preferences window
make install
make enable
make prefs
```

## Documentation

- [AGENTS.md](AGENTS.md) — Conventions and instructions for contributors and AI agents.
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) — System architecture, extension boundaries, and GNOME 51 GSettings details.
- [docs/PROJECT_STRUCTURE.md](docs/PROJECT_STRUCTURE.md) — Directory layout and file responsibilities.
- [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md) — Setup, packaging, testing, and debugging guide.
- [docs/ROADMAP.md](docs/ROADMAP.md) — Phased implementation plan and known GNOME limitations.

## License

GPL-3.0-or-later.
