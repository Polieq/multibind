import Adw from 'gi://Adw?version=1';
import Gdk from 'gi://Gdk?version=4.0';
import Gio from 'gi://Gio?version=2.0';
import GLib from 'gi://GLib?version=2.0';
import Gtk from 'gi://Gtk?version=4.0';
import {
    LocaleCategory,
    bindtextdomain,
    gettext as _,
    setlocale,
    textdomain,
} from 'gettext';
import system from 'system';

import {APP_ID, APP_NAME, APP_URL, APP_VERSION} from './config.js';
import {createMainWindow} from './ui/window.js';

function loadApplicationStylesheet(): void {
    const modulePath = Gio.File.new_for_uri(import.meta.url).get_path();
    if (!modulePath)
        return;

    const moduleDir = GLib.path_get_dirname(modulePath);
    const cssPath = GLib.build_filenamev([moduleDir, 'stylesheet.css']);
    if (!GLib.file_test(cssPath, GLib.FileTest.IS_REGULAR))
        return;

    const display = Gdk.Display.get_default();
    if (!display)
        return;

    const provider = new Gtk.CssProvider();
    provider.load_from_path(cssPath);
    Gtk.StyleContext.add_provider_for_display(
        display,
        provider,
        Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION
    );
}

/**
 * Standalone GJS ESM entrypoint initializing gettext, registering application
 * actions, and running the Adw.Application lifecycle.
 */
export async function main(argv: string[]): Promise<number> {
    setlocale(LocaleCategory.ALL, '');
    const localedir = GLib.getenv('MULTIBIND_LOCALEDIR') || '/usr/share/locale';
    bindtextdomain('multibind', localedir);
    textdomain('multibind');

    const app = new Adw.Application({
        application_id: APP_ID,
        flags: Gio.ApplicationFlags.DEFAULT_FLAGS,
    });

    let mainWindow: any = null;

    app.connect('startup', () => {
        loadApplicationStylesheet();

        const quitAction = new Gio.SimpleAction({name: 'quit'});
        quitAction.connect('activate', () => {
            if (mainWindow) {
                while (typeof mainWindow.get_visible_dialog === 'function') {
                    const visibleDialog = mainWindow.get_visible_dialog();
                    if (!visibleDialog)
                        break;
                    if (typeof visibleDialog.force_close === 'function')
                        visibleDialog.force_close();
                    else if (typeof visibleDialog.close === 'function')
                        visibleDialog.close();
                    if (mainWindow.get_visible_dialog() === visibleDialog)
                        break;
                }
                mainWindow.close();
            } else {
                app.quit();
            }
        });
        app.add_action(quitAction);
        app.set_accels_for_action('app.quit', ['<Primary>q']);

        const aboutAction = new Gio.SimpleAction({name: 'about'});
        aboutAction.connect('activate', () => {
            const parent = app.get_active_window() ?? mainWindow;
            const about = new Adw.AboutDialog({
                application_name: APP_NAME,
                application_icon: APP_ID,
                version: APP_VERSION,
                developer_name: 'Polieq',
                website: APP_URL,
                issue_url: `${APP_URL}/issues`,
                license_type: Gtk.License.GPL_3_0,
                comments: _(
                    'Inspect and manage multiple alternative keyboard shortcuts for GNOME actions and custom commands.'
                ),
            });
            about.present(parent);
        });
        app.add_action(aboutAction);
    });

    app.connect('activate', () => {
        if (!mainWindow) {
            mainWindow = createMainWindow(app);
            mainWindow.connect('destroy', () => {
                mainWindow = null;
            });
        }
        mainWindow.present();
    });

    return await app.runAsync(argv);
}

const argv0 = system.programPath ?? system.programInvocationName ?? 'multibind';
const exitCode = await main([argv0, ...system.programArgs]);
system.exit(exitCode);
