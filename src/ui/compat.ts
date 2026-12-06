import Adw from 'gi://Adw?version=1';
import GLib from 'gi://GLib?version=2.0';
import Gtk from 'gi://Gtk?version=4.0';

export interface CompatDeps {
    Adw?: any;
    Gtk?: any;
    GLib?: any;
}

export interface ShortcutLabelOptions {
    accelerator: string;
    disabledText?: string;
    valign?: any;
    halign?: any;
    marginTop?: number;
    marginBottom?: number;
}

export interface BannerOptions {
    title: string;
    revealed?: boolean;
}

export interface WrapBoxOptions {
    childSpacing?: number;
    lineSpacing?: number;
    valign?: any;
    marginTop?: number;
    marginBottom?: number;
}

/**
 * Return true when the active libadwaita version supports `Adw.Banner:use-markup`
 * (introduced in libadwaita 1.7). On libadwaita 1.5–1.6, `Adw.Banner` always
 * parses its title as Pango markup.
 */
export function supportsBannerUseMarkup(bannerProto?: any): boolean {
    const proto = arguments.length > 0 ? bannerProto : Adw.Banner?.prototype;
    return Boolean(proto && typeof proto.set_use_markup === 'function');
}

function escapeBannerTitle(title: string, glib: any): string {
    return glib.markup_escape_text(title ?? '', -1);
}

/**
 * Create a shortcut label widget compatible with GNOME 46+ (GTK >= 4.14,
 * libadwaita >= 1.5). Prefers `Adw.ShortcutLabel` (libadwaita 1.8+), falls
 * back to `Gtk.ShortcutLabel`, and finally `Gtk.Label`.
 */
export function createShortcutLabel(
    options: ShortcutLabelOptions,
    deps: CompatDeps = {}
): any {
    const adw = deps.Adw ?? Adw;
    const gtk = deps.Gtk ?? Gtk;

    const props: Record<string, any> = {
        accelerator: options.accelerator,
    };
    if (options.disabledText !== undefined)
        props.disabled_text = options.disabledText;
    if (options.valign !== undefined)
        props.valign = options.valign;
    if (options.halign !== undefined)
        props.halign = options.halign;
    if (options.marginTop !== undefined)
        props.margin_top = options.marginTop;
    if (options.marginBottom !== undefined)
        props.margin_bottom = options.marginBottom;

    if (typeof adw.ShortcutLabel === 'function')
        return new adw.ShortcutLabel(props);

    if (typeof gtk.ShortcutLabel === 'function')
        return new gtk.ShortcutLabel(props);

    const fallbackProps: Record<string, any> = {
        label: options.accelerator || options.disabledText || '',
    };
    if (options.valign !== undefined)
        fallbackProps.valign = options.valign;
    if (options.halign !== undefined)
        fallbackProps.halign = options.halign;
    if (options.marginTop !== undefined)
        fallbackProps.margin_top = options.marginTop;
    if (options.marginBottom !== undefined)
        fallbackProps.margin_bottom = options.marginBottom;

    const fallbackLabel = new gtk.Label(fallbackProps);
    const disabledText = options.disabledText ?? '';
    fallbackLabel.set_accelerator = (nextAccelerator: string): void => {
        fallbackLabel.set_label(nextAccelerator || disabledText);
    };
    return fallbackLabel;
}

/**
 * Create an `Adw.Banner` displaying plain text safely across libadwaita 1.5+.
 */
export function createBanner(
    options: BannerOptions,
    deps: CompatDeps = {}
): any {
    const adw = deps.Adw ?? Adw;
    const glib = deps.GLib ?? GLib;
    const useMarkupSupported = supportsBannerUseMarkup(adw.Banner?.prototype);

    const props: Record<string, any> = {
        title: useMarkupSupported
            ? options.title
            : escapeBannerTitle(options.title, glib),
    };
    if (options.revealed !== undefined)
        props.revealed = options.revealed;
    if (useMarkupSupported)
        props.use_markup = false;

    return new adw.Banner(props);
}

/**
 * Update an `Adw.Banner`'s title as plain text across libadwaita 1.5+.
 */
export function setBannerTitle(
    banner: any,
    title: string,
    deps: CompatDeps = {}
): void {
    const adw = deps.Adw ?? Adw;
    const glib = deps.GLib ?? GLib;
    const useMarkupSupported = supportsBannerUseMarkup(adw.Banner?.prototype);

    banner.set_title(
        useMarkupSupported ? title : escapeBannerTitle(title, glib)
    );
}

/**
 * Create an `Adw.WrapBox` (libadwaita 1.7+) or fall back to a horizontal
 * `Gtk.Box` on libadwaita 1.5–1.6.
 */
export function createWrapBox(
    options: WrapBoxOptions = {},
    deps: CompatDeps = {}
): any {
    const adw = deps.Adw ?? Adw;
    const gtk = deps.Gtk ?? Gtk;

    if (typeof adw.WrapBox === 'function') {
        const props: Record<string, any> = {};
        if (options.childSpacing !== undefined)
            props.child_spacing = options.childSpacing;
        if (options.lineSpacing !== undefined)
            props.line_spacing = options.lineSpacing;
        if (options.valign !== undefined)
            props.valign = options.valign;
        if (options.marginTop !== undefined)
            props.margin_top = options.marginTop;
        if (options.marginBottom !== undefined)
            props.margin_bottom = options.marginBottom;
        return new adw.WrapBox(props);
    }

    const props: Record<string, any> = {
        orientation: gtk.Orientation.HORIZONTAL,
    };
    if (options.childSpacing !== undefined)
        props.spacing = options.childSpacing;
    if (options.valign !== undefined)
        props.valign = options.valign;
    if (options.marginTop !== undefined)
        props.margin_top = options.marginTop;
    if (options.marginBottom !== undefined)
        props.margin_bottom = options.marginBottom;
    return new gtk.Box(props);
}
