import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';

const available = process.platform === 'darwin' && spawnSync('swiftc', ['--version']).status === 0 && spawnSync('ffmpeg', ['-version']).status === 0;
it.skipIf(!available)('probes, exports and validates a real clip with the native upload helper', () => {
  const scratch = mkdtempSync(path.join(tmpdir(), 'video-upload-'));
  try {
    const source = path.join(scratch, 'source.mp4');
    const binary = path.join(scratch, 'tests');
    const portrait = path.join(scratch, 'portrait.mp4');
    execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=blue:s=2560x1440:r=30:d=0.4', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', source]);
    execFileSync('ffmpeg', ['-v', 'error', '-display_rotation', '90', '-i', source, '-c', 'copy', portrait]);
    const module = path.join(__dirname, '../modules/pose-extractor');
    execFileSync('swiftc', ['-parse-as-library', '-o', binary, path.join(module, 'ios/VideoUploadPreparation.swift'), path.join(module, 'tests/video-upload/main.swift')], { stdio: 'pipe' });
    const result = execFileSync(binary, [source, scratch, portrait], { encoding: 'utf8' });
    expect(result).toContain('all passed');
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}, 120_000);
