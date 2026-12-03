// GNOME Shell & GJS ESM Module Declarations

declare class TextEncoder {
    encode(input?: string): Uint8Array;
}

declare class TextDecoder {
    constructor(label?: string);
    decode(input?: Uint8Array): string;
}

declare module 'gi://Gio?version=2.0' {
    const Gio: any;
    export default Gio;
}

declare module 'gi://GLib?version=2.0' {
    const GLib: any;
    export default GLib;
}

declare module 'gi://Gdk?version=4.0' {
    const Gdk: any;
    export default Gdk;
}

declare module 'gi://Gtk?version=4.0' {
    const Gtk: any;
    export default Gtk;
}

declare module 'gi://Adw?version=1' {
    const Adw: any;
    export default Adw;
}

declare module 'gi://St' {
    const St: any;
    export default St;
}

declare module 'resource:///org/gnome/shell/ui/main.js' {
    export const panel: any;
    export function notify(title: string, msg: string): void;
}

declare module 'resource:///org/gnome/shell/ui/panelMenu.js' {
    export class Button {
        constructor(menuAlignment: number, nameText: string, dontCreateMenu?: boolean);
        menu: any;
        add_child(child: any): void;
        connect(signal: string, callback: (...args: any[]) => any): number;
        destroy(): void;
    }
}

declare module 'resource:///org/gnome/shell/ui/popupMenu.js' {
    export class PopupMenuItem {
        constructor(text: string, params?: Record<string, unknown>);
        label: {text: string};
        connect(signal: string, callback: (...args: any[]) => any): number;
        disconnect(id: number): void;
        destroy(): void;
    }

    export class PopupSeparatorMenuItem {
        constructor(text?: string);
        destroy(): void;
    }
}

declare module 'resource:///org/gnome/shell/extensions/extension.js' {
    export function gettext(msg: string): string;

    export class Extension {
        uuid: string;
        path: string;
        getSettings(schema?: string): any;
        gettext(msg: string): string;
        openPreferences(): void;
    }
}

declare module 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js' {
    export function gettext(msg: string): string;

    export class ExtensionPreferences {
        uuid: string;
        path: string;
        getSettings(schema?: string): any;
        gettext(msg: string): string;
    }
}
