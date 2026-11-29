#!/bin/bash
# Makes AppIcon.icns from icon.svg: make-icon.sh <out.icns>
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
swiftc -O "$HERE/render.swift" -o "$TMP/render"
"$TMP/render" "$HERE/icon.svg" "$TMP/AppIcon.iconset"
iconutil -c icns "$TMP/AppIcon.iconset" -o "$1"
