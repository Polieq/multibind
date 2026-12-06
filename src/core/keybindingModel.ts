export const CAPABILITIES = Object.freeze({
    MULTI: 'multi',
    CUSTOM_MULTI: 'custom-multi',
    STATIC_READONLY: 'static-readonly',
    SINGLE: 'single',
} as const);

export type Capability = (typeof CAPABILITIES)[keyof typeof CAPABILITIES];

export interface ActionRecordInput {
    schemaId: string;
    groupId: string;
    groupTitle: string;
    key: string;
    path?: string | null;
    customPaths?: readonly string[];
    customName?: string | null;
    title?: string;
    description?: string;
    bindings?: readonly string[] | string;
    defaultBindings?: readonly string[] | string;
    capability?: Capability;
    valueType?: string;
    command?: string | null;
}

export interface ActionRecord {
    readonly id: string;
    readonly schemaId: string;
    readonly groupId: string;
    readonly groupTitle: string;
    readonly key: string;
    readonly path: string | null;
    readonly customPaths: readonly string[];
    readonly customName: string | null;
    readonly title: string;
    readonly description: string;
    readonly bindings: readonly string[];
    readonly defaultBindings: readonly string[];
    readonly capability: Capability;
    readonly valueType: string;
    readonly command: string | null;
    readonly isModified: boolean;
}

const MODIFIER_ALIASES: Readonly<Record<string, string>> = Object.freeze({
    control: 'Control',
    ctrl: 'Control',
    primary: 'Control',
    shift: 'Shift',
    alt: 'Alt',
    mod1: 'Alt',
    super: 'Super',
    mod4: 'Super',
    meta: 'Meta',
    hyper: 'Hyper',
});

const MODIFIER_ORDER: readonly string[] = ['Control', 'Alt', 'Shift', 'Super', 'Meta', 'Hyper'];

/**
 * Normalize a GNOME/GTK accelerator string into a canonical form for
 * case- and modifier-order-insensitive conflict comparisons.
 *
 * Returns an empty string for disabled or empty bindings.
 */
export function normalizeAccelerator(accel: unknown): string {
    if (typeof accel !== 'string')
        return '';

    const trimmed = accel.trim();
    if (trimmed === '' || trimmed.toLowerCase() === 'disabled')
        return '';

    const modifiers = new Set<string>();
    let remainder = trimmed;
    const modRegex = /^<([^>]+)>/;
    let match = modRegex.exec(remainder);

    while (match !== null) {
        const rawMod = match[1].trim().toLowerCase();
        const canonical = MODIFIER_ALIASES[rawMod] ?? match[1].trim();
        modifiers.add(canonical);
        remainder = remainder.slice(match[0].length);
        match = modRegex.exec(remainder);
    }

    const keyName = remainder.trim();
    if (keyName === '')
        return '';

    const orderedMods = [...modifiers].sort((a, b) => {
        const idxA = MODIFIER_ORDER.indexOf(a);
        const idxB = MODIFIER_ORDER.indexOf(b);
        if (idxA !== -1 && idxB !== -1)
            return idxA - idxB;
        if (idxA !== -1)
            return -1;
        if (idxB !== -1)
            return 1;
        return a.localeCompare(b);
    });

    const normalizedKey = keyName.length === 1 ? keyName.toLowerCase() : keyName;
    const modPrefix = orderedMods.map(m => `<${m}>`).join('');
    return `${modPrefix}${normalizedKey}`;
}

/**
 * Clean a raw array or single-string binding list, dropping empty and
 * explicit "disabled" entries while preserving original accelerator strings.
 */
export function sanitizeBindings(rawBindings: unknown): string[] {
    const list = Array.isArray(rawBindings) ? rawBindings : [rawBindings];
    const result: string[] = [];

    for (const item of list) {
        if (typeof item !== 'string')
            continue;
        const trimmed = item.trim();
        if (trimmed === '' || trimmed.toLowerCase() === 'disabled')
            continue;
        result.push(trimmed);
    }

    return result;
}

/**
 * Normalize and deduplicate a binding list into a set of canonical accelerators,
 * dropping empty, disabled, and modifier-only entries.
 */
export function toNormalizedSet(bindings: readonly string[] | string): Set<string> {
    const result = new Set<string>();
    for (const binding of sanitizeBindings(bindings)) {
        const normalized = normalizeAccelerator(binding);
        if (normalized)
            result.add(normalized);
    }
    return result;
}

/**
 * Compare two binding lists for equality after normalization. Bindings are
 * treated as order-independent collections of unique accelerators.
 */
export function areBindingsEqual(
    a: readonly string[] | string,
    b: readonly string[] | string
): boolean {
    const setA = toNormalizedSet(a);
    const setB = toNormalizedSet(b);
    if (setA.size !== setB.size)
        return false;
    for (const value of setA) {
        if (!setB.has(value))
            return false;
    }
    return true;
}

/**
 * Convert a kebab-case GSettings key name into a readable fallback title.
 */
export function humanizeKeyName(key: string): string {
    return key
        .split('-')
        .filter(Boolean)
        .map(part => part.charAt(0).toUpperCase() + part.slice(1))
        .join(' ');
}

/**
 * Create a standardized ActionRecord representing one discoverable GNOME
 * keybinding action.
 */
export function createActionRecord({
    schemaId,
    groupId,
    groupTitle,
    key,
    path = null,
    customPaths,
    customName = null,
    title = '',
    description = '',
    bindings = [],
    defaultBindings = [],
    capability = CAPABILITIES.MULTI,
    valueType = 'as',
    command = null,
}: ActionRecordInput): ActionRecord {
    const cleanBindings = sanitizeBindings(bindings);
    const cleanDefaults = sanitizeBindings(defaultBindings);
    const resolvedPaths = capability === CAPABILITIES.CUSTOM_MULTI
        ? (customPaths ? [...customPaths] : (path ? [path] : []))
        : (customPaths ? [...customPaths] : []);
    const primaryPath = path ?? resolvedPaths[0] ?? null;
    const normalizedCustomName = typeof customName === 'string' ? customName.trim() : null;
    const id = primaryPath ? `${schemaId}:${primaryPath}:${key}` : `${schemaId}:${key}`;
    const displayTitle =
        title && title.trim() !== ''
            ? title.trim()
            : normalizedCustomName && normalizedCustomName !== ''
                ? normalizedCustomName
                : humanizeKeyName(key);
    const isModified =
        capability === CAPABILITIES.CUSTOM_MULTI
            ? false
            : !areBindingsEqual(cleanBindings, cleanDefaults);

    return Object.freeze({
        id,
        schemaId,
        groupId,
        groupTitle,
        key,
        path: primaryPath,
        customPaths: Object.freeze(resolvedPaths),
        customName: normalizedCustomName,
        title: displayTitle,
        description: description ? description.trim() : '',
        bindings: Object.freeze(cleanBindings),
        defaultBindings: Object.freeze(cleanDefaults),
        capability,
        valueType,
        command,
        isModified,
    });
}
