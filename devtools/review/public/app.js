const PHASES = ['setup', 'dip', 'release', 'followThrough'];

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

function stillsRow(stillUrls) {
  const wrap = document.createElement('div');
  wrap.className = 'stills-row';
  for (const phase of PHASES) {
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

function diffTable(diffs) {
  const table = document.createElement('table');
  table.className = 'metrics';
  table.innerHTML = '<thead><tr><th>metric</th><th>phase</th><th class="num">user</th><th class="num">ref mean</th><th class="num">ref range</th><th class="num">Δ</th></tr></thead>';
  const tbody = document.createElement('tbody');
  for (const [name, d] of Object.entries(diffs ?? {})) {
    const tr = document.createElement('tr');
    const range = d.referenceRange ? `[${fmt(d.referenceRange[0], 1)}, ${fmt(d.referenceRange[1], 1)}]` : '—';
    tr.innerHTML = `
      <td class="${d.inBand ? 'in-band' : 'out-of-band'}">${name}</td>
      <td>${d.phase}</td>
      <td class="num">${fmt(d.userValue, 2)}</td>
      <td class="num">${fmt(d.referenceMean, 2)}</td>
      <td class="num">${range}</td>
      <td class="num ${d.inBand ? 'in-band' : 'out-of-band'}">${d.deltaFromMean > 0 ? '+' : ''}${fmt(d.deltaFromMean, 2)}</td>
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
    const shown = typeof value === 'number' ? fmt(value, 4) : Array.isArray(value) ? `[${value.length} items]` : JSON.stringify(value);
    tr.innerHTML = `<td>${key}</td><td class="num">${shown}</td>`;
    tbody.appendChild(tr);
  }
  table.appendChild(tbody);
  return table;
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

  const ctx = canvas.getContext('2d');

  function draw(frameIdx) {
    const width = video.videoWidth || 360;
    const height = video.videoHeight || 640;
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
    ctx.clearRect(0, 0, width, height);
    const fl = landmarks[frameIdx];
    if (!fl?.detected || !fl.image) return;
    const points = fl.image.map(([x, y]) => [x * width, y * height]);
    const visible = fl.image.map(([, , , v]) => v >= 0.5);
    ctx.strokeStyle = TELESTRATOR;
    ctx.lineWidth = 2;
    for (const [a, b] of POSE_CONNECTIONS) {
      if (!visible[a] || !visible[b]) continue;
      ctx.beginPath();
      ctx.moveTo(points[a][0], points[a][1]);
      ctx.lineTo(points[b][0], points[b][1]);
      ctx.stroke();
    }
    ctx.fillStyle = CHALK;
    points.forEach(([x, y], i) => {
      if (!visible[i]) return;
      ctx.beginPath();
      ctx.arc(x, y, 3, 0, 2 * Math.PI);
      ctx.fill();
    });
  }

  function seekAndDraw(frameIdx) {
    const fl = landmarks[frameIdx];
    label.textContent = `frame ${frameIdx}${fl ? ` (${(fl.timestampMs / 1000).toFixed(2)}s)` : ''}${fl && !fl.detected ? ' - not detected' : ''}`;
    if (fps && video.readyState >= 1) video.currentTime = frameIdx / fps;
    draw(frameIdx);
  }

  video.addEventListener('loadedmetadata', () => seekAndDraw(Number(slider.value)));
  video.addEventListener('seeked', () => draw(Number(slider.value)));
  slider.addEventListener('input', () => seekAndDraw(Number(slider.value)));

  return wrap;
}

// ---------------------------------------------------------------- feature time-series chart

/** Plain-canvas line chart, no library - elbowAngle/kneeAngle/wristYImage
 * across every frame, with the four phase frame indices marked once phase
 * detection has run. This is new: the old tool had no way to see a whole
 * clip's motion at once, only four isolated stills. */
function featureChart(features, phases) {
  const wrap = el('div', 'feature-chart-wrap');
  const canvas = document.createElement('canvas');
  canvas.className = 'feature-chart';
  canvas.width = 760;
  canvas.height = 220;
  wrap.appendChild(canvas);

  const series = [
    { key: 'elbowAngle', color: '#2f6fed' },
    { key: 'kneeAngle', color: '#1a8a4a' },
    { key: 'wristYImage', color: '#d1421a', scale: 100 },
  ];
  const legend = el('div', 'chart-legend', series.map((s) => el('span', 'legend-item', [
    el('span', 'legend-swatch', []),
    `${s.key}${s.scale ? ` (×${s.scale})` : ''}`,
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

  const allValues = [];
  for (const s of series) {
    for (const f of features) {
      if (f && typeof f[s.key] === 'number') allValues.push(f[s.key] * (s.scale ?? 1));
    }
  }
  const lo = Math.min(...allValues);
  const hi = Math.max(...allValues);
  const range = hi - lo || 1;

  const xFor = (i) => padding + (i / (n - 1)) * (w - 2 * padding);
  const yFor = (v) => h - padding - ((v - lo) / range) * (h - 2 * padding);

  ctx.strokeStyle = '#e2e2e6';
  ctx.strokeRect(padding, padding, w - 2 * padding, h - 2 * padding);

  for (const s of series) {
    ctx.strokeStyle = s.color;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    let started = false;
    features.forEach((f, i) => {
      if (!f || typeof f[s.key] !== 'number') return;
      const x = xFor(i);
      const y = yFor(f[s.key] * (s.scale ?? 1));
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
    for (const [phase, frameIdx] of Object.entries(phases)) {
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
 * ever a dead end. Reads (never sets) `ctx` - see `updateCtxFromStage`. */
function stageDetail(stage, ctx) {
  switch (stage.name) {
    case 'extraction':
      return el('div', null, [
        kvTable(stage.data, ['landmarks']),
        scrubPlayer(ctx.videoUrl, stage.data.landmarks, ctx.fps),
      ]);
    case 'canonicalize':
      return kvTable(stage.data);
    case 'laterality':
      return kvTable(stage.data);
    case 'validity':
    case 'lateralityConfidence':
    case 'releaseIsRaise':
      return kvTable(stage.data, ['message']);
    case 'features':
      return el('div', null, [
        el('div', 'meta', [`fps: ${fmt(stage.data.fps, 2)}`]),
        featureChart(stage.data.features, ctx.phases),
      ]);
    case 'phases':
      return el('div', null, [
        kvTable(stage.data.phases),
        ctx.features ? featureChart(ctx.features, stage.data.phases) : null,
      ]);
    case 'metrics':
      return metricsTable(stage.data.metrics);
    case 'diff':
      return diffTable(stage.data.diffs);
    case 'feedback': {
      const d = stage.data;
      const nodes = [el('div', 'overall-feedback', [`${d.source === 'claude' ? 'Claude' : 'Fallback'}: ${d.overallFeedback}`])];
      if (d.progressNote) nodes.push(el('div', 'progress-note', [`Progress: ${d.progressNote}`]));
      for (const [phase, pf] of Object.entries(d.perPhaseFeedback ?? {})) {
        nodes.push(el('div', 'phase-block', [
          el('h4', null, [phase, pf.priorityJoint ? el('span', 'joint', [` → ${pf.priorityJoint}`]) : null]),
          el('p', null, [pf.feedback]),
        ]));
      }
      if (d.drillNames?.length) {
        nodes.push(el('div', 'drills', d.drillNames.map((name) => el('span', 'drill-chip', [name]))));
      }
      return el('div', null, nodes);
    }
    case 'rendering':
      return stillsRow(stage.data.stillUrls);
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
  header.addEventListener('click', () => {
    if (stage.status === 'running') return; // nothing to show yet - see updateCtxFromStage's own note
    const open = detail.style.display !== 'none';
    detail.style.display = open ? 'none' : 'block';
    if (!open && detail.childElementCount === 0) {
      detail.appendChild(stageDetail(stage, ctx));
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
  const ctx = { videoUrl };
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
  const ctx = { videoUrl };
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
  state.skill = skills[0] ?? null;
  select.addEventListener('change', () => {
    state.skill = select.value;
    state.selectedAttemptId = null;
    state.selectedReferenceId = null;
    updateLiveRunButtonState();
    refreshActiveTab();
  });
}

function refreshActiveTab() {
  if (!state.skill) return;
  if (state.tab === 'references') renderReferencesList();
  else if (state.tab === 'attempts') renderAttemptsList();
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
