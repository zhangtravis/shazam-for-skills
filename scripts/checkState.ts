// Enforces the coordination protocol described in docs/decisions/0007-*.md.
//
// The previous build's handoff doc failed for reasons that are all mechanically
// checkable: it grew unbounded, its entries sprawled, and literal merge-conflict
// markers were committed into it FOUR separate times. A protocol that depends on
// two humans (and two agents) remembering it is not a protocol. This script is
// what turns it into one.
//
// Run: npm run check-state   (from scripts/)   -- also runs in CI.
// Exits non-zero with an actionable message on any violation.

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const REPO_ROOT = path.resolve(import.meta.dirname, '..');

const STATE_MAX_LINES = 60;
const SESSION_NOTES_MAX_ENTRIES = 15;

// Built at runtime rather than written literally, so this file can never match
// its own conflict-marker check.
const CONFLICT_MARKERS = ['<'.repeat(7), '='.repeat(7), '>'.repeat(7)];

const failures: string[] = [];

function fail(message: string): void {
  failures.push(message);
}

/**
 * Tracked AND new-but-not-ignored files, relative to the repo root. `--others
 * --exclude-standard` is what catches a marker in a file that has been created
 * but not yet `git add`ed — the exact window in which a bad file gets committed.
 */
function trackedTextFiles(): string[] {
  const out = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
  });
  return out
    .split('\0')
    .filter(Boolean)
    .filter((f) => !/\.(png|jpg|jpeg|gif|mp4|mov|task|ico|woff2?)$/i.test(f));
}

/**
 * A conflict marker is only a marker at the start of a line. Anchoring matters:
 * prose legitimately contains "=======" mid-line, and flagging that would train
 * everyone to ignore this check, which is worse than not having it.
 */
function checkConflictMarkers(): void {
  for (const file of trackedTextFiles()) {
    const abs = path.join(REPO_ROOT, file);
    let content: string;
    try {
      content = fs.readFileSync(abs, 'utf8');
    } catch {
      continue; // deleted-but-tracked during a rebase; not this script's problem
    }
    content.split('\n').forEach((line, i) => {
      if (CONFLICT_MARKERS.some((marker) => line.startsWith(marker))) {
        fail(`${file}:${i + 1} contains a merge-conflict marker. Resolve it; never commit one.`);
      }
    });
  }
}

function readIfPresent(relPath: string): string | null {
  const abs = path.join(REPO_ROOT, relPath);
  return fs.existsSync(abs) ? fs.readFileSync(abs, 'utf8') : null;
}

/**
 * STATE.md answers "what is true right now" and is rewritten in place. The cap is
 * the whole point: a snapshot that grows is a changelog wearing a snapshot's name,
 * which is exactly how the previous handoff doc reached 557 lines.
 */
function checkStateDoc(): void {
  const content = readIfPresent('STATE.md');
  if (content === null) {
    fail('STATE.md is missing. It is the first thing every session reads.');
    return;
  }

  // Comment block holds the rules for humans/agents; it shouldn't count against them.
  const body = content.replace(/<!--[\s\S]*?-->/g, '');
  const lines = body.split('\n').filter((l) => l.trim() !== '').length;
  if (lines > STATE_MAX_LINES) {
    fail(
      `STATE.md has ${lines} non-blank lines (max ${STATE_MAX_LINES}). ` +
        `It is a snapshot, not a log — move history into SESSION-NOTES.md.`,
    );
  }

  if (!/\*\*Last updated:\*\*/.test(content)) {
    fail('STATE.md is missing its "**Last updated:**" line.');
  }
}

/**
 * SESSION-NOTES.md answers "what changed, and does it affect me". Prepend-only,
 * newest first. Bounded so a cold-start reader's cost never grows without limit.
 */
function checkSessionNotes(): void {
  const content = readIfPresent('SESSION-NOTES.md');
  if (content === null) {
    fail('SESSION-NOTES.md is missing. It is how the two of us stay in sync.');
    return;
  }

  const anchor = 'PREPEND NEW ENTRIES DIRECTLY BELOW THIS LINE';
  if (!content.includes(anchor)) {
    fail(`SESSION-NOTES.md lost its prepend anchor ("${anchor}"). Entries will scatter without it.`);
  }

  const entries = content.split('\n').filter((l) => /^## /.test(l));
  if (entries.length > SESSION_NOTES_MAX_ENTRIES) {
    fail(
      `SESSION-NOTES.md has ${entries.length} entries (max ${SESSION_NOTES_MAX_ENTRIES}). ` +
        `Move the oldest into docs/session-notes-archive.md.`,
    );
  }

  // "What this means for you" is the section that justifies this file existing
  // at all; everything else is recoverable from git log. An entry without it is
  // a changelog entry, and we already have a changelog.
  const newest = content.split(anchor)[1] ?? '';
  const newestEntry = newest.split(/^## /m)[1];
  if (newestEntry && !/What this means for you/i.test(newestEntry)) {
    fail(
      'The newest SESSION-NOTES.md entry has no "What this means for you" section. ' +
        'Write "nothing" if that is the honest answer, but write it.',
    );
  }
}

function checkClaudeMd(): void {
  if (readIfPresent('CLAUDE.md') === null) {
    fail('CLAUDE.md is missing. It is the only file an agent loads automatically.');
  }
}

checkConflictMarkers();
checkStateDoc();
checkSessionNotes();
checkClaudeMd();

if (failures.length > 0) {
  console.error(`\ncheckState: ${failures.length} problem(s)\n`);
  for (const f of failures) console.error(`  ✗ ${f}`);
  console.error('');
  process.exit(1);
}

console.log('checkState: ok');
