// Pure, zero-react-native-import on purpose (same reasoning as
// processingError.ts): the record screen's catch block uses these, and its
// tests mock onDeviceExtraction.ts wholesale, so they cannot live there.

// Matched by `name`, not a subclass + instanceof: Babel's transpiled
// `class extends Error` does not reliably keep the prototype chain.
const APP_UPDATE_REQUIRED = 'AppUpdateRequired';
const APP_UPDATE_REQUIRED_MESSAGE = "This version of the app can't analyze this movement yet. Update the app, then try again.";

/** Thrown when the API serves a skill that uses pipeline vocabulary newer than
 * the pipeline compiled into this build - only a new build fixes it.
 * `unsupported` is `findUnsupportedSkillFeatures`' report, kept in the
 * developer-facing message for the console. */
export function appUpdateRequiredError(unsupported: string[]): Error {
  const error = new Error(
    `analyzeOnDevice: this build's pipeline cannot analyze the skill the API served - ` +
      `unsupported: ${unsupported.join('; ')}. Ship a new app build from current main.`,
  );
  error.name = APP_UPDATE_REQUIRED;
  return error;
}

export function isAppUpdateRequired(error: unknown): boolean {
  return error instanceof Error && error.name === APP_UPDATE_REQUIRED;
}

/** User-facing copy for an `appUpdateRequiredError`; null for any other
 * failure, so the caller keeps its own copy. */
export function appUpdateRequiredMessage(error: unknown): string | null {
  return isAppUpdateRequired(error) ? APP_UPDATE_REQUIRED_MESSAGE : null;
}
