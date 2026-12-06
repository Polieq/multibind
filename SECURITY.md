# Security Policy

## Supported Versions

| Version                | Supported |
| ---------------------- | --------- |
| 1.0.x (incl. 1.0.0-rc) | Yes       |
| < 1.0.0-rc             | No        |

## Security Model

MultiBind runs as a local desktop application with the current user's session privileges and directly edits GNOME keybindings stored in the user's GSettings/dconf database. Key security boundaries include:

- **Custom command execution risk:** GNOME custom keybindings invoke arbitrary shell commands when their assigned shortcut is pressed. Importing an untrusted JSON backup that creates new custom commands therefore requires reviewing the **Import Preview** dialog and explicitly enabling the **Trust new custom commands** switch before MultiBind writes anything.
- **Backup input hardening:** JSON backup imports enforce regular-file verification, a 2 MB file size limit (`MAX_BACKUP_FILE_BYTES`), entry/custom-command/binding count and field-length caps, and rejection of unsafe ASCII control characters and Unicode bidirectional (BiDi) override characters (`hasUnsafeControlOrBidiChars`).
- **Shortcut risk visibility:** The backup preview highlights unmodified typing keys (which could intercept normal keyboard input) and incoming shortcut collisions prior to applying changes.
- **Portal & Wayland boundaries:** MultiBind never bypasses Wayland or `xdg-desktop-portal` restrictions. It only reads or clears its own `shortcuts-inhibitor` entry in `org.freedesktop.impl.portal.PermissionStore` so GNOME Shell can re-prompt the user.
- **No elevated privileges or telemetry:** MultiBind does not require root access, runs no background daemon, and makes no network connections.

## Reporting a Vulnerability

Please **do not** open a public GitHub issue for security vulnerabilities.

Instead, report vulnerabilities privately using either:

1. **GitHub Security Advisories:** <https://github.com/Polieq/multibind/security/advisories/new>
2. **Email:** `polieq@proton.me`

Include a clear description of the issue, reproduction steps, affected version/GNOME environment, and any suggested mitigation. You can expect an initial acknowledgment within 7 days.
