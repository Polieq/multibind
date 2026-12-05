// GJS ESM Module Declarations

declare class TextEncoder {
    encode(input?: string): Uint8Array;
}

declare class TextDecoder {
    constructor(label?: string);
    decode(input?: Uint8Array): string;
}

interface ImportMeta {
    readonly url: string;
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

declare module 'gi://Pango?version=1.0' {
    const Pango: any;
    export default Pango;
}

declare module 'gettext' {
    export const LocaleCategory: {
        readonly ALL: number;
    };
    export function setlocale(category: number, locale: string): string | null;
    export function bindtextdomain(domainName: string, dirName: string): string;
    export function textdomain(domainName?: string): string;
    export function gettext(msgId: string): string;
    export function ngettext(singular: string, plural: string, n: number): string;
}

declare module 'system' {
    export function exit(code: number): never;
    export const programArgs: string[];
    export const programInvocationName: string;
    export const programPath: string | null;
    const system: {
        exit(code: number): never;
        programArgs: string[];
        programInvocationName: string;
        programPath: string | null;
    };
    export default system;
}
