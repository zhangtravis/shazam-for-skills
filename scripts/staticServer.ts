// Static file server for the browser-based pose-extraction harness
// (extract.html) - serves the tasks-vision WASM bundle, the model file, and
// reference video clips same-origin.
//
// Serves from the repo root (one level up), not /scripts itself: npm
// workspaces hoist node_modules to the repo root, so /scripts has no local
// node_modules of its own to serve @mediapipe/tasks-vision from (see
// docs/DEPLOY.md).
//
// Must support HTTP Range requests (206 Partial Content): the extraction
// harness seeks within the video via `video.currentTime`, and browsers rely
// on range requests to do that - without 206 support, a seek can silently
// no-op (the 'seeked' event still fires, but the decoded frame doesn't
// change), which looks like every frame in a clip has identical landmarks.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

// Keys are lowercase; lookup lowercases the extension first. Real user
// attempt videos come off an iPhone as ".MOV" (uppercase), which a
// case-sensitive lookup misses - it then falls through to
// application/octet-stream, and iOS AVPlayer can refuse to play a video
// served under that type.
const MIME: Record<string, string> = {
  '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript',
  '.wasm': 'application/wasm', '.mp4': 'video/mp4', '.task': 'application/octet-stream',
  '.json': 'application/json', '.mov': 'video/quicktime', '.m4v': 'video/x-m4v', '.png': 'image/png',
  '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
};

/** Starts the server and returns it (listening) - factored out so
 * workers/mocapWorker.ts can run its own instance (a different port, since
 * it runs alongside `npm run server`'s own copy during local dev) rather
 * than depending on that one already being up. Called unconditionally at
 * the bottom of this file too, so `npm run server` behaves exactly as
 * before. */
/** A read error after the headers are sent cannot become a response code, but
 * it must not become an uncaught exception either - this server outlives many
 * requests (workers/mocapWorker.ts runs its own instance for the length of a
 * job). Log and destroy the one response instead of exiting the process. */
function pipeOrFail(stream: fs.ReadStream, res: http.ServerResponse) {
  stream.on('error', (err) => {
    console.error(`staticServer: read failed - ${(err as Error).message}`);
    res.destroy();
  });
  stream.pipe(res);
}

export function startStaticServer(port: number): http.Server {
  const server = http.createServer((req, res) => {
    const filePath = path.join(ROOT, decodeURIComponent((req.url ?? '/').split('?')[0]));
    fs.stat(filePath, (statErr, stat) => {
      if (statErr) {
        res.writeHead(404);
        res.end(`not found: ${filePath}`);
        return;
      }
      // fs.stat SUCCEEDS on a directory, so without this the code below
      // streams one - createReadStream then emits EISDIR asynchronously, and
      // an unhandled 'error' on a stream takes the whole process down. A
      // single stray request for a folder killed the dev server mid-run.
      if (stat.isDirectory()) {
        res.writeHead(404);
        res.end(`not a file: ${filePath}`);
        return;
      }
      const contentType = MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream';
      const range = req.headers.range;

      if (range) {
        const match = /bytes=(\d*)-(\d*)/.exec(range);
        const start = match?.[1] ? parseInt(match[1], 10) : 0;
        const end = match?.[2] ? parseInt(match[2], 10) : stat.size - 1;
        res.writeHead(206, {
          'Content-Type': contentType,
          'Content-Length': end - start + 1,
          'Content-Range': `bytes ${start}-${end}/${stat.size}`,
          'Accept-Ranges': 'bytes',
        });
        pipeOrFail(fs.createReadStream(filePath, { start, end }), res);
      } else {
        res.writeHead(200, { 'Content-Type': contentType, 'Content-Length': stat.size, 'Accept-Ranges': 'bytes' });
        pipeOrFail(fs.createReadStream(filePath), res);
      }
    });
  });
  server.listen(port, () => console.log(`serving ${ROOT} on http://localhost:${port}`));
  return server;
}

// Only auto-starts when run directly (`npm run server`) - importing this
// module (workers/mocapWorker.ts does) must NOT have the side effect of
// binding a port the importer didn't ask for.
if (import.meta.url === `file://${process.argv[1]}`) {
  startStaticServer(Number(process.env.EXTRACT_SERVER_PORT) || 8934);
}
