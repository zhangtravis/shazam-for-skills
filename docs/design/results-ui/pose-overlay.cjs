// Coordinates use the same 180 × 240 crop space as the photo renderer.
const POSE_WIDTH = 180;
const POSE_HEIGHT = 240;
const MIN_POSE_VISIBILITY = 0.5;
function projectPosePoint(point, style) {
 if (!point || !Number.isFinite(point[0]) || !Number.isFinite(point[1]) || !Number.isFinite(point[3]) || point[3] < MIN_POSE_VISIBILITY) return null;
 return [(style.left + point[0] * style.width) * POSE_WIDTH / 100,
  (style.top + point[1] * style.height) * POSE_HEIGHT / 100];
}
function poseGeometry(asset, showFocus) {
 const points = (asset.landmarks ?? []).map(point => projectPosePoint(point, asset.style));
 const arm = asset.side === 'right' ? [12, 14, 16] : asset.side === 'left' ? [11, 13, 15] : [];
 // Omit facial and finger meshes so the body and relevant arm remain legible.
 const segments = (asset.connections ?? []).filter(([a,b]) => a >= 11 && b >= 11 && !(a >= 17 && a <= 22) && !(b >= 17 && b <= 22))
  .filter(([a,b]) => points[a] && points[b]).map(([a,b]) => ({ from: points[a], to: points[b], focus: showFocus && arm.includes(a) && arm.includes(b) }));
 const elbow = showFocus && arm.length ? points[arm[1]] : null;
 const focus = elbow && elbow[0] >= 0 && elbow[0] <= POSE_WIDTH && elbow[1] >= 0 && elbow[1] <= POSE_HEIGHT ? elbow : null;
 return { segments, focus };
}
function poseMarkup(asset, showFocus) {
 const geometry = poseGeometry(asset, showFocus);
 const lines = geometry.segments.map(({from,to,focus}) => `<line class="${focus?'focus-bone':'pose-bone'}" x1="${from[0]}" y1="${from[1]}" x2="${to[0]}" y2="${to[1]}"/>`).join('');
 const ring = geometry.focus ? `<circle class="focus-ring" cx="${geometry.focus[0]}" cy="${geometry.focus[1]}" r="16"/><circle class="focus-dot" cx="${geometry.focus[0]}" cy="${geometry.focus[1]}" r="2.5"/>` : '';
 return `<svg viewBox="0 0 ${POSE_WIDTH} ${POSE_HEIGHT}" preserveAspectRatio="none" aria-hidden="true">${lines}${ring}</svg>`;
}
if (typeof module !== 'undefined') module.exports = { projectPosePoint, poseGeometry, poseMarkup };
