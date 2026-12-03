# MultiBind

**MultiBind** is a GNOME Shell extension for managing multiple alternative keyboard shortcuts per GNOME action.

GNOME's underlying GSettings schemas for window management, Mutter, GNOME Shell, and media keys already store keybindings as string arrays (`as`), allowing multiple shortcuts per action. However, GNOME Settings typically exposes a single shortcut slot per action. MultiBind provides a dedicated, HIG-aligned interface on top of GSettings—without patching GNOME Shell, Mutter, or GNOME Control Center.

## Current Status (Phase 3 — Conflict Resolution & Safety Workflows)

The repository provides the GNOME Shell extension foundation, read-only discovery, safe multi-binding editing, and **conflict resolution + JSON backup workflows**:

- Inspects installed GNOME 51 GSettings schemas safely via `Gio.SettingsSchemaSource`.
- Classifies each action by capability:
  - **Multi-binding (`as`):** Window Manager (`org.gnome.desktop.wm.keybindings`), Mutter (`org.gnome.mutter.keybindings`, `org.gnome.mutter.wayland.keybindings`), GNOME Shell (`org.gnome.shell.keybindings`), and editable Media Keys (`org.gnome.settings-daemon.plugins.media-keys`).
  - **Static hardware bindings (`static-readonly`):** `*-static` keys in `media-keys` (shown for transparency and conflict detection; never modified).
  - **Single-binding only (`s`):** Custom shortcuts (`org.gnome.settings-daemon.plugins.media-keys.custom-keybinding`) and single-string Mutter keys (`overlay-key`, `locate-pointer-key`).
- Detects cross-schema accelerator conflicts and warns interactively before saving a colliding shortcut (**Cancel**, **Keep Both**, or **Reassign** from writable actions).
- Includes a dedicated **Conflicts** tab in the Preferences UI grouping colliding actions per shortcut with one-click **Go to Action** navigation and quick removal.
- Lets you expand any `multi` action in the **Shortcuts** tab (`src/prefs.ts`) to:
  - Capture and add alternative shortcuts via an interactive `Adw.Dialog` with Wayland shortcut inhibition (`Gdk.Toplevel.inhibit_system_shortcuts()`).
  - Remove individual shortcuts from an action without affecting its other bindings.
  - Reset an action back to its GSettings schema default (`Gio.Settings.reset()`).
- Exports and imports versioned JSON backups of multi-binding shortcuts (with dry-run preview confirmation) from the **Overview** tab.
- Watches GSettings `changed` signals so external shortcut edits refresh the preferences UI live.
- Provides a lightweight top-bar indicator (`src/extension.ts`) and a libadwaita Preferences UI (`src/prefs.ts`) using `Adw.PreferencesPage`, `Adw.ExpanderRow`, `Adw.ActionRow`, `Adw.AlertDialog`, `Adw.StatusPage`, and `Adw.ShortcutLabel`.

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
