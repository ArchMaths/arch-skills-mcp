#!/bin/bash
# Builds "SVG to Arch.app", a self-contained macOS app around src/svg2arch.js.
#
#   macos/build.sh [arm64|x64]...      default: the machine's architecture
#
# The app bundles everything the converter needs, so it runs on a Mac with nothing installed:
#   Contents/Resources/node/            the official Node.js runtime (nodejs.org, checksum-verified)
#   Contents/Resources/chromium/        Playwright's Chromium headless shell, matching node_modules/playwright-core
#   Contents/Resources/arch/            Arch (index.html, arch-assets/, gamma/), src/ and the runtime packages
# Downloads are cached in macos/.build/cache. Output: macos/.build/<arch>/SVG to Arch.app and
# macos/.build/SVG-to-Arch-<version>-<arch>.zip. The app is ad-hoc signed (no Developer ID).
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
REPO="$(cd "$HERE/.." && pwd)"
APP_NAME="SVG to Arch"
EXE_NAME="SVGToArch"
BUNDLE_ID="com.archmaths.svg-to-arch"
APP_VERSION="1.0.0"
BUILD_NUMBER="1"
MIN_MACOS="14.0"
NODE_VERSION="26.13.1"   # Node.js LTS
OUT="$HERE/.build"
CACHE="$OUT/cache"

ARCHS=("$@")
if [ ${#ARCHS[@]} -eq 0 ]; then
    case "$(uname -m)" in arm64) ARCHS=(arm64) ;; *) ARCHS=(x64) ;; esac
fi

step() { printf '\n==> %s\n' "$*"; }
mkdir -p "$CACHE"

# Runtime packages: svg2arch needs playwright-core (to drive Chromium) and clipper-lib (polygon clipping).
if [ ! -d "$REPO/node_modules/playwright-core" ] || [ ! -d "$REPO/node_modules/clipper-lib" ]; then
    step "Installing npm packages"
    (cd "$REPO" && npm ci)
fi
PW_VERSION="$(node -p "require('$REPO/node_modules/playwright-core/package.json').version")"

fetch_node() {   # $1 = arm64|x64 -> prints the extracted folder
    local arch=$1 name="node-v$NODE_VERSION-darwin-$1"
    local dir="$CACHE/$name"
    if [ ! -x "$dir/bin/node" ]; then
        local tgz="$CACHE/$name.tar.gz"
        local url="https://nodejs.org/dist/v$NODE_VERSION"
        curl -fsSL -o "$CACHE/SHASUMS256-$NODE_VERSION.txt" "$url/SHASUMS256.txt"
        curl -fSL --progress-bar -o "$tgz" "$url/$name.tar.gz"
        (cd "$CACHE" && grep " $name.tar.gz\$" "SHASUMS256-$NODE_VERSION.txt" | shasum -a 256 -c - >&2)
        tar -xzf "$tgz" -C "$CACHE"
        rm "$tgz"
    fi
    echo "$dir"
}

fetch_chromium() {   # $1 = arm64|x64 -> prints the folder holding chrome-headless-shell
    local arch=$1 platform
    [ "$arch" = arm64 ] && platform=mac15-arm64 || platform=mac15
    local browsers="$CACHE/ms-playwright-$arch"
    PLAYWRIGHT_BROWSERS_PATH="$browsers" PLAYWRIGHT_HOST_PLATFORM_OVERRIDE="$platform" \
        node "$REPO/node_modules/playwright-core/cli.js" install chromium-headless-shell >&2
    local exe
    exe="$(ls -d "$browsers"/chromium_headless_shell-*/chrome-headless-shell-mac-*/chrome-headless-shell | sort -V | tail -1)"
    dirname "$exe"
}

build_one() {
    local arch=$1 target
    [ "$arch" = arm64 ] && target="arm64-apple-macos$MIN_MACOS" || target="x86_64-apple-macos$MIN_MACOS"
    local app="$OUT/$arch/$APP_NAME.app"
    local res="$app/Contents/Resources"

    step "[$arch] Node.js $NODE_VERSION"
    local node_dir; node_dir="$(fetch_node "$arch")"
    step "[$arch] Chromium headless shell for Playwright $PW_VERSION"
    local chromium_dir; chromium_dir="$(fetch_chromium "$arch")"

    step "[$arch] Assembling $app"
    rm -rf "$app"
    mkdir -p "$app/Contents/MacOS" "$res/node/bin" "$res/arch/node_modules"

    swiftc -O -parse-as-library -target "$target" -module-name "$EXE_NAME" \
        "$HERE"/Sources/*.swift -o "$app/Contents/MacOS/$EXE_NAME"

    sed -e "s/__APP_NAME__/$APP_NAME/g" -e "s/__EXE_NAME__/$EXE_NAME/g" -e "s/__BUNDLE_ID__/$BUNDLE_ID/g" \
        -e "s/__VERSION__/$APP_VERSION/g" -e "s/__BUILD__/$BUILD_NUMBER/g" -e "s/__MIN_MACOS__/$MIN_MACOS/g" \
        "$HERE/Info.plist" > "$app/Contents/Info.plist"
    printf 'APPL????' > "$app/Contents/PkgInfo"
    [ -f "$OUT/AppIcon.icns" ] || "$HERE/icon/make-icon.sh" "$OUT/AppIcon.icns"
    cp "$OUT/AppIcon.icns" "$res/AppIcon.icns"

    cp "$node_dir/bin/node" "$res/node/bin/node"
    cp "$node_dir/LICENSE" "$res/node/LICENSE"
    cp -R "$chromium_dir" "$res/chromium"

    cp "$REPO/index.html" "$REPO/package.json" "$res/arch/"
    cp -R "$REPO/arch-assets" "$REPO/gamma" "$REPO/src" "$res/arch/"
    cp -R "$REPO/node_modules/playwright-core" "$REPO/node_modules/clipper-lib" "$res/arch/node_modules/"
    find "$app" -name .DS_Store -delete

    step "[$arch] Smoke test: converting examples/svg/badge.svg with the bundled runtime"
    local tmp; tmp="$(mktemp -d)"
    ARCH_BROWSER_PATH="$res/chromium/chrome-headless-shell" "$res/node/bin/node" "$res/arch/src/svg2arch.js" \
        "$REPO/examples/svg/badge.svg" -o "$tmp/badge.txt" >/dev/null 2>"$tmp/err" \
        || { cat "$tmp/err"; echo "Smoke test failed" >&2; exit 1; }
    test -s "$tmp/badge.txt"
    rm -rf "$tmp"

    step "[$arch] Signing (ad-hoc)"
    # Node and Chromium keep their own signatures; the app seals them as resources.
    codesign --force --sign - --timestamp=none "$app"
    codesign --verify --strict "$app"

    local zip="$OUT/SVG-to-Arch-$APP_VERSION-$arch.zip"
    rm -f "$zip"
    (cd "$OUT/$arch" && ditto -c -k --sequesterRsrc --keepParent "$APP_NAME.app" "$zip")
    step "[$arch] Done: $zip ($(du -h "$zip" | cut -f1); app $(du -sh "$app" | cut -f1))"
}

for arch in "${ARCHS[@]}"; do
    case "$arch" in arm64|x64) build_one "$arch" ;; *) echo "Unknown architecture $arch (use arm64 or x64)" >&2; exit 2 ;; esac
done
