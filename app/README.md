# Shazam for Skills app

The Expo app keeps the existing two-screen flow: Record (camera, library,
preview, analysis and upload), then Sessions (processing, comparisons and
history). Its sports-studio interface uses a bright canvas, navy typography,
blue controls and the existing yellow skeleton annotations.

On Record, **Flip camera** switches between the front and back cameras before
filming. It is disabled during recording or without camera permission, and
retaking a clip keeps the selected camera. Framing guidance asks for the body
parts involved in the movement, including hands, rather than requiring a
full-body shot. This copy change does not add new analysis models or skills.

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

The demo reads the existing backend. It does not seed data, substitute
fixtures, or generate sample feedback. Missing frames remain visibly missing;
existing `[stub]` records remain labeled by their stored feedback. Loading
failures offer retries rather than appearing as an empty history.

Web supports reviewing existing sessions and selecting/previewing local clips.
New pose extraction still requires the existing iOS development build and the
worker processes documented in the root README. The web native-module stub
cannot analyze a new clip. This redesign adds no native dependencies and does
not change the analysis, landmark submission, still upload, or coaching logic.
For a phone, use the existing device setup and a reachable local-network API
address; `localhost` refers to the phone itself.

## Test this worktree on an iPhone

Use the installed Shazam development build, with the Mac and phone on the same
Wi-Fi. These ports are separate from the browser demo above.

```sh
# Terminal 1, repository root
API_PORT=8789 API_HOST=0.0.0.0 npm start --workspace api

# Terminal 2, repository root (skip if an appropriate worker already runs)
npm run mocap-worker --workspace workers

# Terminal 3, repository root (skip if an appropriate worker already runs)
npm run coach-worker --workspace workers

# Terminal 4, from app/
EXPO_PUBLIC_API_URL="http://$(ipconfig getifaddr en0):8789" npx expo start --dev-client --host lan --port 8084 --clear
```

Scan the terminal's QR code with the iPhone Camera and open the Shazam
**development build**. Expo Go cannot load this project's native extractor.
If Wi-Fi is not `en0`, substitute the Mac's Wi-Fi address from System Settings
in `EXPO_PUBLIC_API_URL`. Allow the development build Local Network access.
For an isolated checkout, confirm the terminal's path is this checkout before
starting each command. Existing backend environment configuration is required.

## UI structure

- `theme.ts` defines color, typography, spacing and responsive layout tokens.
  The yellow `telestrator` token remains aligned with rendered skeletons.
- `StudioHeader` provides Record / Sessions navigation. Returning to Record
  dismisses to the existing screen, preserving a pending preview. The camera
  is released when Record loses focus.
- Capture uses a compact phone layout and a wider two-column studio layout.
  Recording/analysis retain safe-area spacing when navigation is hidden.
- `AttemptComparisonCard` keeps progressive results, uncropped frame pairs,
  metrics, coaching, drills and progress notes. Reference ranges retain the
  server's values; “In range” / “Focus here” supplement color.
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

Browser review covered the desktop layout and 375/320-pixel phone layouts,
real basketball/golf history, skill selection, filtering and review modals.
Native iPhone capture, safe-area rendering and on-device extraction require
verification on a development build; browser emulation is not that proof.
