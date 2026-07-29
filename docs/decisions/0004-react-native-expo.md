# 0004. React Native + Expo for the app, with development builds only

**Date:** 2026-07-29
**Status:** Accepted
**Deciders:** Travis

## Context

[0001](0001-server-side-pose-extraction.md) made the app a thin client: authenticate, record,
upload, subscribe, render. No on-device ML, no WebView, no custom native modules.

Going native is normally justified by deep platform capability, native ML runtimes, or custom
camera pipelines. Server-side extraction deleted every one of those requirements, so the
framework choice is low-stakes by construction.

Separately, **Expo Go is not usable for this project**, which needs recording somewhere durable:

- Expo Go for SDK 55 sat unapproved in Apple's App Store review from roughly January 2026 to at
  least May 2026, with Expo unable to give a timeline
  ([changelog](https://expo.dev/changelog/expo-go-and-app-store-may-2026)).
- The previous build already ran SDK 57 and already required development builds.
- Expo Go cannot include custom native modules and cannot test native configuration at all.
  The previous build proved this concretely: removing the microphone permission required a fresh
  development build, because native permission strings bake at prebuild time.

## Decision

React Native with Expo. **EAS development builds only. Expo Go is not part of the workflow.**

Register both humans' devices and produce one development build per device during Phase 0b, so
device setup is not discovered midway through app work. Resolve the previous build's
`owner` / `appleTeamId` mismatch at the same time.

## Consequences

**Good**

- One language across app, API, workers, and pipeline. Generated API types are directly
  consumable by the client, which is what makes contract-drift-as-a-CI-failure actually work.
- The team has already paid the learning cost: EAS builds, dev clients, config plugins,
  permission blocking, Apple team IDs.
- `@supabase/supabase-js` is the best-supported Supabase client, and Realtime is first-class in
  it. Result delivery depends on Realtime.
- `expo-camera` and `expo-video` already handled recording and playback in the previous build.
  Neither was ever the problem.

**Bad**

- Development builds mean each device needs a build before it can run anything. That is a real
  setup step, and adding a teammate's new device means a rebuild or resign.
- Rebuilds are required whenever native config changes: a new native module, permission,
  entitlement, or config plugin.
- React Native carries upgrade friction that a native app does not.

**Mitigating the development-build cost:** day-to-day iteration is unchanged. A development
build still loads JavaScript from Metro with hot reload, exactly like Expo Go. Only *native*
changes need a rebuild, and because the app is a thin client its native surface is small and
stable (camera, video, auth). After initial setup, rebuilds should be rare.

If an Expo-Go-like experience is ever wanted, `eas go` builds your own Expo Go through your
Apple Developer account and distributes it via TestFlight.

## Alternatives considered

**Flutter.** Dart is a third language in the stack, with no type sharing with the API and no
existing code. Its genuine strengths, rendering consistency and custom-painted UI, buy nothing
for five screens.

**Swift + Kotlin.** Two codebases, two languages, roughly double the app work for two part-time
people, justified only by native capability that [0001](0001-server-side-pose-extraction.md)
specifically removed. *Swift alone* is defensible for iOS-forever, and `supabase-swift` exists,
but it forfeits type sharing and means rebuilding everything if Android ever arrives.

## Revisit if

Pose extraction ever moves back on-device. Native becomes seriously attractive again in that
case, and this decision should be reopened rather than defended.
