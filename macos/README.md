# SVG to Arch for macOS

A Mac app that turns SVG drawings into Arch save files (`.txt`). Drop SVG files or folders on the window (or on the Dock icon). Each file goes through the same `src/svg2arch.js` converter as the command line, is built and checked by reopening it in the real Arch engine, and is saved beside the SVG or in a folder you pick. The window shows the SVG next to Arch's rendering, with statistics and any warnings.

Options: fill with polygons (Arch 2.0.09+), inequalities (2.0.05+) or flat regions (older builds), curve tolerance, gradient bands, precision, seams, axes, also saving the `.arch` scene script, and a time limit. Existing files are never replaced: a numbered name (`drawing 2.txt`) is used instead.

## Install

Download `SVG-to-Arch-<version>-arm64.zip` from the releases (Apple silicon; `-x64` for Intel Macs; macOS 14 or later), unzip it and move **SVG to Arch** to Applications. The app is not notarized, so the first time: open it, then System Settings › Privacy & Security › **Open Anyway**. Or run `xattr -dr com.apple.quarantine "/Applications/SVG to Arch.app"`.

The app needs nothing else installed: it bundles Node.js and Playwright's Chromium headless shell (hence ~370 MB).

## Build

```
macos/build.sh            # arm64 (or: macos/build.sh x64)
```

Needs Xcode's Swift toolchain and Node.js. Downloads Node.js (checksum-verified) and the Chromium build matching `node_modules/playwright-core` into `macos/.build/cache`, assembles `macos/.build/<arch>/SVG to Arch.app`, converts `examples/svg/badge.svg` with it as a smoke test, signs it ad hoc and zips it.
