import {CAPABILITIES, type Capability} from './keybindingModel.js';

export type CatalogEntryKind = 'fixed' | 'relocatable-custom';

export interface SchemaCatalogEntry {
    readonly groupId: string;
    readonly title: string;
    readonly description: string;
    readonly schemaId: string;
    readonly kind: CatalogEntryKind;
    readonly defaultCapability: Capability;
    readonly expectedTypes?: readonly string[];
    readonly excludeKeys?: readonly string[];
    readonly includeKeys?: readonly string[];
    readonly staticKeySuffix?: string;
    readonly parentSchemaId?: string;
    readonly parentListKey?: string;
}

/**
 * Declarative catalog of GNOME 46+ GSettings schemas containing keyboard shortcuts.
 */
export const SCHEMA_CATALOG: readonly SchemaCatalogEntry[] = Object.freeze([
    Object.freeze({
        groupId: 'wm',
        title: 'Window Management',
        description: 'Window switching, movement, tiling, and workspace shortcuts',
        schemaId: 'org.gnome.desktop.wm.keybindings',
        kind: 'fixed' as const,
        expectedTypes: Object.freeze(['as']),
        defaultCapability: CAPABILITIES.MULTI,
        excludeKeys: Object.freeze([]),
    }),
    Object.freeze({
        groupId: 'mutter',
        title: 'Mutter Compositor',
        description: 'Monitor switching, tiling, and input capture shortcuts',
        schemaId: 'org.gnome.mutter.keybindings',
        kind: 'fixed' as const,
        expectedTypes: Object.freeze(['as']),
        defaultCapability: CAPABILITIES.MULTI,
        excludeKeys: Object.freeze([]),
    }),
    Object.freeze({
        groupId: 'mutter-wayland',
        title: 'Wayland Sessions',
        description: 'Virtual terminal switching and shortcut restoration on Wayland',
        schemaId: 'org.gnome.mutter.wayland.keybindings',
        kind: 'fixed' as const,
        expectedTypes: Object.freeze(['as']),
        defaultCapability: CAPABILITIES.MULTI,
        excludeKeys: Object.freeze([]),
    }),
    Object.freeze({
        groupId: 'shell',
        title: 'GNOME Shell',
        description: 'Overview, launcher, notifications, and screenshot shortcuts',
        schemaId: 'org.gnome.shell.keybindings',
        kind: 'fixed' as const,
        expectedTypes: Object.freeze(['as']),
        defaultCapability: CAPABILITIES.MULTI,
        excludeKeys: Object.freeze([]),
    }),
    Object.freeze({
        groupId: 'media-keys',
        title: 'Media & System Keys',
        description: 'Audio, brightness, launchers, and accessibility shortcuts',
        schemaId: 'org.gnome.settings-daemon.plugins.media-keys',
        kind: 'fixed' as const,
        expectedTypes: Object.freeze(['as']),
        defaultCapability: CAPABILITIES.MULTI,
        excludeKeys: Object.freeze(['custom-keybindings']),
        staticKeySuffix: '-static',
    }),
    Object.freeze({
        groupId: 'mutter-single',
        title: 'Mutter Single-Key Bindings',
        description: 'Single-string Mutter keys that do not support multiple bindings',
        schemaId: 'org.gnome.mutter',
        kind: 'fixed' as const,
        includeKeys: Object.freeze(['overlay-key', 'locate-pointer-key']),
        expectedTypes: Object.freeze(['s']),
        defaultCapability: CAPABILITIES.SINGLE,
        excludeKeys: Object.freeze([]),
    }),
    Object.freeze({
        groupId: 'custom',
        title: 'Custom Shortcuts',
        description: 'User-defined shell commands (supports multiple shortcuts via grouped GNOME entries)',
        schemaId: 'org.gnome.settings-daemon.plugins.media-keys.custom-keybinding',
        parentSchemaId: 'org.gnome.settings-daemon.plugins.media-keys',
        parentListKey: 'custom-keybindings',
        kind: 'relocatable-custom' as const,
        defaultCapability: CAPABILITIES.CUSTOM_MULTI,
    }),
]);
