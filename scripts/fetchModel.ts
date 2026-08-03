// Downloads the MediaPipe pose landmarker model both extractors need.
//
// The file is 9MB and gitignored, so a fresh clone has never been able to
// extract anything - `docs/ARCHITECTURE.md` and STATE.md both carried
// "nothing can extract poses" as a standing blocker purely because this step
// lived in someone's shell history instead of in the repo.
//
// One copy on disk, at the path scripts/extract.html already hardcodes, so
// the browser harness and extractor/extract_poses.py cannot drift onto
// different weights while #12 is in progress.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const MODEL_URL =
  'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_full/float16/1/pose_landmarker_full.task';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const MODEL_DIR = path.join(HERE, 'models');
const MODEL_PATH = path.join(MODEL_DIR, 'pose_landmarker_full.task');

async function main() {
  if (fs.existsSync(MODEL_PATH)) {
    const sizeMb = (fs.statSync(MODEL_PATH).size / 1e6).toFixed(1);
    console.log(`already present: ${MODEL_PATH} (${sizeMb}MB)`);
    return;
  }

  fs.mkdirSync(MODEL_DIR, { recursive: true });
  console.log(`downloading ${MODEL_URL}`);

  const response = await fetch(MODEL_URL);
  if (!response.ok) {
    throw new Error(`fetch-model: ${response.status} ${response.statusText} from ${MODEL_URL}`);
  }

  // Write to a temp path and rename, so an interrupted download can never
  // leave a truncated .task file behind - MediaPipe's failure on a partial
  // model is not obviously a "your file is broken" message.
  const tempPath = `${MODEL_PATH}.partial`;
  fs.writeFileSync(tempPath, Buffer.from(await response.arrayBuffer()));
  fs.renameSync(tempPath, MODEL_PATH);

  const sizeMb = (fs.statSync(MODEL_PATH).size / 1e6).toFixed(1);
  console.log(`wrote ${MODEL_PATH} (${sizeMb}MB)`);
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
