// Barrel export. Two entrypoints matter most - `analyzeReferenceClip` for
// offline reference-clip processing and `analyzeAttempt` for a live user
// attempt - each a short, stage-labeled orchestration over the util modules
// below. Read those two first; drop into the specific util file only once
// you need to change how a stage itself works.
export * from './types';
export * from './skill';
export * from './skillCompatibility';
export * from './landmarks';
export * from './angles';
export * from './canonicalize';
export * from './laterality';
export * from './mirror';
export * from './lateralityValidation';
export * from './features';
export * from './measurements';
export * from './keyEvents';
export * from './strategies';
export * from './swing';
export * from './stroke';
export * from './shot';
export * from './metrics';
export * from './diff';
export * from './cameraAngle';
export * from './validity';
export * from './renderable';
export * from './subject';
export * from './overlay';
export * from './project';
export * from './dtw';
export * from './tracks';
export * from './analyzeReferenceClip';
export * from './analyzeAttempt';
export * from './quantize';
export * from './ghost';
export * from './poseGlitches';
