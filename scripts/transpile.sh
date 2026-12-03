#!/usr/bin/env bash

# ==============================================================================
# MultiBind Extension Build Script
# ------------------------------------------------------------------------------
# Transpiles TypeScript sources under src/ and prepares dist/ for packaging
# with `gnome-extensions pack`.
# ==============================================================================

set -euo pipefail

SRC_DIR="src"
BUILD_DIR="${SRC_DIR}/build"
DIST_DIR="dist"

ASSETS=(
    "README.md"
    "metadata.json"
)

ASSET_DIRS=(
    "schemas"
)

info() { echo -e "\033[0;32m[INFO]\033[0m $*"; }
warn() { echo -e "\033[0;33m[WARN]\033[0m $*"; }
error() { echo -e "\033[0;31m[ERROR]\033[0m $*" >&2; exit 1; }

info "Starting TypeScript build..."

if [[ -x "./node_modules/.bin/tsc" ]]; then
    TSC="./node_modules/.bin/tsc"
elif command -v tsc >/dev/null 2>&1; then
    TSC="tsc"
elif command -v npx >/dev/null 2>&1; then
    warn "tsc not found. Falling back to 'npx -p typescript tsc'..."
    TSC="npx -p typescript tsc"
else
    error "TypeScript compiler (tsc) not found. Install it via 'npm install' or globally."
fi

info "Cleaning previous build artifacts..."
rm -rf "${DIST_DIR}" "${BUILD_DIR}"
mkdir -p "${DIST_DIR}"

info "Compiling TypeScript..."
if ! $TSC --project "${SRC_DIR}"; then
    error "TypeScript compilation failed."
fi

info "Copying assets to ${DIST_DIR}/..."
for file in "${ASSETS[@]}"; do
    if [[ -f "${file}" ]]; then
        cp "${file}" "${DIST_DIR}/"
    else
        warn "Asset file '${file}' not found."
    fi
done

for dir in "${ASSET_DIRS[@]}"; do
    if [[ -d "${dir}" ]]; then
        cp -r "${dir}" "${DIST_DIR}/"
    else
        warn "Asset directory '${dir}' not found."
    fi
done

cp "${SRC_DIR}"/*.css "${DIST_DIR}/" 2>/dev/null || warn "No stylesheets found in ${SRC_DIR}."

if [[ -d "${BUILD_DIR}" ]]; then
    cp -r "${BUILD_DIR}"/* "${DIST_DIR}/"
    rm -rf "${BUILD_DIR}"
    rm -f "${DIST_DIR}/schemas/gschemas.compiled"
else
    error "Build output directory '${BUILD_DIR}' not found."
fi

info "Build complete: output in '${DIST_DIR}/'."
