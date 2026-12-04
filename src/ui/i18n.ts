import {gettext as _, ngettext} from 'gettext';

export {_, ngettext};

/**
 * Mark a static string literal for xgettext extraction without translating it
 * immediately.
 */
export function N_(msgId: string): string {
    return msgId;
}

/**
 * Format a translated template string containing %s, %d, positional %1$s/%2$d,
 * or escaped %% placeholders.
 */
export function format(template: string, ...args: Array<string | number>): string {
    let autoIndex = 0;
    return template.replace(/%(?:(\d+)\$)?([sd%])/g, (_match, pos, spec) => {
        if (spec === '%')
            return '%';
        const index = pos ? Number(pos) - 1 : autoIndex++;
        const value = args[index];
        return value === undefined ? '' : String(value);
    });
}

const KNOWN_GROUP_TITLES: readonly string[] = [
    N_('Window Management'),
    N_('Mutter Compositor'),
    N_('Wayland Sessions'),
    N_('GNOME Shell'),
    N_('Media & System Keys'),
    N_('Mutter Single-Key Bindings'),
    N_('Custom Shortcuts'),
];

void KNOWN_GROUP_TITLES;

/**
 * Translate a schema catalog group title while keeping src/core/ independent
 * of runtime gettext bindings.
 */
export function translateGroupTitle(title: string): string {
    return title ? _(title) : '';
}
