desktop_file = i18n.merge_file(
    input: 'io.github.polieq.MultiBind.desktop.in',
    output: 'io.github.polieq.MultiBind.desktop',
    type: 'desktop',
    po_dir: '../po',
    install: true,
    install_dir: get_option('datadir') / 'applications',
)

desktop_utils = find_program('desktop-file-validate', required: false)
if desktop_utils.found()
    test('Validate desktop file', desktop_utils, args: [desktop_file])
endif

metainfo_file = i18n.merge_file(
    input: 'io.github.polieq.MultiBind.metainfo.xml.in',
    output: 'io.github.polieq.MultiBind.metainfo.xml',
    po_dir: '../po',
    install: true,
    install_dir: get_option('datadir') / 'metainfo',
)

appstreamcli = find_program('appstreamcli', required: false)
if appstreamcli.found()
    test(
        'Validate metainfo file',
        appstreamcli,
        args: ['validate', '--no-net', '--explain', metainfo_file],
    )
endif

install_data(
    'io.github.polieq.MultiBind.gschema.xml',
    install_dir: get_option('datadir') / 'glib-2.0/schemas',
)

compile_schemas = find_program('glib-compile-schemas', required: false)
if compile_schemas.found()
    test(
        'Validate schema file',
        compile_schemas,
        args: ['--strict', '--dry-run', meson.current_source_dir()],
    )
endif

gnome.compile_schemas(
    build_by_default: true,
    depend_files: files('io.github.polieq.MultiBind.gschema.xml'),
)

install_data(
    'icons/hicolor/scalable/apps/io.github.polieq.MultiBind.svg',
    install_dir: get_option('datadir') / 'icons/hicolor/scalable/apps',
)

install_data(
    'icons/hicolor/symbolic/apps/io.github.polieq.MultiBind-symbolic.svg',
    install_dir: get_option('datadir') / 'icons/hicolor/symbolic/apps',
)
