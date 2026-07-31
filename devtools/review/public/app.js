const PHASES = ['setup', 'dip', 'release', 'followThrough'];

const state = { skill: null, tab: 'references', attempts: [], selectedAttemptId: null };

async function getJson(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url} -> ${res.status}`);
  return res.json();
}

function fmt(n, digits = 1) {
  return typeof n === 'number' ? n.toFixed(digits) : '—';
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

// ---------------------------------------------------------------- references tab

async function renderReferences() {
  const container = document.getElementById('references-list');
  container.textContent = 'Loading…';
  const clips = await getJson(`/api/reference-clips?skill=${encodeURIComponent(state.skill)}`);
  container.textContent = '';
  if (clips.length === 0) {
    container.textContent = 'No reference clips for this skill yet.';
    return;
  }
  for (const clip of clips) {
    const card = document.createElement('div');
    card.className = 'card';
    const header = document.createElement('h3');
    header.textContent = clip.label ?? clip.clipId;
    card.appendChild(header);

    const meta = document.createElement('div');
    meta.className = 'meta';
    meta.textContent = clip.extraction
      ? `side=${clip.extraction.side}  fps=${fmt(clip.extraction.fps, 1)}  yaw=${fmt(clip.extraction.canonicalYawDegrees, 1)}°`
      : 'no extraction yet';
    card.appendChild(meta);

    card.appendChild(stillsRow(clip.stillUrls));
    if (clip.extraction) card.appendChild(metricsTable(clip.extraction.metrics));
    container.appendChild(card);
  }
}

// ---------------------------------------------------------------- attempts tab

function attemptRow(a) {
  const row = document.createElement('div');
  row.className = 'attempt-row' + (a.evaluationId === state.selectedAttemptId ? ' selected' : '');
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
  state.attempts = await getJson(`/api/attempts?skill=${encodeURIComponent(state.skill)}`);
  container.textContent = '';
  if (state.attempts.length === 0) {
    container.textContent = 'No attempts for this skill yet.';
    return;
  }
  for (const a of state.attempts) container.appendChild(attemptRow(a));
  if (!state.selectedAttemptId) selectAttempt(state.attempts[0].evaluationId);
}

function diffTable(diffs, referenceBand) {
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

async function selectAttempt(evaluationId) {
  state.selectedAttemptId = evaluationId;
  document.querySelectorAll('.attempt-row').forEach((el) => el.classList.toggle('selected', el.dataset.id === evaluationId));

  const detail = document.getElementById('attempt-detail');
  detail.textContent = 'Loading…';
  const data = await getJson(`/api/attempts/${evaluationId}?skill=${encodeURIComponent(state.skill)}`);
  detail.textContent = '';

  if (data.videoUrl) {
    const video = document.createElement('video');
    video.className = 'preview';
    video.src = data.videoUrl;
    video.controls = true;
    detail.appendChild(video);
  }

  detail.appendChild(stillsRow(data.stillUrls));

  const overall = document.createElement('div');
  overall.className = 'overall-feedback';
  overall.innerHTML = `<strong>${data.evaluation.coach_output.source === 'claude' ? 'Claude' : 'Fallback'}:</strong> ${data.evaluation.coach_output.overallFeedback}`;
  detail.appendChild(overall);

  if (data.evaluation.coach_output.progressNote) {
    const note = document.createElement('div');
    note.className = 'progress-note';
    note.innerHTML = `<strong>Progress:</strong> ${data.evaluation.coach_output.progressNote}`;
    detail.appendChild(note);
  }

  const phaseTitle = document.createElement('div');
  phaseTitle.className = 'section-title';
  phaseTitle.textContent = 'Per-phase feedback';
  detail.appendChild(phaseTitle);

  for (const [phase, pf] of Object.entries(data.evaluation.coach_output.perPhaseFeedback ?? {})) {
    const block = document.createElement('div');
    block.className = 'phase-block';
    block.innerHTML = `
      <h4>${phase}${pf.priorityJoint ? ` <span class="joint">→ ${pf.priorityJoint}</span>` : ''}</h4>
      <p>${pf.feedback}</p>
    `;
    detail.appendChild(block);
  }

  if (data.evaluation.coach_output.drillNames?.length) {
    const drillTitle = document.createElement('div');
    drillTitle.className = 'section-title';
    drillTitle.textContent = 'Drills';
    detail.appendChild(drillTitle);
    const drills = document.createElement('div');
    drills.className = 'drills';
    for (const name of data.evaluation.coach_output.drillNames) {
      const chip = document.createElement('span');
      chip.className = 'drill-chip';
      chip.textContent = name;
      drills.appendChild(chip);
    }
    detail.appendChild(drills);
  }

  const diffTitle = document.createElement('div');
  diffTitle.className = 'section-title';
  diffTitle.textContent = 'Measured diff vs. reference band';
  detail.appendChild(diffTitle);
  detail.appendChild(diffTable(data.evaluation.diffs, data.referenceBand));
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
    refreshActiveTab();
  });
}

function refreshActiveTab() {
  if (!state.skill) return;
  if (state.tab === 'references') renderReferences();
  else renderAttemptsList();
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
  await loadSkills();
  refreshActiveTab();
})();
