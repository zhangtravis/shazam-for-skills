/** A skill's phase names are DATA, not a constant - golf resolves
 * address/top/impact/finish, basketball setup/dip/release/followThrough. Every
 * list below is derived from the resolved `phases` object the server sent.
 *
 * Sorted by FRAME INDEX, not by key order: `key_frames` makes a JSON round
 * trip through Postgres and comes back scrambled (a real golf row reads
 * `top, finish, impact, address`), so `Object.keys` alone would caption the
 * stills out of order. Frame order is the motion order, which is what every
 * view here wants to show. */
function phasesInMotionOrder(phases) {
  return Object.keys(phases ?? {}).sort((a, b) => phases[a] - phases[b]);
}

// Mirrors scripts/extract.html's own constants exactly (topology + palette
// burned into rendered stills server-side and here) - see that file's
// comment for why. Kept as a direct port rather than a shared import: this
// is browser JS with no build step, that file is browser JS loaded inside a
// headless extraction tab - there's no natural shared module between them.
const POSE_CONNECTIONS = [
  [0, 1], [1, 2], [2, 3], [3, 7], [0, 4], [4, 5], [5, 6], [6, 8], [9, 10],
  [11, 12], [11, 13], [13, 15], [15, 17], [15, 19], [15, 21], [17, 19],
  [12, 14], [14, 16], [16, 18], [16, 20], [16, 22], [18, 20],
  [11, 23], [12, 24], [23, 24],
  [23, 25], [25, 27], [27, 29], [29, 31], [27, 31],
  [24, 26], [26, 28], [28, 30], [30, 32], [28, 32],
];
const TELESTRATOR = '#FFD447';
const CHALK = '#F2F4F6';
const MUTED = '#8a8a94';

// Which landmark indices count as "the left/right arm" for the
// emphasize-chosen-side still (laterality stage). Arms only, not a
// hardcoded full-body split: `content/skills.json`'s only real skill today
// declares `limbSet: "arms"`, and a stage's own data doesn't carry the
// skill's limbSet to key off of - arms is the honest default until a
// leg-based skill exists to motivate passing it through.
const SIDE_CHAINS = { left: [11, 13, 15, 17, 19, 21], right: [12, 14, 16, 18, 20, 22] };

// Visibility >= this is what the PIPELINE requires before it will trust a
// landmark's coordinates numerically (mirrors pipeline/src/metrics.ts's
// MIN_VISIBILITY). It is NOT a "did the model track this joint" bar, and the
// debugger must not treat it as one: MediaPipe's `visibility` scores
// "unoccluded in the image", so on a side-view clip the far arm sits far
// below it for the whole clip (measured on the real-clip fixtures: left elbow
// averages 0.16 on free-throw-right and never once clears 0.5) while the
// model still emits stable, anatomically plausible coordinates for it -
// left/right upper-arm lengths agree within ~7% and both wobble by the same
// ~10% frame to frame. Skipping those landmarks made the whole far arm
// invisible here, which reads as "the pose model lost the arm" when it did
// not. A debugger's job is to show what the model actually produced, so
// low-confidence joints are drawn dimmed + dashed rather than dropped.
const CONFIDENT_VISIBILITY = 0.5;
const TELESTRATOR_DIM = 'rgba(255, 212, 71, 0.5)';
const CHALK_DIM = 'rgba(242, 244, 246, 0.5)';
const MUTED_DIM = 'rgba(138, 138, 148, 0.5)';

const state = { skill: null, tab: 'references', attempts: [], selectedAttemptId: null, selectedReferenceId: null };

async function getJson(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url} -> ${res.status}`);
  return res.json();
}

function fmt(n, digits = 1) {
  return typeof n === 'number' ? n.toFixed(digits) : '—';
}

/** Every list/detail loader below is async and was previously unguarded -
 * a network blip or a 500 left "Loading…" on screen forever with no way to
 * tell anything had gone wrong. Used consistently so a failure always shows
 * something actionable instead of a silent hang. */
function showError(container, err) {
  container.textContent = '';
  container.appendChild(el('p', 'empty-state error-state', [`Failed to load: ${err instanceof Error ? err.message : String(err)}`]));
}

function el(tag, className, children) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  for (const child of children ?? []) {
    if (child == null) continue;
    node.appendChild(typeof child === 'string' ? document.createTextNode(child) : child);
  }
  return node;
}

/** `phaseNames` orders the captions; falls back to whatever keys the server
 * signed when phase detection results aren't in hand for this card. */
function stillsRow(stillUrls, phaseNames) {
  const wrap = document.createElement('div');
  wrap.className = 'stills-row';
  for (const phase of (phaseNames?.length ? phaseNames : Object.keys(stillUrls ?? {}))) {
    const fig = document.createElement('figure');
    const url = stillUrls?.[phase];
    if (url) {
      const img = document.createElement('img');
      img.src = url;
      img.alt = phase;
      fig.appendChild(img);
    } else {
      const placeholder = document.createElement('div');
      placeholder.className = 'still-missing';
      placeholder.textContent = 'no still';
      fig.appendChild(placeholder);
    }
    const caption = document.createElement('figcaption');
    caption.textContent = phase;
    fig.appendChild(caption);
    wrap.appendChild(fig);
  }
  return wrap;
}

function metricsTable(metrics) {
  const table = document.createElement('table');
  table.className = 'metrics';
  table.innerHTML = '<thead><tr><th>metric</th><th>phase</th><th class="num">value</th></tr></thead>';
  const tbody = document.createElement('tbody');
  for (const [name, m] of Object.entries(metrics ?? {})) {
    const tr = document.createElement('tr');
    tr.innerHTML = `<td>${name}</td><td>${m.phase}</td><td class="num">${fmt(m.value, 2)}</td>`;
    tbody.appendChild(tr);
  }
  table.appendChild(tbody);
  return table;
}

function diffTable(diffs, bands) {
  const table = document.createElement('table');
  table.className = 'metrics';
  table.innerHTML = '<thead><tr><th>metric</th><th>phase</th><th class="num">user</th><th class="num">ref mean</th><th class="num">ref range</th><th class="num">Δ</th><th>conf</th></tr></thead>';
  const tbody = document.createElement('tbody');
  for (const [name, d] of Object.entries(diffs ?? {})) {
    const tr = document.createElement('tr');
    const range = d.referenceRange ? `[${fmt(d.referenceRange[0], 1)}, ${fmt(d.referenceRange[1], 1)}]` : '—';
    // 'low' means the reference clips disagree past this metric's ceiling, or
    // there are too few of them. Informational: the metric is still coached.
    // Missing/'—' happens for any `reference_bands` row written before this
    // field existed (the old min/max ingest never wrote it) - it means
    // "unknown", not "confident", so it must not read as the green in-band
    // class or a stale row looks trustworthy when it's just unmeasured.
    const confidence = bands?.[name]?.confidence ?? '—';
    const confidenceClass = confidence === 'low' ? 'out-of-band' : confidence === 'ok' ? 'in-band' : 'meta';
    tr.innerHTML = `
      <td class="${d.inBand ? 'in-band' : 'out-of-band'}">${name}</td>
      <td>${d.phase}</td>
      <td class="num">${fmt(d.userValue, 2)}</td>
      <td class="num">${fmt(d.referenceMean, 2)}</td>
      <td class="num">${range}</td>
      <td class="num ${d.inBand ? 'in-band' : 'out-of-band'}">${d.deltaFromMean > 0 ? '+' : ''}${fmt(d.deltaFromMean, 2)}</td>
      <td class="${confidenceClass}">${confidence}</td>
    `;
    tbody.appendChild(tr);
  }
  table.appendChild(tbody);
  return table;
}

/** Generic key/value table for a stage's raw diagnostic data (gate
 * pass/fail reasons, laterality signals, etc) - anything not covered by a
 * more specific renderer below falls back to this, so a stage this file
 * doesn't specially handle still shows something useful, not a blank card. */
function kvTable(obj, skipKeys = []) {
  const table = document.createElement('table');
  table.className = 'metrics';
  const tbody = document.createElement('tbody');
  for (const [key, value] of Object.entries(obj ?? {})) {
    if (skipKeys.includes(key)) continue;
    const tr = document.createElement('tr');
    // Frame indices are integers (phases: address=24), metrics are not
    // (spineTilt=17.1326) - rendering the former as "24.0000" reads like a
    // measurement with false precision rather than a frame number.
    const shown = typeof value === 'number'
      ? (Number.isInteger(value) ? String(value) : fmt(value, 4))
      : Array.isArray(value) ? `[${value.length} items]` : JSON.stringify(value);
    tr.innerHTML = `<td>${key}</td><td class="num">${shown}</td>`;
    tbody.appendChild(tr);
  }
  table.appendChild(tbody);
  return table;
}

/** Draws one frame's skeleton onto an already-sized 2D context - shared by
 * the live scrub player (which clears its own transparent overlay canvas
 * before calling this) and `grabStill`'s static captures (which draw a
 * video frame first, then call this directly on top - no clear, or the
 * video frame underneath would be erased). `opts.emphasizeSide`
 * ('left'|'right') draws that side's arm chain at full brightness and
 * everything else muted, to show visually which side a laterality pick
 * landed on; omitted, everything draws at normal weight.
 *
 * Two independent dimensions are encoded at once, deliberately not collapsed
 * into one: EMPHASIS (telestrator vs muted colour) says which side the
 * laterality pick chose, CONFIDENCE (solid vs dashed + dimmed) says whether
 * the model was confident the joint was unoccluded. A joint can be any
 * combination of the two - the chosen arm is routinely the low-confidence one
 * on a side view, which is exactly the case worth being able to see.
 *
 * `opts.confidentOnly` drops the low-confidence pass entirely, reproducing
 * the subset the pipeline's metrics stage actually gets to work with. */
function drawSkeleton(ctx2d, frameLandmarks, width, height, opts = {}) {
  if (!frameLandmarks?.detected || !frameLandmarks.image) return;
  const points = frameLandmarks.image.map(([x, y]) => [x * width, y * height]);
  const confident = frameLandmarks.image.map(([, , , v]) => v >= CONFIDENT_VISIBILITY);
  const emphasized = opts.emphasizeSide ? new Set(SIDE_CHAINS[opts.emphasizeSide]) : null;

  // Low-confidence pass first so the confident skeleton draws over it wherever
  // the two overlap, rather than being dimmed by it.
  for (const confidentPass of [false, true]) {
    if (!confidentPass && opts.confidentOnly) continue;
    ctx2d.setLineDash(confidentPass ? [] : [4, 3]);

    // An edge is only confident when BOTH endpoints are - one uncertain
    // endpoint is enough to make the whole segment uncertain.
    for (const [a, b] of POSE_CONNECTIONS) {
      if ((confident[a] && confident[b]) !== confidentPass) continue;
      const isEmphasized = !emphasized || emphasized.has(a) || emphasized.has(b);
      ctx2d.strokeStyle = confidentPass
        ? (isEmphasized ? TELESTRATOR : MUTED)
        : (isEmphasized ? TELESTRATOR_DIM : MUTED_DIM);
      ctx2d.lineWidth = isEmphasized ? 2 : 1;
      ctx2d.beginPath();
      ctx2d.moveTo(points[a][0], points[a][1]);
      ctx2d.lineTo(points[b][0], points[b][1]);
      ctx2d.stroke();
    }
    points.forEach(([x, y], i) => {
      if (confident[i] !== confidentPass) return;
      const isEmphasized = !emphasized || emphasized.has(i);
      ctx2d.fillStyle = confidentPass
        ? (isEmphasized ? CHALK : MUTED)
        : (isEmphasized ? CHALK_DIM : MUTED_DIM);
      ctx2d.beginPath();
      ctx2d.arc(x, y, isEmphasized ? 3 : 2, 0, 2 * Math.PI);
      ctx2d.fill();
    });
  }
  // Never leave a dash pattern on a context callers keep drawing into -
  // grabStill draws its caption text with this same context afterwards.
  ctx2d.setLineDash([]);
}

// ---------------------------------------------------------------- frame-by-frame scrub player

/** `<video>` + `<canvas>` skeleton overlay, scrubbable across every
 * extracted frame - the literal "frame by frame" view this whole rebuild was
 * for. `videoUrl` is a signed Storage URL (reference/attempt) or a local
 * `URL.createObjectURL(file)` (live run, before the file has even finished
 * uploading server-side) - either works identically since this is just an
 * HTML5 <video> element. `landmarks` is the FULL raw FrameLandmarks[] from
 * the extraction stage's own data. */
function scrubPlayer(videoUrl, landmarks, fps) {
  const wrap = el('div', 'scrub-player');
  if (!videoUrl) {
    wrap.appendChild(el('p', 'empty-state', ['No video available for this run.']));
    return wrap;
  }

  const stage = el('div', 'scrub-stage');
  const video = document.createElement('video');
  video.className = 'scrub-video';
  video.src = videoUrl;
  video.muted = true;
  video.playsInline = true;
  const canvas = document.createElement('canvas');
  canvas.className = 'scrub-canvas';
  stage.appendChild(video);
  stage.appendChild(canvas);
  wrap.appendChild(stage);

  const slider = document.createElement('input');
  slider.type = 'range';
  slider.min = '0';
  slider.max = String(Math.max(0, landmarks.length - 1));
  slider.value = '0';
  slider.className = 'scrub-slider';
  wrap.appendChild(slider);

  const label = el('div', 'meta scrub-label', ['frame 0']);
  wrap.appendChild(label);

  // Off by default so the overlay shows the model's complete output; ticking
  // it reproduces the confidence-gated view, which is what the pipeline's
  // metrics stage actually gets to work with. Flipping between the two is the
  // fastest way to tell "the model lost this joint" apart from "the model
  // tracked this joint but isn't confident it's unoccluded".
  const confidentOnlyBox = document.createElement('input');
  confidentOnlyBox.type = 'checkbox';
  const confidentOnly = el('label', 'scrub-toggle', [confidentOnlyBox, `hide landmarks below ${CONFIDENT_VISIBILITY} visibility`]);
  wrap.appendChild(confidentOnly);

  const ctx = canvas.getContext('2d');

  function draw(frameIdx) {
    const width = video.videoWidth || 360;
    const height = video.videoHeight || 640;
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
    ctx.clearRect(0, 0, width, height);
    drawSkeleton(ctx, landmarks[frameIdx], width, height, { confidentOnly: confidentOnlyBox.checked });
  }

  function seekAndDraw(frameIdx) {
    const fl = landmarks[frameIdx];
    const lowConfidence = fl?.detected && fl.image
      ? fl.image.filter(([, , , v]) => v < CONFIDENT_VISIBILITY).length
      : 0;
    label.textContent = `frame ${frameIdx}`
      + (fl ? ` (${(fl.timestampMs / 1000).toFixed(2)}s)` : '')
      + (fl && !fl.detected ? ' - not detected' : '')
      + (lowConfidence ? ` - ${lowConfidence}/${fl.image.length} landmarks below ${CONFIDENT_VISIBILITY} visibility (dashed)` : '');
    if (fps && video.readyState >= 1) video.currentTime = frameIdx / fps;
    draw(frameIdx);
  }

  confidentOnlyBox.addEventListener('change', () => draw(Number(slider.value)));

  video.addEventListener('loadedmetadata', () => seekAndDraw(Number(slider.value)));
  video.addEventListener('seeked', () => draw(Number(slider.value)));
  slider.addEventListener('input', () => seekAndDraw(Number(slider.value)));

  return wrap;
}

// ---------------------------------------------------------------- static still capture

/** Infers fps from landmarks' own timestamps - same math as
 * pipeline/src/renderable.ts's inferFpsFromFrames, ported here (the app has
 * no dependency on the pipeline package, matching the existing
 * `metricInfo`-style duplication convention elsewhere in this repo) since a
 * still capture may be needed before the 'features' stage has actually run
 * (canonicalize/laterality/validity all render before it in pipeline order,
 * for a live run in particular). */
function inferFps(landmarks) {
  const deltas = [];
  for (let i = 1; i < landmarks.length; i++) {
    const delta = landmarks[i].timestampMs - landmarks[i - 1].timestampMs;
    if (delta > 0) deltas.push(delta);
  }
  if (deltas.length === 0) return 30;
  deltas.sort((a, b) => a - b);
  return 1000 / deltas[Math.floor(deltas.length / 2)];
}

/** Seeking a phone-camera MP4 to an arbitrary timestamp makes the browser
 * decode forward from the nearest earlier keyframe before the frame is
 * actually ready - 'seeked' fires well before that finishes, so a fixed
 * delay after it is a guess that's wrong under load (confirmed directly:
 * reliably produced a stale, unrelated frame even at 2000ms). Waiting on
 * `requestVideoFrameCallback` until its `metadata.mediaTime` actually lands
 * within `epsilon` of the target is the only way to know the right frame
 * decoded rather than guess. `maxFrameWaits` needs to be generous - each
 * intermediate frame decoded on the way to the target fires its own
 * callback, and giving up early doesn't fail loud, it silently hands back
 * whatever frame the decoder was on (confirmed directly: too low a bound
 * reliably returned an early in-clip frame instead of the target).
 * `timeoutMs` is a last-resort fallback for browsers where rVFC never fires
 * at all. */
function seekVideo(video, timeSeconds, { epsilon = 0.05, maxFrameWaits = 600, timeoutMs = 45000 } = {}) {
  return new Promise((resolve) => {
    if (Math.abs(video.currentTime - timeSeconds) < 0.01) {
      resolve();
      return;
    }
    let settled = false;
    const timer = setTimeout(finish, timeoutMs);
    function finish() {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve();
    }
    if (typeof video.requestVideoFrameCallback === 'function') {
      let waits = 0;
      const checkFrame = () => {
        if (settled) return;
        video.requestVideoFrameCallback((now, metadata) => {
          if (settled) return;
          waits += 1;
          if (Math.abs(metadata.mediaTime - timeSeconds) < epsilon || waits >= maxFrameWaits) {
            finish();
          } else {
            checkFrame();
          }
        });
      };
      checkFrame();
    } else {
      video.addEventListener('seeked', () => setTimeout(finish, 500), { once: true });
    }
    video.currentTime = timeSeconds;
  });
}

/** Lazily creates one hidden <video> per flowchart `ctx`, reused for every
 * static still capture within it - several stage cards for the SAME clip
 * can each want a still (phases alone wants four), and reloading the video
 * per capture would be wasteful. Appended into `ctx.container` (hidden via
 * CSS, see .grabber-video) so it's torn down automatically the next time
 * that container is cleared for a new selection, rather than needing
 * separate cleanup code. */
function ensureGrabber(ctx) {
  if (!ctx.grabberReady) {
    // See .grabber-video's own CSS comment for why this is positioned
    // off-screen rather than display:none/opacity:0/near-zero size/clipped
    // by an ancestor.
    const video = document.createElement('video');
    video.className = 'grabber-video';
    video.muted = true;
    video.playsInline = true;
    video.src = ctx.videoUrl;
    ctx.container.appendChild(video);
    ctx.grabberReady = new Promise((resolve, reject) => {
      // No priming seek here on purpose - there used to be one (to a
      // mid-clip time, to force the decoder to paint at least once before
      // any caller trusts this video's pixels). Confirmed directly in this
      // browser that it actively broke things instead: it made the very
      // first real capture a *backward* seek (mid-clip back to whatever
      // early frame was actually wanted), and backward seeks immediately
      // after a forward one make Chromium's decoder stall for tens of
      // seconds or longer. grabStill's own seekVideo call already waits
      // for a confirmed decoded frame via requestVideoFrameCallback, so it
      // doesn't need a warm-up - and every real request stays a single
      // clean forward seek from 0 this way.
      video.addEventListener('loadedmetadata', () => resolve(video), { once: true });
      video.addEventListener('error', () => reject(new Error('video failed to load for still capture')), { once: true });
    });
  }
  return ctx.grabberReady;
}

/** Captures one frame as a static <canvas> (video pixels + skeleton, via
 * the shared `drawSkeleton`) - returns null if there's no video to capture
 * from (e.g. a signed URL failed to mint) or no landmarks for that frame.
 * Calls are serialized per `ctx` behind `ctx.grabQueue`: concurrent seeks
 * on the one shared <video> element would race each other and can capture
 * the wrong frame, so a caller wanting several stills at once (e.g.
 * Promise.all for two frames) still gets them one at a time under the hood. */
async function grabStill(ctx, frameIdx, opts = {}) {
  if (!ctx.videoUrl || !ctx.landmarks || frameIdx == null) return null;
  const task = async () => {
    const video = await ensureGrabber(ctx);
    const fps = ctx.fps || inferFps(ctx.landmarks);
    await seekVideo(video, frameIdx / fps);
    const canvas = document.createElement('canvas');
    canvas.width = video.videoWidth || 360;
    canvas.height = video.videoHeight || 640;
    const c2d = canvas.getContext('2d');
    c2d.drawImage(video, 0, 0, canvas.width, canvas.height);
    drawSkeleton(c2d, ctx.landmarks[frameIdx], canvas.width, canvas.height, opts);
    return canvas;
  };
  const result = (ctx.grabQueue ?? Promise.resolve()).then(task, task);
  ctx.grabQueue = result.catch(() => {}); // one failed capture must not jam the queue for the next one
  return result;
}

/** The "representative frame" for stages that don't have a more specific
 * natural frame of their own (laterality, validity gates). Prefers the
 * EARLIEST resolved phase frame when it's already known (`ctx.phases`, populated
 * before any card is even clickable in the historical/full-stage-array
 * path - see updateCtxFromStage) - not just for meaning (a phase frame is an
 * actual named moment, an arbitrary early frame isn't), but because it
 * reuses the exact frames the phase stills already capture reliably, side-
 * stepping a real, narrow flakiness confirmed directly in this browser:
 * seeking a freshly loaded video back to at or near its true start (t=0)
 * can silently capture a stale, unrelated frame, even with a generous
 * settle delay, while seeking to a later time in the same clip does not.
 * Only falls back to a first-few-frames heuristic when phases aren't known
 * yet (e.g. early in a live run, before that stage has arrived). Memoized
 * on ctx since it never changes for a given clip once computed. */
function representativeFrameIdx(ctx) {
  // Basketball's earliest phase IS `setup`, so this is unchanged there; golf
  // gets `address` instead of falling through to the frame heuristic.
  const firstPhase = phasesInMotionOrder(ctx.phases)[0];
  if (firstPhase != null && ctx.phases[firstPhase] != null) return ctx.phases[firstPhase];
  if (ctx.representativeFrameIdx == null) {
    const minIdx = 5;
    const landmarks = ctx.landmarks ?? [];
    let idx = landmarks.findIndex((f, i) => i >= minIdx && f.detected);
    if (idx < 0) idx = landmarks.findIndex((f) => f.detected);
    ctx.representativeFrameIdx = idx >= 0 ? idx : 0;
  }
  return ctx.representativeFrameIdx;
}

/** The phase-indexed stills, captured once per ctx and reused by every card
 * that wants them (phases, metrics, diff all show the same set - that's
 * deliberate, they're different views of the same key moments). Insertion
 * order here is motion order, and phaseStillsRow below relies on it. */
function grabPhaseStills(ctx, phases) {
  if (!ctx.phaseStillsPromise) {
    ctx.phaseStillsPromise = Promise.all(
      phasesInMotionOrder(phases).map(async (phase) => [phase, await grabStill(ctx, phases[phase])]),
    ).then(Object.fromEntries);
  }
  return ctx.phaseStillsPromise;
}

function stillFigure(canvas, caption) {
  const fig = el('figure', 'still-figure');
  fig.appendChild(canvas ? Object.assign(canvas, { className: 'still-canvas' }) : el('div', 'still-missing', ['unavailable']));
  fig.appendChild(el('figcaption', null, [caption]));
  return fig;
}

function phaseStillsRow(stillsByPhase) {
  // Plain string keys iterate in insertion order, which grabPhaseStills
  // already set to motion order - no second sort needed (and none possible
  // here: this object carries canvases, not frame indices).
  return el('div', 'stills-row', Object.keys(stillsByPhase).map((phase) => stillFigure(stillsByPhase[phase], phase)));
}

/** Canonicalization has no direct image-space analog (it rotates WORLD
 * landmarks, invisible in a 2D frame) - a small compass diagram of the
 * measured shoulder-line yaw is the honest visual for this stage, not a
 * fabricated annotated frame that wouldn't actually look any different. */
function yawCompass(yawDegrees) {
  const wrap = el('div', 'compass-wrap');
  const canvas = document.createElement('canvas');
  canvas.width = 120;
  canvas.height = 120;
  canvas.className = 'compass-canvas';
  const c2d = canvas.getContext('2d');
  const cx = 60;
  const cy = 60;
  const r = 46;
  c2d.strokeStyle = '#e2e2e6';
  c2d.lineWidth = 1;
  c2d.beginPath();
  c2d.arc(cx, cy, r, 0, 2 * Math.PI);
  c2d.stroke();
  const rad = ((yawDegrees ?? 0) * Math.PI) / 180;
  const dx = Math.sin(rad) * r;
  const dy = -Math.cos(rad) * r;
  c2d.strokeStyle = TELESTRATOR;
  c2d.lineWidth = 3;
  c2d.beginPath();
  c2d.moveTo(cx, cy);
  c2d.lineTo(cx + dx, cy + dy);
  c2d.stroke();
  c2d.fillStyle = CHALK;
  c2d.beginPath();
  c2d.arc(cx, cy, 3, 0, 2 * Math.PI);
  c2d.fill();
  wrap.appendChild(canvas);
  wrap.appendChild(el('div', 'meta', [`shoulder-line yaw (relative, not a calibrated compass): ${fmt(yawDegrees, 1)}°`]));
  return wrap;
}

// ---------------------------------------------------------------- feature time-series chart

const SERIES_COLORS = ['#2f6fed', '#1a8a4a', '#d1421a', '#8a4ad1', '#c78a00', '#0e8f9c', '#c2478a', '#5a6270'];

/** Plain-canvas line chart, no library - every frame signal the skill
 * declares, across every frame, with the phase frame indices marked once
 * phase detection has run.
 *
 * The signal names are read from the DATA (`features[i].values`), never
 * hardcoded. They used to be a literal `elbowAngle`/`kneeAngle`/
 * `wristYImage` triple read off the frame object directly - which stopped
 * plotting anything at all when frame signals moved into a per-skill
 * `values` bag (the skill-registry refactor, #11), and named a signal
 * (`wristYImage`) that basketball does not even declare. The chart drew an
 * empty box with three wrong labels for both skills.
 *
 * Each series is normalised to its OWN min/max rather than sharing one
 * axis. Signals are per-skill now, so their units are unknowable here -
 * golf mixes degrees (spineTilt ~17) with normalised image coordinates
 * (hipX ~0.42) - and one shared axis flattens everything against the
 * largest. Shape over time is what this view is for; absolute values are in
 * the metrics table above it. */
function featureChart(features, phases) {
  const wrap = el('div', 'feature-chart-wrap');
  const canvas = document.createElement('canvas');
  canvas.className = 'feature-chart';
  canvas.width = 760;
  canvas.height = 220;
  wrap.appendChild(canvas);

  const valuesOf = (f) => (f && typeof f.values === 'object' ? f.values : null);
  const signalNames = [...new Set(features.flatMap((f) => Object.keys(valuesOf(f) ?? {})))];
  const series = signalNames.map((key, i) => ({ key, color: SERIES_COLORS[i % SERIES_COLORS.length] }));

  const legend = el('div', 'chart-legend', series.map((s) => el('span', 'legend-item', [
    el('span', 'legend-swatch', []),
    s.key,
  ])));
  legend.querySelectorAll('.legend-swatch').forEach((sw, i) => { sw.style.background = series[i].color; });
  wrap.appendChild(legend);

  const ctx = canvas.getContext('2d');
  const w = canvas.width;
  const h = canvas.height;
  const padding = 24;
  const n = features.length;
  if (n < 2) {
    wrap.appendChild(el('p', 'empty-state', ['Not enough frames to chart.']));
    return wrap;
  }

  if (series.length === 0) {
    wrap.appendChild(el('p', 'empty-state', ['No frame signals in this extraction to chart.']));
    return wrap;
  }

  // Per-series min/max - see this function's doc comment for why not shared.
  for (const s of series) {
    const vals = features.map((f) => valuesOf(f)?.[s.key]).filter((v) => typeof v === 'number');
    s.lo = Math.min(...vals);
    s.hi = Math.max(...vals);
    s.range = (s.hi - s.lo) || 1;
  }

  const xFor = (i) => padding + (i / (n - 1)) * (w - 2 * padding);
  const yFor = (v, s) => h - padding - ((v - s.lo) / s.range) * (h - 2 * padding);

  ctx.strokeStyle = '#e2e2e6';
  ctx.strokeRect(padding, padding, w - 2 * padding, h - 2 * padding);

  for (const s of series) {
    ctx.strokeStyle = s.color;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    let started = false;
    features.forEach((f, i) => {
      const v = valuesOf(f)?.[s.key];
      if (typeof v !== 'number') return;
      const x = xFor(i);
      const y = yFor(v, s);
      if (!started) {
        ctx.moveTo(x, y);
        started = true;
      } else {
        ctx.lineTo(x, y);
      }
    });
    ctx.stroke();
  }

  if (phases) {
    ctx.strokeStyle = '#9a6a1a';
    ctx.setLineDash([4, 3]);
    ctx.font = '10px sans-serif';
    ctx.fillStyle = '#9a6a1a';
    for (const phase of phasesInMotionOrder(phases)) {
      const frameIdx = phases[phase];
      const x = xFor(frameIdx);
      ctx.beginPath();
      ctx.moveTo(x, padding);
      ctx.lineTo(x, h - padding);
      ctx.stroke();
      ctx.fillText(phase, x + 2, padding + 10);
    }
    ctx.setLineDash([]);
  }

  return wrap;
}

// ---------------------------------------------------------------- stage flowchart

const STATUS_ICON = { ok: '✓', warn: '⚠', fail: '✗', running: '…' };

/** Populates `ctx` (videoUrl/fps/phases/features/landmarks) as soon as a
 * stage's real data is known - called the moment a stage arrives (both the
 * historical all-at-once path and the live per-event path), NOT lazily
 * inside `stageDetail`. A card can be expanded in any order (a user might
 * open "extraction" before ever opening "features"), so anything a detail
 * renderer needs from an EARLIER stage has to already be in `ctx` by the
 * time that click happens, not deferred until that earlier stage's own
 * card happens to get expanded too. */
function updateCtxFromStage(ctx, stage) {
  if (stage.name === 'extraction' && stage.data?.landmarks) ctx.landmarks = stage.data.landmarks;
  if (stage.name === 'features' && stage.status !== 'running') {
    ctx.fps = stage.data.fps;
    ctx.features = stage.data.features;
  }
  if (stage.name === 'phases' && stage.status !== 'running') ctx.phases = stage.data.phases;
}

/** Dispatches a completed stage to whichever detail renderer understands its
 * `data` shape; anything unhandled falls back to `kvTable` so nothing is
 * ever a dead end. Reads (never sets) `ctx` - see `updateCtxFromStage`.
 * Async: several cases capture a still from the shared grabber video
 * (`grabStill`), which needs a seek to complete first - see stageCard's
 * own click handler for how the "Generating preview…" gap is shown. */
async function stageDetail(stage, ctx) {
  switch (stage.name) {
    case 'extraction':
      return el('div', null, [
        kvTable(stage.data, ['landmarks']),
        scrubPlayer(ctx.videoUrl, stage.data.landmarks, ctx.fps),
      ]);
    case 'canonicalize':
      return el('div', null, [kvTable(stage.data), yawCompass(stage.data.yawDegrees)]);
    case 'laterality': {
      const still = await grabStill(ctx, representativeFrameIdx(ctx), { emphasizeSide: stage.data.side });
      return el('div', null, [kvTable(stage.data), stillFigure(still, `${stage.data.side} emphasized`)]);
    }
    case 'validity':
    case 'lateralityConfidence': {
      const still = await grabStill(ctx, representativeFrameIdx(ctx));
      return el('div', null, [kvTable(stage.data, ['message']), stillFigure(still, 'representative frame')]);
    }
    case 'releaseIsRaise': {
      const [setupStill, releaseStill] = await Promise.all([grabStill(ctx, ctx.phases?.setup), grabStill(ctx, ctx.phases?.release)]);
      return el('div', null, [
        kvTable(stage.data, ['message']),
        el('div', 'stills-row compare-row', [stillFigure(setupStill, 'setup'), stillFigure(releaseStill, 'release')]),
      ]);
    }
    case 'features':
      return el('div', null, [
        el('div', 'meta', [`fps: ${fmt(stage.data.fps, 2)}`]),
        featureChart(stage.data.features, ctx.phases),
      ]);
    case 'phases': {
      const stills = await grabPhaseStills(ctx, stage.data.phases);
      return el('div', null, [
        kvTable(stage.data.phases),
        ctx.features ? featureChart(ctx.features, stage.data.phases) : null,
        phaseStillsRow(stills),
      ]);
    }
    case 'metrics': {
      const stills = ctx.phases ? await grabPhaseStills(ctx, ctx.phases) : null;
      return el('div', null, [metricsTable(stage.data.metrics), stills ? phaseStillsRow(stills) : null]);
    }
    case 'diff': {
      const stills = ctx.phases ? await grabPhaseStills(ctx, ctx.phases) : null;
      return el('div', null, [diffTable(stage.data.diffs, stage.data.bands), stills ? phaseStillsRow(stills) : null]);
    }
    case 'feedback': {
      const d = stage.data;
      const nodes = [el('div', 'overall-feedback', [`${d.source === 'claude' ? 'Claude' : 'Fallback'}: ${d.overallFeedback}`])];
      if (d.progressNote) nodes.push(el('div', 'progress-note', [`Progress: ${d.progressNote}`]));
      for (const [phase, pf] of Object.entries(d.perPhaseFeedback ?? {})) {
        // NOT covered by any tsconfig/typecheck/test - this file is plain JS
        // with no build step watching it, which is exactly how this block
        // went blind to the 2026-09-10 per-phase-coaching payload
        // (severity/headline/observation/whyItMatters/correction) while
        // still rendering `pf.feedback` with no error anywhere. Update this
        // by hand whenever coach's PhaseFeedback shape changes.
        const headline = pf.headline ?? pf.feedback;
        nodes.push(el('div', 'phase-block', [
          el('h4', null, [
            phase,
            pf.severity ? el('span', 'meta', [` [${pf.severity}]`]) : null,
            pf.priorityJoint ? el('span', 'joint', [` → ${pf.priorityJoint}`]) : null,
          ]),
          el('p', null, [headline]),
          pf.observation ? el('p', null, [el('strong', null, ['observation: ']), pf.observation]) : null,
          pf.whyItMatters ? el('p', null, [el('strong', null, ['why it matters: ']), pf.whyItMatters]) : null,
          pf.correction ? el('p', null, [el('strong', null, ['correction: ']), pf.correction]) : null,
        ]));
      }
      if (d.drillNames?.length) {
        nodes.push(el('div', 'drills', d.drillNames.map((name) => el('span', 'drill-chip', [name]))));
      }
      return el('div', null, nodes);
    }
    case 'rendering':
      return stillsRow(stage.data.stillUrls, phasesInMotionOrder(ctx.phases));
    default:
      return kvTable(stage.data);
  }
}

function stageCard(stage, ctx) {
  const card = el('div', `stage-card status-${stage.status}`);
  const header = el('div', 'stage-card-header', [
    el('span', 'stage-icon', [STATUS_ICON[stage.status] ?? '?']),
    el('span', 'stage-label', [stage.label]),
    el('span', 'stage-summary', [stage.summary]),
  ]);
  const detail = el('div', 'stage-card-detail');
  detail.style.display = 'none';
  header.addEventListener('click', async () => {
    if (stage.status === 'running') return; // nothing to show yet - see updateCtxFromStage's own note
    const open = detail.style.display !== 'none';
    detail.style.display = open ? 'none' : 'block';
    if (!open && detail.childElementCount === 0) {
      // Placeholder goes in synchronously (before the first `await` below)
      // so a second click while a still is still being captured sees
      // childElementCount > 0 and just toggles visibility, rather than
      // kicking off a second, redundant capture.
      detail.appendChild(el('p', 'meta', ['Generating preview…']));
      const content = await stageDetail(stage, ctx);
      detail.textContent = '';
      detail.appendChild(content);
    }
  });
  card.appendChild(header);
  card.appendChild(detail);
  return card;
}

/** Renders the full flowchart from a complete, already-fetched stage array
 * (historical reference clip / attempt). */
function renderFlowchart(container, stages, videoUrl) {
  container.textContent = '';
  // `container` itself (not a temporary wrapper) so ensureGrabber's hidden
  // <video> gets torn down automatically the next time this container is
  // cleared for a new selection, instead of needing its own cleanup path.
  const ctx = { videoUrl, container };
  // Populate ctx from every stage BEFORE building any card, so a card can
  // be expanded in any order (see updateCtxFromStage's own comment).
  for (const stage of stages) updateCtxFromStage(ctx, stage);
  const strip = el('div', 'flowchart');
  for (const stage of stages) strip.appendChild(stageCard(stage, ctx));
  container.appendChild(strip);
}

/** Live counterpart: builds the strip once, then `upsertStage` is called per
 * SSE event to append a new card or replace a 'running' placeholder with
 * its real result - same `stageCard`/`stageDetail` renderers as the
 * historical path, so a live run and a re-derived historical view look
 * identical once both are done. */
function createLiveFlowchart(container, videoUrl) {
  container.textContent = '';
  const ctx = { videoUrl, container };
  const strip = el('div', 'flowchart');
  container.appendChild(strip);
  const cardsByName = new Map();
  return {
    // A stage name arrives at most twice: once as the 'running' placeholder
    // (extraction only - see server.ts's handleLiveRun), once as the real
    // result. Replace in place so the card doesn't jump position; anything
    // new gets appended, which is always correct since stages only ever
    // arrive in pipeline order.
    upsertStage(stage) {
      updateCtxFromStage(ctx, stage);
      const card = stageCard(stage, ctx);
      const existing = cardsByName.get(stage.name);
      if (existing) existing.replaceWith(card);
      else strip.appendChild(card);
      cardsByName.set(stage.name, card);
    },
  };
}

// ---------------------------------------------------------------- references tab

async function renderReferencesList() {
  const container = document.getElementById('references-list');
  container.textContent = 'Loading…';
  let clips;
  try {
    clips = await getJson(`/api/reference-clips?skill=${encodeURIComponent(state.skill)}`);
  } catch (err) {
    showError(container, err);
    return;
  }
  container.textContent = '';
  if (clips.length === 0) {
    container.textContent = 'No reference clips for this skill yet.';
    return;
  }
  for (const clip of clips) {
    const row = el('div', 'item-row' + (clip.clipId === state.selectedReferenceId ? ' selected' : ''), [
      el('div', null, [clip.label ?? clip.clipId]),
      el('div', 'meta', [clip.extraction ? `side=${clip.extraction.side} fps=${fmt(clip.extraction.fps, 1)}` : 'no extraction yet']),
    ]);
    row.dataset.id = clip.clipId;
    row.addEventListener('click', () => selectReferenceClip(clip.clipId));
    container.appendChild(row);
  }
  if (!state.selectedReferenceId) selectReferenceClip(clips[0].clipId);
}

async function selectReferenceClip(clipId) {
  state.selectedReferenceId = clipId;
  document.querySelectorAll('#references-list .item-row').forEach((r) => r.classList.toggle('selected', r.dataset.id === clipId));

  const detail = document.getElementById('references-detail');
  detail.textContent = 'Loading…';
  let data;
  try {
    data = await getJson(`/api/reference-clips/${clipId}/stages?skill=${encodeURIComponent(state.skill)}`);
  } catch (err) {
    showError(detail, err);
    return;
  }
  detail.textContent = '';
  renderFlowchart(detail, data.stages, data.videoUrl);
}

// ---------------------------------------------------------------- attempts tab

function attemptRow(a) {
  const row = document.createElement('div');
  row.className = 'item-row' + (a.evaluationId === state.selectedAttemptId ? ' selected' : '');
  row.dataset.id = a.evaluationId;
  const badge = `<span class="badge ${a.coachSource}">${a.coachSource}</span>`;
  row.innerHTML = `
    <div>${new Date(a.createdAt).toLocaleString()} ${badge}</div>
    <div class="meta">${a.inBand}/${a.total} in band</div>
  `;
  row.addEventListener('click', () => selectAttempt(a.evaluationId));
  return row;
}

async function renderAttemptsList() {
  const container = document.getElementById('attempts-list');
  container.textContent = 'Loading…';
  try {
    state.attempts = await getJson(`/api/attempts?skill=${encodeURIComponent(state.skill)}`);
  } catch (err) {
    showError(container, err);
    return;
  }
  container.textContent = '';
  if (state.attempts.length === 0) {
    container.textContent = 'No attempts for this skill yet.';
    return;
  }
  for (const a of state.attempts) container.appendChild(attemptRow(a));
  if (!state.selectedAttemptId) selectAttempt(state.attempts[0].evaluationId);
}

async function selectAttempt(evaluationId) {
  state.selectedAttemptId = evaluationId;
  document.querySelectorAll('#attempts-list .item-row').forEach((r) => r.classList.toggle('selected', r.dataset.id === evaluationId));

  const detail = document.getElementById('attempts-detail');
  detail.textContent = 'Loading…';
  let data;
  try {
    data = await getJson(`/api/attempts/${evaluationId}/stages?skill=${encodeURIComponent(state.skill)}`);
  } catch (err) {
    showError(detail, err);
    return;
  }
  detail.textContent = '';
  renderFlowchart(detail, data.stages, data.videoUrl);
}

// ---------------------------------------------------------------- live run tab

/** Shared by the file input's own 'change' handler and the skill-select's
 * 'change' handler (loadSkills, below) - previously duplicated in both
 * places. */
function updateLiveRunButtonState() {
  const fileInput = document.getElementById('live-file');
  document.getElementById('live-run-btn').disabled = !fileInput.files?.length || !state.skill;
}

function setupLiveRun() {
  const fileInput = document.getElementById('live-file');
  const runBtn = document.getElementById('live-run-btn');
  const statusEl = document.getElementById('live-run-status');
  const detail = document.getElementById('live-run-detail');
  // The previous run's blob URL (if any) - revoked when a new run starts,
  // since URL.createObjectURL is otherwise never released and leaks for the
  // life of the page across repeated live-runs in one session.
  let currentBlobUrl = null;

  fileInput.addEventListener('change', updateLiveRunButtonState);

  runBtn.addEventListener('click', async () => {
    const file = fileInput.files?.[0];
    if (!file || !state.skill) return;
    runBtn.disabled = true;
    statusEl.textContent = 'Uploading and running…';
    detail.textContent = '';

    if (currentBlobUrl) URL.revokeObjectURL(currentBlobUrl);
    currentBlobUrl = URL.createObjectURL(file);
    const flowchart = createLiveFlowchart(detail, currentBlobUrl);

    try {
      const url = `/api/live-run?skill=${encodeURIComponent(state.skill)}&filename=${encodeURIComponent(file.name)}`;
      const res = await fetch(url, { method: 'POST', body: file });
      if (!res.ok) {
        // Rejected before the SSE stream ever started (e.g. the extension
        // allowlist) - a plain JSON error body, not an SSE one.
        const body = await res.json().catch(() => ({}));
        throw new Error(body.error || `request failed: ${res.status}`);
      }
      if (!res.body) throw new Error('streaming not supported in this browser');

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const parts = buffer.split('\n\n');
        buffer = parts.pop() ?? '';
        for (const part of parts) {
          const line = part.split('\n').find((l) => l.startsWith('data: '));
          if (!line) continue;
          const event = JSON.parse(line.slice('data: '.length));
          if (event.event === 'started') {
            statusEl.textContent = `Running (clip ${event.clipId})…`;
          } else if (event.event === 'done') {
            statusEl.textContent = event.ok ? 'Done - saved as a real attempt.' : `Stopped: ${event.reason}`;
            if (event.ok && event.evaluationId) {
              const link = el('button', 'link-button', ['View in Attempts tab']);
              link.addEventListener('click', async () => {
                document.querySelector('.tab-btn[data-tab="attempts"]').click();
                // renderAttemptsList() only auto-selects when nothing is
                // selected yet, so explicitly select this one afterward
                // rather than relying on that default (it would otherwise
                // just re-select whatever's first in the refreshed list).
                await renderAttemptsList();
                await selectAttempt(event.evaluationId);
              });
              detail.appendChild(link);
            }
          } else if (event.event === 'error') {
            statusEl.textContent = `Error: ${event.message}`;
          } else if (event.name) {
            flowchart.upsertStage(event);
          }
        }
      }
    } catch (err) {
      statusEl.textContent = `Error: ${err instanceof Error ? err.message : String(err)}`;
    } finally {
      runBtn.disabled = false;
    }
  });
}

// ---------------------------------------------------------------- side-by-side compare

/** Where each phase sits on the shared 0..1 scrub track. Even spacing, NOT
 * proportional to real elapsed time: the point of this view is that both
 * clips show the same MOMENT OF THE MOTION at the same slider position, and
 * two athletes spend wildly different amounts of wall-clock time between any
 * two phases. Locking to phase is what makes the comparison meaningful -
 * a raw frame-index scrub would drift apart immediately, since the clips
 * differ in length, fps and tempo. */
function phaseAnchorsFor(phases) {
  const names = phasesInMotionOrder(phases);
  if (names.length < 2) return null; // nothing to interpolate between
  return names.map((phase, i) => ({ phase, at: i / (names.length - 1) }));
}

/** Maps shared progress (0..1) to one clip's own frame index, interpolating
 * linearly between that clip's phase frames. Falls back to a plain linear
 * sweep when phase detection didn't run or a phase frame is missing, so the
 * view still works on a clip the pipeline bailed on. */
function frameForProgress(progress, phases, frameCount, anchors) {
  if (!phases || !anchors) return Math.round(progress * Math.max(0, frameCount - 1));
  const segments = anchors.length - 1;
  const scaled = Math.min(Math.max(progress, 0), 1) * segments;
  const index = Math.min(Math.floor(scaled), segments - 1);
  const t = scaled - index;
  const from = phases[anchors[index].phase];
  const to = phases[anchors[index + 1].phase];
  if (typeof from !== 'number' || typeof to !== 'number') {
    return Math.round(progress * Math.max(0, frameCount - 1));
  }
  const frame = Math.round(from + t * (to - from));
  return Math.min(Math.max(frame, 0), Math.max(0, frameCount - 1));
}

/** Nearest phase label for a progress value - what the readout names. */
function phaseAtProgress(progress, anchors) {
  let best = anchors[0];
  for (const anchor of anchors) {
    if (Math.abs(anchor.at - progress) < Math.abs(best.at - progress)) best = anchor;
  }
  return best.phase;
}

/** Collapses a stage array into the handful of things this view needs.
 * Reuses `updateCtxFromStage` rather than re-deriving, so compare and the
 * per-stage cards can never disagree about which landmarks a clip has. */
function sideFromStages(label, stages, videoUrl) {
  const ctx = { videoUrl };
  for (const stage of stages) updateCtxFromStage(ctx, stage);
  const metricsStage = stages.find((s) => s.name === 'metrics' && s.status !== 'running');
  return {
    label,
    videoUrl,
    landmarks: ctx.landmarks ?? [],
    fps: ctx.fps,
    phases: ctx.phases ?? null,
    metrics: metricsStage?.data?.metrics ?? null,
  };
}

/** One video + skeleton overlay, driven externally by progress rather than
 * owning its own slider - the whole point is that both sides move together. */
function compareSide(side, anchors) {
  const wrap = el('div', 'compare-side', [el('div', 'compare-side-label', [side.label])]);
  const stage = el('div', 'scrub-stage');
  const video = document.createElement('video');
  video.className = 'scrub-video';
  // Only ever assign a real URL. `video.src = null` stringifies to "null",
  // which the browser resolves against this origin and actually requests - a
  // guaranteed 404 that renders as a dead player with nothing saying why.
  // A clip whose Storage object is gone is a NORMAL state here (an
  // interrupted upload, or a verification run that deleted its object but
  // left its rows behind), which is why `scrubPlayer` already says so
  // instead of showing a blank box; this view was the one that didn't.
  if (side.videoUrl) video.src = side.videoUrl;
  video.muted = true;
  video.playsInline = true;
  const canvas = document.createElement('canvas');
  canvas.className = 'scrub-canvas';
  stage.appendChild(video);
  stage.appendChild(canvas);
  wrap.appendChild(stage);
  // The skeleton still draws without the video: landmarks come from
  // pose_extractions, and draw()'s `video.videoWidth || 360` fallback plus
  // show()'s `readyState >= 1` guard already tolerate a video that never
  // loads. So the phase-locked comparison keeps working on one side.
  if (!side.videoUrl) wrap.appendChild(el('p', 'empty-state', ['No video for this clip — skeleton only.']));
  const caption = el('div', 'meta compare-side-caption', ['—']);
  wrap.appendChild(caption);

  const ctx2d = canvas.getContext('2d');

  function draw(frameIdx) {
    const width = video.videoWidth || 360;
    const height = video.videoHeight || 640;
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
    ctx2d.clearRect(0, 0, width, height);
    drawSkeleton(ctx2d, side.landmarks[frameIdx], width, height);
  }

  function show(progress) {
    const frameIdx = frameForProgress(progress, side.phases, side.landmarks.length, anchors);
    const fl = side.landmarks[frameIdx];
    caption.textContent = `frame ${frameIdx}`
      + (fl && typeof fl.timestampMs === 'number' ? ` (${(fl.timestampMs / 1000).toFixed(2)}s)` : '')
      + (fl && !fl.detected ? ' — not detected' : '');
    if (side.fps && video.readyState >= 1) video.currentTime = frameIdx / side.fps;
    draw(frameIdx);
  }

  video.addEventListener('loadedmetadata', () => show(wrap.dataset.progress ? Number(wrap.dataset.progress) : 0));
  video.addEventListener('seeked', () => draw(frameForProgress(Number(wrap.dataset.progress ?? 0), side.phases, side.landmarks.length, anchors)));

  return { node: wrap, show, setProgress: (p) => { wrap.dataset.progress = String(p); } };
}

/** Attempt metrics beside the reference band, so the numbers behind the two
 * pictures are visible without leaving the view. Only the metrics measured
 * at the currently-scrubbed phase are highlighted. */
function compareMetricsTable(attemptMetrics, referenceMetrics, band, activePhase) {
  const table = document.createElement('table');
  table.className = 'metrics';
  table.innerHTML = '<thead><tr><th>metric</th><th>phase</th><th class="num">attempt</th><th class="num">reference</th><th class="num">band</th><th>conf</th><th class="num">clips</th></tr></thead>';
  const tbody = document.createElement('tbody');
  for (const [name, m] of Object.entries(attemptMetrics ?? {})) {
    const refValue = referenceMetrics?.[name]?.value;
    const bandEntry = band?.metrics?.[name];
    const range = bandEntry ? `[${fmt(bandEntry.range[0], 1)}, ${fmt(bandEntry.range[1], 1)}]` : '—';
    const inBand = bandEntry ? m.value >= bandEntry.range[0] && m.value <= bandEntry.range[1] : null;
    const confidence = bandEntry?.confidence ?? '—';
    // How many reference clips this band was aggregated from. Sits next to
    // confidence because it is usually the REASON for it: under 3 clips every
    // metric reads 'low' by construction, since a sample that small carries
    // no usable spread. Without this number "low" looks like a property of
    // the metric rather than of how little data defines it.
    const nClips = typeof bandEntry?.nClips === 'number' ? bandEntry.nClips : '—';
    const tr = document.createElement('tr');
    if (m.phase === activePhase) tr.className = 'compare-active-phase';
    tr.innerHTML = `
      <td>${name}</td>
      <td>${m.phase}</td>
      <td class="num ${inBand === null ? '' : inBand ? 'in-band' : 'out-of-band'}">${fmt(m.value, 2)}</td>
      <td class="num">${fmt(refValue, 2)}</td>
      <td class="num">${range}</td>
      <td class="${confidence === 'low' ? 'out-of-band' : confidence === 'ok' ? 'in-band' : 'meta'}">${confidence}</td>
      <td class="num ${typeof nClips === 'number' && nClips < 3 ? 'out-of-band' : ''}">${nClips}</td>
    `;
    tbody.appendChild(tr);
  }
  table.appendChild(tbody);
  return table;
}

function comparePlayer(attempt, reference, band) {
  const wrap = el('div', 'compare-player');
  // Both sides are the same skill, so one anchor list drives both - built from
  // whichever clip actually resolved phases, so a bailed-out attempt can still
  // be scrubbed against a good reference.
  const anchors = phaseAnchorsFor(attempt.phases) ?? phaseAnchorsFor(reference.phases);
  const left = compareSide(attempt, anchors);
  const right = compareSide(reference, anchors);
  wrap.appendChild(el('div', 'compare-stages', [left.node, right.node]));

  const slider = document.createElement('input');
  slider.type = 'range';
  slider.min = '0';
  slider.max = '1000'; // fine-grained; the real resolution is each clip's own frame count
  slider.value = '0';
  slider.className = 'compare-slider';
  wrap.appendChild(slider);

  const ticks = el('div', 'compare-ticks', (anchors ?? []).map((a) => {
    const button = el('button', 'compare-tick', [a.phase]);
    button.addEventListener('click', () => {
      slider.value = String(Math.round(a.at * 1000));
      update();
    });
    return button;
  }));
  wrap.appendChild(ticks);

  const label = el('div', 'meta compare-label', [anchors ? `phase: ${anchors[0].phase}` : 'no phases detected']);
  wrap.appendChild(label);
  const tableHost = el('div', 'compare-metrics-host');
  wrap.appendChild(tableHost);

  function update() {
    const progress = Number(slider.value) / 1000;
    // Null anchors (phase detection bailed) leaves the slider a plain linear
    // sweep - frameForProgress already falls back - with nothing to name.
    const phase = anchors ? phaseAtProgress(progress, anchors) : null;
    label.textContent = phase ? `phase: ${phase}` : 'no phases detected';
    left.setProgress(progress);
    right.setProgress(progress);
    left.show(progress);
    right.show(progress);
    tableHost.textContent = '';
    tableHost.appendChild(compareMetricsTable(attempt.metrics, reference.metrics, band, phase));
  }

  slider.addEventListener('input', update);
  update();
  return wrap;
}

async function renderCompare() {
  const detail = document.getElementById('compare-detail');
  const attemptId = document.getElementById('compare-attempt').value;
  const referenceId = document.getElementById('compare-reference').value;
  if (!attemptId || !referenceId) return;
  detail.textContent = 'Loading…';
  try {
    const skill = encodeURIComponent(state.skill);
    const [attemptRes, referenceRes, band] = await Promise.all([
      getJson(`/api/attempts/${attemptId}/stages?skill=${skill}`),
      getJson(`/api/reference-clips/${referenceId}/stages?skill=${skill}`),
      getJson(`/api/reference-band?skill=${skill}`).catch(() => null),
    ]);
    const attempt = sideFromStages('Your attempt', attemptRes.stages, attemptRes.videoUrl);
    const reference = sideFromStages('Reference clip', referenceRes.stages, referenceRes.videoUrl);
    detail.textContent = '';
    if (!attempt.landmarks.length || !reference.landmarks.length) {
      detail.appendChild(el('p', 'empty-state', ['One of these clips has no extracted landmarks — nothing to compare.']));
      return;
    }
    detail.appendChild(comparePlayer(attempt, reference, band));
  } catch (err) {
    showError(detail, err);
  }
}

async function setupCompareTab() {
  const attemptSelect = document.getElementById('compare-attempt');
  const referenceSelect = document.getElementById('compare-reference');
  attemptSelect.addEventListener('change', renderCompare);
  referenceSelect.addEventListener('change', renderCompare);
}

async function refreshCompareLists() {
  const attemptSelect = document.getElementById('compare-attempt');
  const referenceSelect = document.getElementById('compare-reference');
  const detail = document.getElementById('compare-detail');
  try {
    const skill = encodeURIComponent(state.skill);
    const [attempts, clips] = await Promise.all([
      getJson(`/api/attempts?skill=${skill}`),
      getJson(`/api/reference-clips?skill=${skill}`),
    ]);
    attemptSelect.innerHTML = '';
    for (const a of attempts) {
      const opt = document.createElement('option');
      opt.value = a.evaluationId;
      opt.textContent = `${new Date(a.createdAt).toLocaleString()} (${a.inBand}/${a.total} in band)`;
      attemptSelect.appendChild(opt);
    }
    referenceSelect.innerHTML = '';
    for (const c of clips) {
      const opt = document.createElement('option');
      opt.value = c.clipId;
      opt.textContent = c.label ?? c.clipId;
      referenceSelect.appendChild(opt);
    }
    if (!attempts.length || !clips.length) {
      detail.textContent = '';
      detail.appendChild(el('p', 'empty-state', [
        `Need at least one attempt and one reference clip for this skill (have ${attempts.length} and ${clips.length}).`,
      ]));
      return;
    }
    await renderCompare();
  } catch (err) {
    showError(detail, err);
  }
}

// ---------------------------------------------------------------- shell

async function loadSkills() {
  const select = document.getElementById('skill-select');
  const skills = await getJson('/api/skills');
  select.innerHTML = '';
  for (const skill of skills) {
    const opt = document.createElement('option');
    opt.value = skill;
    opt.textContent = skill;
    select.appendChild(opt);
  }
  // `?skill=` picks the starting skill. The server has always read that
  // parameter on its own API routes, so a link like
  // /?skill=volleyball-spike looked like it worked and silently showed
  // whichever skill sorted first instead (basketball). An unknown or absent
  // value falls back to the first, as before.
  const requested = new URLSearchParams(window.location.search).get('skill');
  state.skill = (requested && skills.includes(requested) ? requested : skills[0]) ?? null;
  if (state.skill) select.value = state.skill;
  select.addEventListener('change', () => {
    state.skill = select.value;
    state.selectedAttemptId = null;
    state.selectedReferenceId = null;
    // Keep the URL honest, so a reload or a copied link lands on the same
    // skill rather than back on the first one.
    const url = new URL(window.location.href);
    url.searchParams.set('skill', state.skill);
    window.history.replaceState({}, '', url);
    updateLiveRunButtonState();
    refreshActiveTab();
  });
}

function refreshActiveTab() {
  if (!state.skill) return;
  if (state.tab === 'references') renderReferencesList();
  else if (state.tab === 'attempts') renderAttemptsList();
  // Compare rebuilds both dropdowns from scratch on every entry rather than
  // caching: the Live run tab can persist a brand-new attempt at any time,
  // and a stale attempt list is the one thing that makes this view look
  // broken (you pick the run you just did and it isn't there).
  else if (state.tab === 'compare') refreshCompareLists();
}

function setupTabs() {
  document.querySelectorAll('.tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.tab-btn').forEach((b) => b.classList.remove('active'));
      document.querySelectorAll('.tab-panel').forEach((p) => p.classList.remove('active'));
      btn.classList.add('active');
      document.getElementById(`tab-${btn.dataset.tab}`).classList.add('active');
      state.tab = btn.dataset.tab;
      refreshActiveTab();
    });
  });
}

(async function init() {
  setupTabs();
  setupLiveRun();
  setupCompareTab();
  try {
    await loadSkills();
  } catch (err) {
    // The entry point's own failure (e.g. the server is down, or Supabase
    // is unreachable) - without this, a failed loadSkills() left the whole
    // page silently inert: no skills in the dropdown, nothing else ever ran.
    showError(document.querySelector('main'), err);
    return;
  }
  refreshActiveTab();
})();
