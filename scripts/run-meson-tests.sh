#!/usr/bin/env bash

set -euo pipefail

if [[ $# -lt 2 ]]; then
    echo "Usage: $0 <js-build-dir> <tests-dir>" >&2
    exit 2
fi

JS_DIR="$(cd "$1" && pwd)"
TESTS_DIR="$(cd "$2" && pwd)"

TMP_DIR="$(mktemp -d)"
trap 'rm -rf "${TMP_DIR}"' EXIT

ln -s "${JS_DIR}" "${TMP_DIR}/dist"
ln -s "${TESTS_DIR}" "${TMP_DIR}/tests"

status=0
"${GJS:-gjs}" -m "${TMP_DIR}/tests/runTests.js" || status=$?
exit "${status}"
