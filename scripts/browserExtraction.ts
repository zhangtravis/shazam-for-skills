// Shared browser-based MediaPipe extraction bootstrap - was duplicated
// near-identically between analyzeAttempt.ts and extractReferencePoses.ts;
// factored out here so workers/mocapWorker.ts becomes a third clean caller
// instead of a third copy. Drives @mediapipe/tasks-vision's Pose Landmarker
// inside a real (headless) Chromium tab via extract.html - see
// docs/ARCHITECTURE.md's "known-fragile path" note and ADR 0002 for why
// production extraction is meant to move to a Python service eventually;
// this stays the proven path for local tooling and workers/ until then.
import { chromium, type Browser, type Page } from 'playwright';

export interface ExtractionSession {
  browser: Browser;
  page: Page;
}

/** Launches Chromium, opens extract.html against the given static-server
 * base URL, and waits for the page's own extraction harness to signal
 * ready. Call once per batch of clips (extraction, not the browser launch,
 * is the per-clip cost) - close() when done. */
export async function openExtractionSession(baseUrl: string): Promise<ExtractionSession> {
  const browser = await chromium.launch();
  const page = await browser.newPage();
  page.on('pageerror', (err) => console.error('  [page error]', err));
  await page.goto(`${baseUrl}/scripts/extract.html`);
  await page.waitForFunction(() => (window as any).pageReady === true);
  return { browser, page };
}

export interface RawExtractResult {
  results: Array<{ frameIdx: number; timestampMs: number; detected?: boolean; image?: number[][]; world?: number[][] }>;
}

/** Runs the page's `extractLandmarks` against one video URL (served
 * same-origin by the static server so the page can seek it via
 * `video.currentTime` - see staticServer.ts's own Range-request note). */
export async function extractClipLandmarks(
  page: Page,
  videoUrl: string,
  fps: number,
  frameCount: number,
): Promise<RawExtractResult['results']> {
  const raw = (await page.evaluate(
    async ({ url, fps, frameCount }) => (window as any).extractLandmarks(url, fps, frameCount),
    { url: videoUrl, fps, frameCount },
  )) as RawExtractResult;
  return raw.results;
}
