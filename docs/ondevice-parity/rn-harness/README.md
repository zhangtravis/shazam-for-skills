# RN/Expo bridge harness — isolates what React Native itself contributes

Full write-up and verdict: `/ondevice-parity-findings.md` at the repo root, "React Native bridge"
section. **Result: zero divergence** - bit-for-bit identical to `../swift-harness`'s own numbers
on all 8 real clips, every metric, every laterality call.

## What this is

The exact same `PoseExtractionHarness.swift`/`ExtractionOutput.swift` from `../swift-harness/`
(copied unchanged into `modules/pose-parity-module/ios/` - if you edit one, copy the change to the
other, or question why they need to differ), wrapped in a real Expo Native Module and called from
JS (`App.tsx`) instead of from a plain Swift app. The point is isolating whatever the RN bridge
layer (JSI, autolinking, Expo Modules API, Metro bundling) contributes on top of already-measured
pure-native numbers - not a different MediaPipe integration.

## Setup, if you need to rebuild this

```
npm install
npx expo prebuild -p ios
```

Copy the 8 real clips + `pose_landmarker_full.task` into `assets/videos/` and `assets/model/`
(see their own directories - same source files as `../swift-harness/Resources/README.md`
describes). Re-run `npx expo prebuild -p ios` after adding them so Metro picks them up.

**Build in Release, not Debug** - see "Gotchas" below for why. From `ios/`:
```
xcodebuild -workspace ios/rnharness.xcworkspace -scheme rnharness -configuration Release \
  -sdk iphonesimulator -destination 'platform=iOS Simulator,id=<your simulator UDID>' build
```
Then `xcrun simctl install`/`launch` as usual (see `../swift-harness/README.md`'s equivalent
section) - it auto-runs on launch and writes 8 `*.rn.landmarks.json` files to the app's Documents
directory.

## Gotchas hit building this (in order)

1. **The Expo SDK this scaffolds by default (57, react-native 0.86.2) needs a newer Swift
   toolchain (6.2) than Xcode 16.2 ships (6.0)** - `xcodebuild` fails deep inside a
   `[CP-User] Build ExpoModulesJSI xcframework` script with `package 'apple' is using Swift
   tools version 6.2.0 but the installed version is 6.0.0`. Not a code bug - fixed by pinning to
   **Expo SDK 54** (`expo@~54.0.0`, let `npx expo install --fix` resolve the matching
   `react-native`/`react`/`@types/react` versions) instead of chasing a newer Xcode.
2. **`expo-file-system`'s default export in SDK 54 replaced the string-based API
   (`writeAsStringAsync`, `documentDirectory`) with a new File/Directory-object API** - the old
   surface throws at runtime now, not just deprecation-warns. Import from
   **`expo-file-system/legacy`** instead (see `App.tsx`).
3. **A Debug build needs a live Metro connection, and `expo run:ios`'s own device-activation step
   (`osascript` telling Simulator.app to come to the foreground) can fail in a
   non-interactive/scripted environment** even though the actual build+install already succeeded
   - don't mistake that failure for a build failure. The bigger problem underneath: without a
   real Metro handshake, the Debug build falls back to RN's hardcoded default
   `localhost:8081` for its JS bundle regardless of `--port`, `RCT_METRO_PORT`, or manually
   sending the dev-client deep link (`exp+<slug>://expo-development-client/?url=...`) via
   `simctl openurl` - none of those reliably retarget an already-installed Debug build in this
   flow. **Fixed by building `-configuration Release` instead**, which embeds the JS bundle at
   build time and needs no Metro connection at runtime at all - also a better match for this
   harness's own "run once, deterministically, no dev-loop needed" purpose anyway.
4. **Metro's default port (8081) and several nearby ones (8082, 8083, 8090) were already in use
   by other concurrent work on this machine** (this repo's own `app/` dev server, the archived
   `../shazam` repo, etc.) - picked an unlikely port (8123) for this project's own Metro instead
   of assuming a default was free. (This stopped mattering once the Release-build fix above
   removed the runtime Metro dependency entirely, but worth knowing if you go back to Debug for
   actual RN development on this harness.)
