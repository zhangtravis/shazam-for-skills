// EAS Build lifecycle hook (wired via package.json's "eas-build-pre-install"
// - see https://docs.expo.dev/build-reference/npm-hooks/). Runs with the
// project directory (app/) as cwd, before `npm install` / `expo prebuild` /
// `pod install`.
//
// modules/pose-extractor/ios/Resources/*.task is gitignored (9MB binary,
// same reason scripts/models/pose_landmarker_full.task is - see this repo's
// root README). EAS Build uploads the project as a tarball that respects
// .gitignore, so a real cloud build never received the model file at all -
// CocoaPods' resource-bundling step had nothing to bundle, and
// PoseExtractorModule.bundledModelPath() correctly returned null at
// runtime. Confirmed live: an installed EAS dev-client build hit exactly
// this. This hook exists to make a cloud build behave the same as a local
// one, where the module's own README already says to copy this file in by
// hand before building.
//
// Same MODEL_URL as scripts/fetchModel.ts - one canonical source, so a
// cloud-built app and a locally-built one can never end up running two
// different model releases against each other.
const fs = require('node:fs');
const path = require('node:path');

const MODEL_URL =
  'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_full/float16/1/pose_landmarker_full.task';

const DEST_PATH = path.join(__dirname, '..', 'modules', 'pose-extractor', 'ios', 'Resources', 'pose_landmarker_full.task');
// Reused if already present from a local `npm run fetch-model --workspace scripts`
// run in this same monorepo checkout - avoids a redundant 9MB download.
const CACHED_PATH = path.join(__dirname, '..', '..', 'scripts', 'models', 'pose_landmarker_full.task');

async function main() {
  if (fs.existsSync(DEST_PATH)) {
    console.log(`[stage-pose-model] already staged: ${DEST_PATH}`);
    return;
  }

  if (fs.existsSync(CACHED_PATH)) {
    console.log(`[stage-pose-model] copying cached model from ${CACHED_PATH}`);
    fs.copyFileSync(CACHED_PATH, DEST_PATH);
    return;
  }

  console.log(`[stage-pose-model] downloading ${MODEL_URL}`);
  const response = await fetch(MODEL_URL);
  if (!response.ok) {
    throw new Error(`stage-pose-model: ${response.status} ${response.statusText} from ${MODEL_URL}`);
  }
  // Write to a temp path and rename, so an interrupted download can never
  // leave a truncated .task file for pod install to bundle - same
  // reasoning as scripts/fetchModel.ts's identical pattern.
  const tempPath = `${DEST_PATH}.partial`;
  fs.writeFileSync(tempPath, Buffer.from(await response.arrayBuffer()));
  fs.renameSync(tempPath, DEST_PATH);
  console.log(`[stage-pose-model] wrote ${DEST_PATH}`);
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
