#!/usr/bin/env bash

# ==============================================================================
# MultiBind TypeScript Build Script
# ------------------------------------------------------------------------------
# Transpiles TypeScript sources under src/ into a standalone JS output directory
# without dirtying src/build/, alongside src/stylesheet.css.
# ==============================================================================

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
SRC_DIR="${ROOT_DIR}/src"

RAW_OUT_DIR="${1:-dist}"
if [[ "${RAW_OUT_DIR}" = /* ]]; then
    OUT_DIR="${RAW_OUT_DIR}"
else
    OUT_DIR="$(pwd)/${RAW_OUT_DIR}"
fi

info() { echo -e "\033[0;32m[INFO]\033[0m $*"; }
error() { echo -e "\033[0;31m[ERROR]\033[0m $*" >&2; exit 1; }

if [[ -n "${TSC:-}" ]]; then
    TSC_BIN="${TSC}"
elif [[ -x "${ROOT_DIR}/node_modules/.bin/tsc" ]]; then
    TSC_BIN="${ROOT_DIR}/node_modules/.bin/tsc"
elif command -v tsc >/dev/null 2>&1; then
    TSC_BIN="$(command -v tsc)"
else
    error "TypeScript compiler (tsc) not found. Install it via 'npm install' or globally."
fi

TMP_BUILD_DIR="$(mktemp -d)"
trap 'rm -rf "${TMP_BUILD_DIR}"' EXIT

info "Compiling TypeScript..."
if ! "${TSC_BIN}" --project "${SRC_DIR}" --outDir "${TMP_BUILD_DIR}"; then
    error "TypeScript compilation failed."
fi

rm -rf "${OUT_DIR}"
mkdir -p "${OUT_DIR}"

cp -r "${TMP_BUILD_DIR}/." "${OUT_DIR}/"

if [[ ! -f "${SRC_DIR}/stylesheet.css" ]]; then
    error "Missing stylesheet: ${SRC_DIR}/stylesheet.css"
fi
cp "${SRC_DIR}/stylesheet.css" "${OUT_DIR}/"

info "Build complete: output in '${OUT_DIR}'."
