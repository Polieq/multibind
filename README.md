<div align="center">

<img src="data/icons/hicolor/scalable/apps/io.github.polieq.MultiBind.svg" alt="MultiBind icon" width="128" height="128">

# MultiBind

![GNOME 46+](https://img.shields.io/badge/GNOME-46%2B-4A86CF?logo=gnome&logoColor=white)
![Wayland](https://img.shields.io/badge/Wayland-supported-FFBC00?logo=wayland&logoColor=black)
[![License: GPL-3.0-or-later](https://img.shields.io/badge/License-GPL--3.0--or--later-blue.svg)](LICENSE)

</div>

**MultiBind** is a standalone GTK4 and libadwaita desktop application for inspecting and managing multiple alternative keyboard shortcuts per GNOME action and custom command.

GNOME already supports multiple keyboard shortcuts per action under the hood, but GNOME Settings only lets you assign one. MultiBind edits those settings directly, no GNOME Shell extension, background daemon, or system patches required.

## Screenshots

| Shortcuts | Custom Commands |
| :---: | :---: |
| ![Main window showing multiple keyboard shortcuts per GNOME action](screenshots/main-window.png) | ![New Custom Command dialog](screenshots/custom-command.png) |
| **Conflicts** | **Backup Import Preview** |
| ![Conflicts tab showing active cross-schema shortcut conflicts](screenshots/conflicts-tab.png) | ![Import Preview dialog showing backup changes and custom command trust review](screenshots/import-preview.png) |

## Features

| Feature | Description |
| --- | --- |
| **Multiple shortcuts per action** | Add, remove, or reset multiple keyboard shortcuts for built-in GNOME actions like window management, workspaces, media keys, and shell controls. |
| **Custom commands** | Create, edit, and delete your own custom commands and assign multiple shortcuts to the same command. |
| **Easy shortcut capture** | Press any key combination, including Super key shortcuts on Wayland to record it without triggering system actions. |
| **Conflict detection** | Warns you before saving a duplicate shortcut with options to cancel, keep both, or reassign it, plus a dedicated **Conflicts** tab. |
| **Backup & restore** | Export all your shortcuts and custom commands to a JSON file and preview changes before restoring them. |
| **Live sync** | Automatically updates when you change shortcuts in GNOME Settings. |
| **Lightweight & localized** | Runs as a standalone GNOME app with no extension or background service. Available in English, Spanish, French, Russian, and Turkish. |

## Installation & Building

> The legacy GNOME Shell extension is preserved on the `gnome-extension` branch.

### Prerequisites

- GNOME 46+ (Wayland)
- Runtime: `gjs` (`>= 1.80`), `gtk4` (`>= 4.14`), `libadwaita-1` (`>= 1.5`), `glib-2.0` / `gio-2.0`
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

<details>
<summary><strong>Known GNOME Limitations</strong></summary>

- **Custom command sibling entries in GNOME Settings:** GNOME's relocatable `org.gnome.settings-daemon.plugins.media-keys.custom-keybinding` schema stores `binding` as a single string (`s`). MultiBind enables multiple shortcuts per custom command by managing sibling dconf entries with identical `name` and `command` values, which means each shortcut appears as its own row in GNOME Settings.
- **Single-string Mutter keys:** `overlay-key` and `locate-pointer-key` in `org.gnome.mutter` have GSettings type `s` (single string) and cannot store multiple bindings. MultiBind surfaces them as read-only for conflict visibility.
- **Global Shortcuts Portal:** `org.gnome.settings-daemon.global-shortcuts` (`a(sa{sv})`) is managed by `xdg-desktop-portal` and is outside direct GSettings array editing.

</details>

## Contributing

Contributions are welcome! See [CONTRIBUTING.md](CONTRIBUTING.md) for development setup, coding conventions, and pull request guidelines.

- **Changelog:** [CHANGELOG.md](CHANGELOG.md)
- **Security Policy:** [SECURITY.md](SECURITY.md)

## License

[GPL-3.0-or-later](LICENSE)
