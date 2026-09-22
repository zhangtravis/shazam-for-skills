import type { PhaseOverlayInput } from './overlayRender';
import { uploadFile } from './upload';

/** Called before persisted raw inputs may be cleared by the callout pass.
 * Failures propagate so retry can recover the clean comparison images. */
export async function uploadCleanStills(phases: Record<string, PhaseOverlayInput>, urls: Record<string, string> | undefined): Promise<void> {
  if (!urls) {
    console.warn('[cleanStills] API has no clean-image upload support; retaining legacy annotated results');
    return;
  }
  await Promise.all(Object.entries(phases).map(async ([phase, input]) => {
    if (!urls[phase]) throw new Error(`[cleanStills] no upload URL for ${phase}`);
    await uploadFile(input.stillPath, urls[phase], 'image/jpeg');
  }));
}
