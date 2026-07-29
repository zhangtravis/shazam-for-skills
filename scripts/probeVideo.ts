// Thin ffprobe wrapper - fps/frame count come from here (ground truth),
// never assumed or inferred in-browser (see extract.html for the one place
// that has to fall back to an assumed 30fps, and why).
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export interface VideoProbe {
  fps: number;
  frameCount: number;
  width: number;
  height: number;
  durationSeconds: number;
}

interface FfprobeStream {
  r_frame_rate: string;
  nb_frames: string;
  width: number;
  height: number;
  duration: string;
}

export async function probeVideo(filePath: string): Promise<VideoProbe> {
  const { stdout } = await execFileAsync('ffprobe', [
    '-v', 'quiet',
    '-select_streams', 'v:0',
    '-print_format', 'json',
    '-show_streams',
    filePath,
  ]);
  const { streams } = JSON.parse(stdout) as { streams: FfprobeStream[] };
  const stream = streams[0];
  const [num, den] = stream.r_frame_rate.split('/').map(Number);
  return {
    fps: num / den,
    frameCount: parseInt(stream.nb_frames, 10),
    width: stream.width,
    height: stream.height,
    durationSeconds: parseFloat(stream.duration),
  };
}
