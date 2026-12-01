# The terminal engine (libghostty-vt)

`Vendor/GhosttyVT.xcframework` is **libghostty-vt 1.0** — MIT, © Ghostty
contributors (`Vendor/GhosttyVT-LICENSE.txt`) — the C library that parses a
terminal byte stream and owns the grid, modes and scrollback. The attach tier
feeds it what the daemon's polled attach delivers and renders the result.

## Why vendored

XcodeGen needs the slices on disk at build time, and SwiftPM only fetches
remote binary targets by URL + checksum. The framework is a
`.binaryTarget(path:)`, which is SwiftPM's own local-binary mechanism — no
CocoaPods, Carthage or loose `.a` in a linker flag. Rebuild it from a Ghostty
checkout (Zig 0.16+, Xcode selected for `xcodebuild`):

    cd ~/Projects/ghostty
    DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer \
      zig build -Doptimize=ReleaseFast -Demit-lib-vt -Demit-xcframework
    cp -R zig-out/lib/ghostty-vt.xcframework \
      packages/happy-ios/Vendor/GhosttyVT.xcframework

Ghostty's own xcframework builds **aarch64 only** for the iOS slices; a
universal simulator slice needs the x86_64 half by hand, then the framework
is recreated so its plist lists both architectures:

    zig build -Dtarget=x86_64-ios-simulator -Doptimize=ReleaseFast -Demit-lib-vt
    lipo -create <framework>/ios-arm64_x86_64-simulator/libghostty-vt-fat.a \
      zig-out/lib/libghostty-vt.a -output /tmp/sim-fat.a
    xcodebuild -create-xcframework \
      -library <macos>.a -headers <macos>/Headers \
      -library <ios>.a -headers <ios>/Headers \
      -library /tmp/sim-fat.a -headers <sim>/Headers \
      -output GhosttyVT.xcframework

Slices: `ios-arm64`, `ios-arm64_x86_64-simulator` and `macos-arm64_x86_64`
(the Mac slice lets the engine's tests run on a Mac). The Clang
module's name is **`GhosttyVt`** (from the framework's modulemap), while the
SwiftPM target is `GhosttyVT` — import the module, depend on the target.

## The wrapper

`Sources/HappyTerminalEngine/TerminalEngine.swift`: create at a cell size,
`write(_:)` the core's bytes, `plainText()` for the screen as text. Calls are
serialised on a private queue; the C library is not thread-safe per terminal.
Linux has no slice, so the target compiles to nothing there.
