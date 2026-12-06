project(
    'multibind',
    version: '1.0.0-rc',
    license: 'GPL-3.0-or-later',
    meson_version: '>= 1.0.0',
)

gnome = import('gnome')
i18n = import('i18n')

prefix = get_option('prefix')
datadir = prefix / get_option('datadir')
pkgdatadir = datadir / meson.project_name()
localedir = prefix / get_option('localedir')

tsc_option = get_option('tsc')
if tsc_option != ''
    tsc = find_program(tsc_option, required: true)
else
    tsc = find_program(
        meson.project_source_root() / 'node_modules/.bin/tsc',
        'tsc',
        required: true,
    )
endif

bash = find_program('bash', required: true)
gjs = find_program('gjs', version: '>= 1.80', required: true)
python3 = find_program('python3', required: true)

libadwaita_dep = dependency('libadwaita-1', version: '>= 1.5', required: false)
if not libadwaita_dep.found()
    adw_check = run_command(
        gjs,
        '-c',
        'imports.gi.versions.Adw = "1"; const Adw = imports.gi.Adw; ' +
        'const ok = Adw.get_major_version() > 1 || (Adw.get_major_version() === 1 && Adw.get_minor_version() >= 5); ' +
        'if (!ok) throw new Error("libadwaita >= 1.5 required, found " + Adw.get_major_version() + "." + Adw.get_minor_version());',
        check: false,
    )
    if adw_check.returncode() != 0
        error('libadwaita-1 >= 1.5 is required (install libadwaita-1 >= 1.5 or gir1.2-adw-1). ' + adw_check.stderr().strip())
    endif
endif

bin_conf = configuration_data()
bin_conf.set('PKGDATADIR', pkgdatadir)
bin_conf.set('LOCALEDIR', localedir)

configure_file(
    input: 'bin/multibind.in',
    output: 'multibind',
    configuration: bin_conf,
    install: true,
    install_dir: get_option('bindir'),
    install_mode: 'rwxr-xr-x',
)

ts_sources = files(
    'src/config.ts',
    'src/main.ts',
    'src/mod.d.ts',
    'src/stylesheet.css',
    'src/tsconfig.json',
    'src/core/backupCodec.ts',
    'src/core/conflictDetector.ts',
    'src/core/gsettingsBackend.ts',
    'src/core/keybindingModel.ts',
    'src/core/keybindingService.ts',
    'src/core/schemaCatalog.ts',
    'src/core/shortcutPermission.ts',
    'src/ui/actionRow.ts',
    'src/ui/backupFlow.ts',
    'src/ui/backupImportPreviewDialog.ts',
    'src/ui/compat.ts',
    'src/ui/conflictDialog.ts',
    'src/ui/conflictsPage.ts',
    'src/ui/customCommandDialog.ts',
    'src/ui/i18n.ts',
    'src/ui/overviewPage.ts',
    'src/ui/scrollPreserver.ts',
    'src/ui/shortcutCaptureDialog.ts',
    'src/ui/window.ts',
)

js_target = custom_target(
    'multibind-js',
    output: 'js',
    command: [
        bash,
        meson.project_source_root() / 'scripts/transpile.sh',
        '@OUTPUT@',
    ],
    env: {'TSC': tsc.full_path()},
    depend_files: ts_sources,
    build_by_default: true,
)

meson.add_install_script(
    python3,
    '-c',
    '''
import os
import shutil
import sys

src_dir, pkgdatadir = sys.argv[1], sys.argv[2]
if os.environ.get('MESON_INSTALL_DRY_RUN'):
    sys.exit(0)

destdir = os.environ.get('DESTDIR', '')
dst_dir = os.path.join(destdir, pkgdatadir.lstrip('/')) if destdir else pkgdatadir
if os.path.exists(dst_dir):
    shutil.rmtree(dst_dir)
os.makedirs(dst_dir, mode=0o755, exist_ok=True)
shutil.copytree(src_dir, dst_dir, dirs_exist_ok=True)
for root, dirs, files in os.walk(dst_dir):
    os.chmod(root, 0o755)
    for d in dirs:
        os.chmod(os.path.join(root, d), 0o755)
    for f in files:
        os.chmod(os.path.join(root, f), 0o644)
''',
    meson.current_build_dir() / 'js',
    pkgdatadir,
)

subdir('data')
subdir('po')

test(
    'unit-tests',
    bash,
    args: [
        meson.project_source_root() / 'scripts/run-meson-tests.sh',
        meson.current_build_dir() / 'js',
        meson.project_source_root() / 'tests',
    ],
    env: {'GJS': gjs.full_path()},
    depends: js_target,
)

gnome.post_install(
    glib_compile_schemas: true,
    gtk_update_icon_cache: true,
    update_desktop_database: true,
)
