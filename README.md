# MultiBind

**MultiBind** is a standalone GTK4 and libadwaita desktop application (`io.github.polieq.MultiBind`) for inspecting and managing multiple alternative keyboard shortcuts per GNOME action and custom command.

GNOME's underlying GSettings schemas for window management, Mutter, GNOME Shell, and media keys store shortcuts as string arrays (`as`), supporting multiple bindings per action even though GNOME Settings only exposes a single slot. MultiBind provides a dedicated, HIG-aligned interface directly on top of GSettings—no GNOME Shell extension, background daemon, or system patches required. *(The legacy GNOME Shell extension is preserved on the `gnome-extension` branch.)*

## Features

| Feature | Description |
| --- | --- |
| **Multi-binding for GNOME actions** | Add, remove, and reset multiple alternative shortcuts for Window Management, Mutter, Wayland Sessions, GNOME Shell, and editable Media & System Keys (`as` GSettings schemas). |
| **Custom commands & multi-binding** | Create, edit, and delete custom shell commands and assign multiple shortcuts to the same command, grouped transparently inside MultiBind. |
| **Wayland-safe shortcut capture** | Interactive capture dialog using `Gdk.Toplevel.inhibit_system_shortcuts()` so compositor-grabbed shortcuts (such as `<Super>` combinations) are recorded reliably. |
| **Cross-schema conflict resolution** | Detects collisions across all discovered schemas—including read-only `*-static` hardware keys and single-string Mutter keys—with **Cancel / Keep Both / Reassign** prompts and a dedicated **Conflicts** view. |
| **JSON backup & restore** | Export and restore versioned JSON backups covering both built-in actions and custom commands (backward-compatible with v1 backups), with a dry-run preview before applying changes. |
| **Live GSettings sync** | Watches GSettings `changed` signals so external shortcut edits from GNOME Settings or `gsettings` refresh the UI automatically. |
| **Standalone & localized** | Native GTK4/libadwaita desktop app (`multibind`) with no GNOME Shell extension or background daemon, localized in English, Spanish, French, Russian, and Turkish. |

## Installation & Building

### Prerequisites

- GNOME 50 / 51 (Wayland)
- Runtime: `gjs`, `gtk4`, `libadwaita-1`, `glib-2.0` / `gio-2.0`
- Build & validation: `meson` (`>= 1.0.0`), `ninja`, `make`, `glib-compile-schemas`, `node` / `npm` (or global `tsc`)
- Optional validation & i18n tools: `desktop-file-validate`, `appstreamcli`, `gettext` (`xgettext`, `msgmerge`)

### Build & Run Locally

```bash
# Install the TypeScript compiler devDependency
npm install

# Compile TypeScript, desktop metadata, AppStream file, and GSettings schema into builddir/
make build

# Validate TypeScript types, GSettings schema, .desktop entry, and AppStream metadata
make check

# Run the unit test suite via Meson (read-only; never modifies user GSettings)
make test

# Run MultiBind directly from builddir without installing
make run

# Inspect discovered GNOME keybindings in the terminal (read-only)
make dump
```

### Install & Uninstall

By default, `make install` installs to `~/.local` (`PREFIX=$(HOME)/.local`). For system-wide or distro packaging installs, pass `PREFIX=/usr` (and `DESTDIR=...` if staging):

```bash
# User-local install (~/.local/bin/multibind, ~/.local/share/...)
make install

# System-wide install (/usr/bin/multibind, /usr/share/...)
sudo make install PREFIX=/usr

# Direct Meson workflow (equivalent)
meson setup builddir --prefix=/usr
meson compile -C builddir
meson test -C builddir --print-errorlogs
sudo meson install -C builddir

# Uninstall
make uninstall
# or for a custom prefix:
sudo make uninstall PREFIX=/usr
```

## Known GNOME Limitations

- **Custom command sibling entries in GNOME Settings:** GNOME's relocatable `org.gnome.settings-daemon.plugins.media-keys.custom-keybinding` schema stores `binding` as a single string (`s`). MultiBind enables multiple shortcuts per custom command by managing sibling dconf entries with identical `name` and `command` values, which means each shortcut appears as its own row in GNOME Settings.
- **Single-string Mutter keys:** `overlay-key` and `locate-pointer-key` in `org.gnome.mutter` have GSettings type `s` (single string) and cannot store multiple bindings. MultiBind surfaces them as read-only for conflict visibility.
- **Global Shortcuts Portal:** `org.gnome.settings-daemon.global-shortcuts` (`a(sa{sv})`) is managed by `xdg-desktop-portal` and is outside direct GSettings array editing.

## Contributing

Contributions are welcome! Please open an issue or submit a pull request.

## License

[GPL-3.0-or-later](LICENSE)
