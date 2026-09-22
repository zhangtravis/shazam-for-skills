import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
const project = process.cwd();
const destination = '/private/tmp/shazam-results-ui-brainstorm/docs/design/results-ui';
const { analyzeReferenceClip } = await import(pathToFileURL(`${project}/pipeline/src/analyzeReferenceClip.ts`).href);
const { POSE_CONNECTIONS } = await import(pathToFileURL(`${project}/pipeline/src/overlay.ts`).href);
const { framingScale, pairFramingScale, bodyCropRect, cropImageStyle } = await import(pathToFileURL(`${project}/app/lib/bodyFrame.ts`).href);
const skill = JSON.parse(readFileSync(`${project}/content/skills/tennis-forehand.json`, 'utf8'));
const phaseNames = ['ready', 'backswingTop', 'contact', 'finish'];
const sources = [
 { role: 'you', fixture: 'real-clip-tennis-forehand-phone-1015.json', video: 'test_vids/forehand/IMG_1015.MOV', aspect: 9 / 16 },
 { role: 'reference', fixture: 'real-clip-tennis-forehand-ref-a8749840ad.json', video: 'scripts/downloads/forehand-a8749840ad.mp4', aspect: 16 / 9 },
];
mkdirSync(`${destination}/real-frames`, { recursive: true });
const rows = sources.map(source => {
 const fixture = JSON.parse(readFileSync(`${project}/pipeline/test/fixtures/${source.fixture}`, 'utf8'));
 const analysis = analyzeReferenceClip(fixture.frames, skill.laterality, skill);
 return { ...source, phases: analysis.phases, side: analysis.side, frames: phaseNames.map(phase => fixture.frames[analysis.phases[phase]]) };
});
const assets = phaseNames.map((phase, index) => {
 const scale = pairFramingScale(...rows.map(row => framingScale(row.frames[index].image, row.aspect)));
 return rows.map(row => {
  const frame = row.frames[index];
  const file = `${destination}/real-frames/${row.role}-${phase}.jpg`;
  execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', '-ss', String(frame.timestampMs / 1000), '-i', `${project}/${row.video}`, '-frames:v', '1', '-vf', 'scale=-2:720', '-q:v', '5', file]);
  const crop = bodyCropRect(frame.image, row.aspect, 3 / 4, scale);
  const style = cropImageStyle(crop, { width: 180, height: 240 }, row.aspect);
  return { role: row.role, phase, timestampMs: frame.timestampMs, frameIdx: frame.frameIdx, crop, landmarks: frame.image, connections: POSE_CONNECTIONS, side: row.side, image: `data:image/jpeg;base64,${readFileSync(file).toString('base64')}`, style: { width: style.width / 180 * 100, height: style.height / 240 * 100, left: style.left / 180 * 100, top: style.top / 240 * 100 } };
 });
});
writeFileSync(`${destination}/real-frame-data.json`, JSON.stringify(assets));
writeFileSync(`${destination}/real-frames/provenance.json`, JSON.stringify({ sources: rows.map(({frames, ...row}) => row), phases: assets.map(pair => pair.map(({ image, ...row }) => row)) }, null, 2));
console.log(rows.map(({role, phases, side}) => ({role, phases, side})));
console.log('Extracted eight phase stills; embedded bytes:', JSON.stringify(assets).length);
