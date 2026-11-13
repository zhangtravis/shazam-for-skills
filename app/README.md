# Skill Issue app

The Expo app keeps the existing two-screen flow: Record (camera, library,
preview, analysis and upload), then Sessions (processing, comparisons and
history). Capture fills the first page with the camera, a white shutter and
floating controls. Recorded and library-picked clips stay on that same surface
for preview, analysis, upload and retry. Retake and Upload & process replace the
shutter controls; processing status stays in the bottom area. Sessions retains
the sports-studio layout and yellow skeleton annotations.

Status-bar text uses `expo-status-bar`: light throughout Record, dark in
Sessions. Avoid native-stack `statusBarStyle` options: existing iOS builds
disable `UIViewControllerBasedStatusBarAppearance`, so those options trigger a
native assertion. This JavaScript fix needs a development-client reload, not a
native rebuild. The capture override unmounts on blur so Sessions keeps dark text.

On Record, **Flip camera** switches between the front and back cameras before
filming. It is disabled during recording or without camera permission, and
retaking a clip keeps the selected camera. Framing guidance asks for the body
parts involved in the movement, including hands, rather than requiring a
full-body shot. This copy change does not add new analysis models or skills.

## Server-tracking capture flow

Task 12 changes Record's processing entry point to prepare the video, classify
four stills at 20/40/60/80% of its duration, create an attempt, upload the full
video through the API's signed URL, submit tracking, and poll for analysis.
Record shows byte-based Uploading progress and Tracking your swing. The API's
phase-frame timestamps and image landmarks drive the existing clean stills,
skeleton pass, pending callout inputs, and replay index.

Videos above a 1920-pixel long edge or 45 mebibytes (MiB) are exported through AVFoundation
to a 1080p MP4. A prepared file above the 50 MiB bucket cap is rejected with a
trim instruction. Exports stay in the app's Documents/upload-clips directory
for local replay. Classification, still extraction and replay use the exact
uploaded file, including its orientation and timeline. Its duration is probed
again after export. A missing already-uploaded local copy shows a specific recovery instruction,
clears the stale checkpoint and returns to capture. Selecting or recording the
clip again starts a fresh attempt so its local and remote bytes match.

Exported copies are cleaned up (`lib/exportedClips.ts`; originals and library
files are never deleted). An export is kept while its clip can still be
retried, deleted on Retake or when a different clip replaces it, and once
tracked only the latest export stays for replay (`saveReplay` removes older
ones). A 502 from submit-video means the tracker refused the job and the
server marked the attempt failed (R20), so the next tap makes a new attempt;
network errors keep the attempt because the server handles a repeat submit.

The per-clip in-memory checkpoint retains preparation, skill, attempt identity,
and successful upload/submission steps through manual retry. Terminal invalid
or failed tracking clears the attempt identity and upload/submission flags.
The next retry creates and uploads a fresh attempt. Tracking timeout permits a
six-minute grace window after the API's ten-minute timeout, allowing a tracker
job with a fifteen-minute limit to finish. Total local polling is bounded at
twenty minutes. A screen reload starts a fresh checkpoint.

This path requires a newly built native development client with `probeVideo`
and `exportForUpload`. Older clients show the app-update instruction. The
legacy on-device extractor remains available for Task 13's deferred cutover.
Deployment waits for rebuilt reference bands. Phone capture, hosted tracking,
and screenshot proof remain outstanding until Travis runs the committed build.

Local verification uses `npm test --workspace app` and
`npx tsc --noEmit -p app/tsconfig.json`. The Swift suite compiles the actual
upload helper, probes a generated real clip, checks missing-video and invalid-cap
errors, and exports landscape and rotated portrait clips. It requires macOS,
Swift, FFmpeg, and access to the Mac video encoder. A restricted shell may need
`CLANG_MODULE_CACHE_PATH=/tmp/task12-clang SWIFT_MODULECACHE_PATH=/tmp/task12-swift`
and an unsandboxed test run for AVFoundation.

## Name and mark

The app is **Skill Issue** (`name` in `app.config.js`). The icon is a measured limb,
the reference limb it should have matched, and the joint they pivot on; the gap
between limb and joint makes the pair read as an exclamation mark. `StudioHeader`
redraws the same geometry at 34 px beside the `skill issue` wordmark, and
`components/studio.test.tsx` asserts the two names stay equal.

Sources, variants, the regeneration command and the Apple guidance behind each
decision are in [`assets/icon/README.md`](assets/icon/README.md).

The rename changed the display name only. `slug`, `scheme`, `bundleIdentifier` and
the Android `package` are unchanged on purpose — they are the app's identity to
Expo Application Services (EAS), the App Store and every installed build.

## Run the UI demo

From the repository root, with dependencies installed and the existing
`scripts/.env` configured as described in the [root README](../README.md):

```sh
# Terminal 1: an isolated Application Programming Interface (API) server
API_PORT=8788 API_HOST=127.0.0.1 npm start --workspace api

# Terminal 2: the Expo web app
EXPO_PUBLIC_API_URL=http://localhost:8788 npm run web --workspace app -- --port 8083
```

Open <http://localhost:8083>. Choose **Sessions**, filter the history or open
an attempt to inspect its frames, measurements, coaching and drills. Both
servers run from this checkout, so these ports can coexist with another
agent's development servers. If the ports are occupied, change the API port
and its matching `EXPO_PUBLIC_API_URL`, or the Expo `--port`.

Local API URLs remain unauthenticated by default. A hosted Supabase Edge
Function URL ending in `.supabase.co/functions/v1/api` automatically uses an
anonymous account issued by the API. Set `EXPO_PUBLIC_API_AUTH=anonymous` to
enable the same flow for another hosted URL. The app keeps the access token in
memory and stores only its refresh token and expiry: iOS and Android use Expo
SecureStore, while web uses per-tab `sessionStorage`. An invalid or corrupt
saved session is surfaced as an error rather than silently creating a new
identity and losing access to earlier attempts.

The demo reads the existing backend. It does not seed data, substitute
fixtures, or generate sample feedback. Missing frames remain visibly missing;
existing `[stub]` records remain labeled by their stored feedback. Loading
failures offer retries rather than appearing as an empty history.

Web supports reviewing existing sessions and selecting/previewing local clips.
New pose extraction still requires the iOS development build - the web
native-module stub cannot analyze a new clip, and it cannot draw an overlay
either. The redesign adds no native dependencies and does not change the
analysis, landmark submission, still upload, or coaching logic. For a phone,
use the device setup below and a reachable local-network API address;
`localhost` refers to the phone itself.

## Test on an iPhone

**Against the hosted API** (the usual case): from `app/`, run `npm run phone`. It
serves the JavaScript under the Mac's Bonjour name instead of its IP address, so on
the phone you enter `http://<LocalHostName>.local:8081` once (`scutil --get
LocalHostName` prints the name) and then pick it from **Recently opened** every time
after, even when the router gives the Mac a new IP. `EXPO_PUBLIC_API_URL` comes from
`app/.env`.

**Against a local API**, use the Shazam development build with the Mac and phone on
the same Wi-Fi. These ports are separate from the browser demo above.

```sh
# Terminal 1, repository root
API_PORT=8789 API_HOST=0.0.0.0 npm start --workspace api

# Terminal 2, repository root (skip if one already runs)
npm run coach-worker --workspace workers

# Terminal 3, from app/
EXPO_PUBLIC_API_URL="http://$(ipconfig getifaddr en0):8789" npx expo start --dev-client --host lan --port 8084 --clear
```

`coach-worker` is the only worker there is. Extraction and both overlay passes
run on the phone (ADR 0018), and `mocapWorker` is deleted - a `mocap-worker`
command will just fail.

Scan the terminal's QR code with the iPhone Camera and open the Shazam
**development build**. Expo Go cannot load this project's native extractor.

**"Unable to resolve module ../../App from .../node_modules/expo/AppEntry.js"**
means `expo start` ran from the wrong directory - the monorepo root instead of
`app/`. This repo is npm workspaces, so `expo` itself lives in the ROOT
`node_modules/` (hoisted), and Metro only reads `app/package.json`'s
`"main": "expo-router/entry"` override and `app/metro.config.js`'s workspace
`watchFolders` setup when it's actually started from inside `app/`. Started
from the root instead, Metro silently falls back to Expo's own generic default
entry, which looks for a root-level `App.js` - this project doesn't have one
(it uses Expo Router's file-based `app/app/` routing instead), so it 404s on
every extension it tries. Not a code bug, and not fixed by editing anything -
`cd app` (or re-run via `npm run ios --workspace app`, `npm run web --workspace
app`, etc., which `cd` for you) and start again. Kill the stale Metro process
first if one is still running from the wrong directory; a new one that finds
the right `package.json` on top of it will not help.
If Wi-Fi is not `en0`, substitute the Mac's Wi-Fi address from System Settings
in `EXPO_PUBLIC_API_URL`. Allow the development build Local Network access.
Existing backend environment configuration is required.

## Ship to TestFlight

`eas.json`'s `production` profile targets the hosted API. Its `env` block sets
`EXPO_PUBLIC_API_URL` and `EXPO_PUBLIC_API_AUTH` because EAS builds on its own
servers from committed code, and `.env` is gitignored. Without the block, a
TestFlight build throws `EXPO_PUBLIC_API_URL is not set` on launch. Development
builds don't need it: Metro on the laptop reads `.env`.

`appVersionSource` is `remote` because `app.config.js` is dynamic, and EAS cannot
write an incremented `buildNumber` back into it. EAS tracks the build number and
`autoIncrement` bumps it for every build, which App Store Connect requires.

```sh
# from app/, after committing
eas build --profile production --platform ios --auto-submit
```

App Store Connect processes the upload, then the build appears under TestFlight,
where internal testers install it through the TestFlight app.

External testing (a public link) also needs Beta App Review and a Privacy Policy
URL. The published policy's URL, and where the code keeps each of its promises,
are in [`docs/PRIVACY.md`](../docs/PRIVACY.md).

## UI structure

- `theme.ts` defines color, typography, spacing and responsive layout tokens.
  The yellow `telestrator` token remains aligned with rendered skeletons -
  which the phone now draws itself, so the token has to match
  `pipeline/src/overlay.ts`'s plan and `OverlayRenderer.swift`, not a server.
- `StudioHeader` provides Record / Sessions navigation. Returning to Record
  dismisses to the existing screen, preserving a pending preview. The camera
  is released when Record loses focus.
- Capture uses an edge-to-edge camera on phone and wide screens. Skill selection,
  Sessions and framing tips float above it; Library, an 84-point shutter and Flip
  sit at the bottom. Controls respect safe areas; status-bar text is light during
  capture, preview and processing. Framing tips open a dismissible, scrollable modal.
  Preview uses the same screen shell with a bounded, uncropped video surface;
  there is no separate studio page after recording or picking a clip.
- Processing shows byte-based Uploading progress, followed by Tracking your swing.
  Preparation and tracking display status without inventing a percentage.
  Final still uploads report the fraction of rendered phases uploaded.
- Camera controls reuse navy `#12243E` and white `#FFFFFF` (15.6:1 contrast);
  a dark scrim protects lower controls over bright footage. System text scales
  normally; help adds no animation or blur dependency.
- **Comparison-first results (2026-09-21, approved on `codex/results-ui-brainstorm`, integrated into main on 2026-09-22).**
  `AttemptComparisonCard` leads with `ComparisonHero`: paired athlete/reference photos,
  each person's own pose, a circle on the coach-selected joint, and the actual phase cue.
  Phase selection controls the images, cue and deeper measurements together.
  The shared `bodyFrame` crop keeps both bodies at a comparable scale; `comparisonPose`
  applies that same transform to confidence-filtered landmarks.
  **Show pose** is available when both clean companion images and pose data are present.
  Older annotated images are labelled explicitly because their pose cannot be hidden.
  Tap either photo to enlarge it; small phones use two rows of phase tabs.
- **Explore breakdown** reveals only the selected phase's explanation and measurements,
  plus the overall coaching, progress note, drills and optional local video replay.
  `NextRepCard` keeps the trend and record button. First-screen coaching/action prose
  has a 26-word test budget, excluding image labels, phase tabs and controls.
  `ReplayHero` and its ghost geometry remain available as prior implementation code;
  the default results card uses `ComparisonHero` and `LocalReplay`.
- Clean stills use `cleanFramePath` in the existing storage bucket. Frame endpoints add
  clean signed URLs and per-joint visibility only with `comparison=1`; legacy responses
  stay compatible. The application programming interface (API) signs fresh reference URLs,
  and app frame caches expire after five minutes. See the root README for preview commands
  and rollout notes.

- `MetricRow` names the side of a miss in body terms ("Straighter arm", from
  the skill's `directions`) instead of "Focus here", and draws a band track -
  reference range, mean tick, your dot - so a degree metric shows direction
  and distance without a number. Ratios and seconds still show the value.
- `ProgressPanel` (Sessions, below the latest rep) shows each metric's last
  10 reps as dots (filled = in range), the in-range count, how the latest
  moved ("Back in range", "Closer", "Slipped out") and the practice streak.
  Built from the history list already loaded; no request of its own.
- Arriving from an upload, the 40pt hero shrinks to one line so the result
  starts on the first screen. Dates read "Today at 11:26 PM".
- `AttemptReview` loads the opened attempt's own skill content, independently
  of the history filter. Thumbnails use the earliest detected phase, and
  display labels are derived from skill/phase names without a sport list.

## Verification

```sh
npm test --workspace app
npx tsc --noEmit -p app/tsconfig.json
npm test --workspace pipeline
npm run check-state --workspace scripts
```

The UI tests use React Native Web and Testing Library in jsdom; native camera,
video, extraction and network boundaries are mocked only in tests. They cover
navigation, camera focus cleanup, library/preview/upload flows, clip limits,
load failures and retries, multiple skills, progressive comparisons and drills.
Keep screen tests in `test/`, outside Expo Router's `app/` route directory.

Earlier browser review covered the desktop layout and 375/320-pixel phone layouts,
real basketball/golf history, skill selection, filtering and review modals.
Native iPhone capture, safe-area rendering and the server-tracking flow require
verification on a development build; browser emulation is not that proof.

The unified capture/preview flow passed 144 app tests, app TypeScript checking
and 244 pipeline tests. Browser inspection with a real basketball reference
confirmed the full-screen preview and caught/fixed intrinsic video overflow.
Processing and upload failure/retry are covered by screen tests. Native capture,
320px phones, large text and safe areas still need device verification.
