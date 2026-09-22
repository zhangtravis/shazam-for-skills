// Local visual-test fixture: real photos/landmarks, explicitly synthetic coaching.
const fs = require('node:fs');
const path = require('node:path');
const skill = require('../../../content/skills/tennis-forehand.json');
const pairs = require('./real-frame-data.json');
const origin = 'http://127.0.0.1:8799';
const phases = skill.phaseOrder;
function frames(role) {
  const rows = pairs.flat().filter(row => row.role === role);
  return { side: 'right',
    frames: Object.fromEntries(rows.map(row => [row.phase, row.landmarks.map(point => point.slice(0, 2))])),
    visibility: Object.fromEntries(rows.map(row => [row.phase, row.landmarks.map(point => point[3])])),
    cleanStillUrls: Object.fromEntries(phases.map(phase => [phase, origin + '/frames/' + role + '-' + phase + '.jpg'])),
  };
}
const athlete = frames('you'), reference = frames('reference');
const feedback = Object.fromEntries(phases.map(phase => [phase, {
  severity: phase === 'contact' ? 'major' : 'good',
  headline: phase === 'contact' ? 'Give your arm more room' : 'Keep this shape',
  cue: phase === 'contact' ? 'Reach through the ball' : 'Stay balanced through the swing',
  observation: 'Your hitting arm is close to your body at contact.',
  whyItMatters: 'More space helps you extend through contact.',
  correction: 'Meet the ball farther in front.',
  keepDoing: 'Keep your base steady.', workOnNext: null,
  priorityJoint: phase === 'contact' ? 'elbow' : null,
}]));
const metric = skill.metrics.find(metric => metric.phase === 'contact');
const attempt = {
  attemptId: 'comparison-preview', skill: skill.id, status: 'complete', error: null,
  createdAt: '2026-09-21T15:00:00Z',
  extraction: { id: 'preview-extraction', fps: 30, side: 'right', phases: Object.fromEntries(phases.map((phase, index) => [phase, index])), metrics: {}, canonicalYawDegrees: null },
  diffs: { [metric.name]: { phase: 'contact', userValue: 90, referenceMean: 130, referenceRange: [120, 140], deltaFromMean: -40, inBand: false } },
  coachOutput: { source: 'stub', perPhaseFeedback: feedback, overallFeedback: 'Preview fixture: focus on space at contact.', drillNames: [], progressNote: null },
  stillUrls: athlete.cleanStillUrls, reference: { stillUrls: reference.cleanStillUrls },
};
async function handle(requestPath) {
  if (requestPath.startsWith('/frames/')) {
    const name = path.basename(requestPath);
    if (!/^(you|reference)-(ready|backswingTop|contact|finish)\.jpg$/.test(name)) return null;
    return { contentType: 'image/jpeg', body: fs.readFileSync(path.join(__dirname, 'real-frames', name)) };
  }
  let data;
  if (requestPath === '/v1/skills') data = [skill.id];
  else if (requestPath.endsWith('/content')) data = { ...skill, definition: skill };
  else if (requestPath.endsWith('/reference-frames')) data = reference;
  else if (requestPath.endsWith('/frames')) data = athlete;
  else if (requestPath === '/v1/attempts') data = [attempt];
  else if (requestPath === '/v1/attempts/comparison-preview') data = attempt;
  else return null;
  return { contentType: 'application/json', body: JSON.stringify(data) };
}
module.exports = { handle };
// Optional server lets a human inspect the same fixture in the running Expo app.
if (require.main === module) require('node:http').createServer(async (req, res) => {
  const result = await handle(new URL(req.url, origin).pathname);
  res.writeHead(result ? 200 : 404, { 'Content-Type': result?.contentType ?? 'text/plain', 'Access-Control-Allow-Origin': '*' });
  res.end(result?.body ?? 'Unknown preview route');
}).listen(8799, '127.0.0.1', () => console.log('Local fixture API at ' + origin));
