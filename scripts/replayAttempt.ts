// Replays the app's attempt upload for one real clip against a live API, the
// way the phone does it, and writes a picture of the results card.
//
//   npx tsx replayAttempt.ts --api <baseUrl> --skill <skillId> \
//     --video <clip.mp4> --landmarks <landmarks.json> [--out <dir>]
//
// Why it exists. The phone path (app/app/index.tsx `uploadAndProcess`) is the
// only one that exercises everything a user actually gets - the served skill
// definition, the app-side gates, submit-extraction, the server re-deriving
// the analysis, coaching, and the reference stills beside the athlete's own -
// and it needs a physical iPhone. `hostedAcceptance.ts` proves the routes
// work with a fixture and a 1x1 still; it cannot tell whether a tennis clip
// gets the RIGHT comparison. This does the phone's steps from a laptop:
//
//   1. GET the skill content and the reference band, as the app does.
//   2. The app-side checks: pipeline compatibility, then `analyzeAttempt` with
//      the served definition. An invalid clip stops here, like on the phone.
//   3. POST /v1/attempts and submit-extraction with the landmarks.
//   4. Render each phase's still from the video with the shared overlay plan
//      (renderAnnotatedFrame.ts, the node-canvas twin of OverlayRenderer.swift)
//      and PUT it to the signed upload URL.
//   5. Poll until coaching lands, then download the athlete's and the
//      reference's stills and tile them phase by phase with the diff.
//
// Landmarks come from `iosExtraction.ts` (the same Swift extractor the phone
// runs), so the analysis input matches a real upload. What this does NOT
// cover: the camera, the native progress bar, and pass 2's callout stills.
//
// MUTATES the target: it creates an anonymous account and one attempt, and
// runs one real coaching call.
import fs from 'node:fs';
import path from 'node:path';
import { createCanvas, loadImage } from 'canvas';
import {
  analyzeAttempt, findUnsupportedSkillFeatures,
  type FrameLandmarks, type LateralityConfig, type SkillDefinition, type ToleranceProfile,
} from 'pipeline';
import { renderAnnotatedFrame } from './renderAnnotatedFrame';

type AnalysisDefinition = Pick<SkillDefinition, 'frameSignals' | 'phases' | 'metrics' | 'validity'>;
interface SkillContent { id: string; phaseOrder: string[]; laterality: LateralityConfig; definition: AnalysisDefinition }
interface AttemptView {
  attemptId: string;
  status: string | null;
  error: unknown;
  extraction: { phases: Record<string, number>; side: string | null } | null;
  diffs: Record<string, { phase: string; userValue: number; referenceRange: [number, number]; inBand: boolean }> | null;
  coachOutput: { source?: string; overallFeedback?: string; perPhaseFeedback?: Record<string, unknown> } | null;
  stillUrls: Record<string, string | null> | null;
  reference: { stillUrls: Record<string, string | null> | null } | null;
}

export interface ReplayResult {
  stage: 'app_rejected' | 'server_rejected' | 'complete' | 'error';
  message: string | null;
  localPhases: Record<string, number> | null;
  serverPhases: Record<string, number> | null;
  diffs: AttemptView['diffs'];
  coachSource: string | null;
  sheetPath: string | null;
}

const POLL_TIMEOUT_MS = 240_000;
const POLL_INTERVAL_MS = 3_000;
const STILL_WIDTH = 480;

function flag(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i === -1 ? undefined : process.argv[i + 1];
}

async function callApi(baseUrl: string, route: string, init: RequestInit & { token?: string } = {}): Promise<{ status: number; body: any }> {
  const { token, ...rest } = init;
  const headers: Record<string, string> = {};
  if (token) headers.authorization = `Bearer ${token}`;
  if (rest.body !== undefined) headers['content-type'] = 'application/json';
  const response = await fetch(`${baseUrl}${route}`, { ...rest, headers });
  const text = await response.text();
  try {
    return { status: response.status, body: JSON.parse(text) };
  } catch {
    return { status: response.status, body: text };
  }
}

async function expectOk(label: string, call: Promise<{ status: number; body: any }>): Promise<any> {
  const { status, body } = await call;
  if (status >= 300) throw new Error(`${label} -> ${status}: ${JSON.stringify(body).slice(0, 400)}`);
  return body;
}

async function renderAndUploadStills(
  video: string, frames: FrameLandmarks[], phases: Record<string, number>, side: string,
  uploadUrls: Record<string, string>, outDir: string,
): Promise<void> {
  await Promise.all(Object.entries(uploadUrls).map(async ([phase, url]) => {
    const frameIndex = phases[phase];
    const image = frameIndex === undefined ? undefined : frames[frameIndex]?.image;
    if (frameIndex === undefined || !image) throw new Error(`no local landmarks for phase "${phase}" - the server minted a URL the app could not fill`);
    const outPath = path.join(outDir, `you-${phase}.jpg`);
    await renderAnnotatedFrame({
      // By frame index, never by a time: the landmark array's index and the
      // video's decode order are the same frames, so ffmpeg's select=eq(n,N)
      // returns exactly the frame these landmarks were measured on. Seeking
      // by a derived time is what drew the skeleton up to two frames off the
      // athlete (see stillSeekMs in pipeline/src/renderable.ts for the
      // phone's equivalent, which has no frame-exact seek available).
      source: { kind: 'fromVideo', videoPath: video, frameIndex },
      imageLandmarks: image as Array<[number, number, number, number]>,
      side: side as 'left' | 'right',
      priorityJoint: null,
      outPath,
    });
    const put = await fetch(url, { method: 'PUT', body: new Uint8Array(fs.readFileSync(outPath)), headers: { 'content-type': 'image/jpeg' } });
    if (put.status >= 300) throw new Error(`still upload for ${phase} -> ${put.status}`);
  }));
}

async function pollUntilCoached(baseUrl: string, attemptId: string, token: string | undefined): Promise<AttemptView> {
  const deadline = Date.now() + POLL_TIMEOUT_MS;
  for (;;) {
    const view = await expectOk('poll attempt', callApi(baseUrl, `/v1/attempts/${attemptId}`, { token })) as AttemptView;
    if (view.status === 'invalid' || view.status === 'error') return view;
    if (view.status === 'complete' && view.coachOutput) return view;
    if (Date.now() > deadline) throw new Error(`attempt ${attemptId} still "${view.status}" after ${POLL_TIMEOUT_MS}ms`);
    await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
  }
}

/** One row per phase: athlete still, reference still, and the diff lines. */
async function writeComparisonSheet(view: AttemptView, phaseOrder: string[], outPath: string): Promise<string> {
  const load = async (url: string | null | undefined) => {
    if (!url) return null;
    const response = await fetch(url);
    return response.ok ? loadImage(Buffer.from(await response.arrayBuffer())) : null;
  };
  const rowHeight = 300;
  const canvas = createCanvas(STILL_WIDTH * 2 + 360, rowHeight * phaseOrder.length);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#111';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  for (const [row, phase] of phaseOrder.entries()) {
    const y = row * rowHeight;
    for (const [col, url] of [view.stillUrls?.[phase], view.reference?.stillUrls?.[phase]].entries()) {
      const image = await load(url);
      if (!image) continue;
      const scale = Math.min(STILL_WIDTH / image.width, (rowHeight - 24) / image.height);
      ctx.drawImage(image, col * STILL_WIDTH, y + 24, image.width * scale, image.height * scale);
    }
    ctx.fillStyle = '#ff0';
    ctx.font = 'bold 18px Arial';
    ctx.fillText(`${phase}  you f${view.extraction?.phases[phase]}  |  coach`, 6, y + 18);
    ctx.fillStyle = '#fff';
    ctx.font = '15px Arial';
    const lines = Object.entries(view.diffs ?? {}).filter(([, d]) => d.phase === phase)
      .map(([name, d]) => `${name}: ${d.userValue.toFixed(2)} [${d.referenceRange.map((v) => v.toFixed(2)).join(', ')}] ${d.inBand ? 'in band' : 'OUT'}`);
    lines.forEach((line, i) => ctx.fillText(line, STILL_WIDTH * 2 + 8, y + 48 + i * 20));
  }
  fs.writeFileSync(outPath, canvas.toBuffer('image/jpeg', { quality: 0.85 }));
  return outPath;
}

export async function replayAttempt(options: { api: string; skill: string; video: string; landmarks: FrameLandmarks[]; outDir: string }): Promise<ReplayResult> {
  const { api, skill, video, landmarks, outDir } = options;
  fs.mkdirSync(outDir, { recursive: true });
  // The hosted API issues anonymous sessions; the local dev API has no auth
  // at all (there is no auth yet on purpose - CLAUDE.md § Stack facts), and
  // answers 404 here. Both are real targets for this tool.
  const session = await callApi(api, '/v1/auth/anonymous', { method: 'POST', body: '{}' });
  if (session.status >= 300 && session.status !== 404) throw new Error(`anonymous session -> ${session.status}: ${JSON.stringify(session.body)}`);
  const token = session.status === 200 ? (session.body.access_token as string) : undefined;

  const content = await expectOk('skill content', callApi(api, `/v1/skills/${skill}/content`, { token })) as SkillContent;
  const band = await expectOk('reference band', callApi(api, `/v1/reference-band?skill=${skill}`, { token })) as { metrics: ToleranceProfile };

  const unsupported = findUnsupportedSkillFeatures(content.definition, content.laterality);
  if (unsupported.length > 0) throw new Error(`this pipeline cannot analyze the served ${skill}: ${unsupported.join('; ')}`);
  const local = analyzeAttempt(landmarks, band.metrics, content.laterality, content.definition);
  const empty = { serverPhases: null, diffs: null, coachSource: null, sheetPath: null };
  if (!local.valid) return { stage: 'app_rejected', message: local.validity.message, localPhases: null, ...empty };

  const created = await expectOk('create attempt', callApi(api, '/v1/attempts', { method: 'POST', token, body: JSON.stringify({ skill, extension: 'mp4' }) }));
  const attemptId = created.attemptId as string;
  const submitted = await expectOk('submit extraction', callApi(api, `/v1/attempts/${attemptId}/submit-extraction`, {
    method: 'POST', token, body: JSON.stringify({ skill, landmarks }),
  }));
  if (!submitted.stillUploadUrls) {
    return { stage: 'server_rejected', message: submitted.validity?.message ?? JSON.stringify(submitted), localPhases: local.phases, ...empty };
  }

  await renderAndUploadStills(video, landmarks, local.phases, local.side, submitted.stillUploadUrls, outDir);
  const view = await pollUntilCoached(api, attemptId, token);
  fs.writeFileSync(path.join(outDir, 'attempt-view.json'), JSON.stringify(view, null, 2));
  if (view.status !== 'complete') {
    return { stage: 'error', message: JSON.stringify(view.error), localPhases: local.phases, serverPhases: view.extraction?.phases ?? null, diffs: view.diffs, coachSource: null, sheetPath: null };
  }
  const sheetPath = await writeComparisonSheet(view, content.phaseOrder, path.join(outDir, 'comparison.jpg'));
  return {
    stage: 'complete', message: view.coachOutput?.overallFeedback ?? null, localPhases: local.phases,
    serverPhases: view.extraction?.phases ?? null, diffs: view.diffs, coachSource: view.coachOutput?.source ?? null, sheetPath,
  };
}

async function main(): Promise<void> {
  const api = flag('api');
  const skill = flag('skill');
  const video = flag('video');
  const landmarksPath = flag('landmarks');
  if (!api || !skill || !video || !landmarksPath) {
    throw new Error('usage: replayAttempt.ts --api <baseUrl> --skill <skillId> --video <clip.mp4> --landmarks <landmarks.json> [--out <dir>]');
  }
  const raw = JSON.parse(fs.readFileSync(landmarksPath, 'utf8'));
  const landmarks = (raw.frames ?? raw.results ?? raw) as FrameLandmarks[];
  const outDir = flag('out') ?? path.join('output', 'replay', `${skill}-${path.basename(video, path.extname(video))}`);
  const result = await replayAttempt({ api, skill, video, landmarks, outDir });
  console.log(JSON.stringify(result, null, 2));
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname)) {
  main().catch((err) => {
    console.error(err);
    process.exitCode = 1;
  });
}
