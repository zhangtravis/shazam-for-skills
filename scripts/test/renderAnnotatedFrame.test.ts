import { beforeEach, describe, expect, it, vi } from 'vitest';

// Every draw call is recorded, in call order, together with the context
// state (strokeStyle/fillStyle/lineWidth/current dash) at the moment it
// fired. `log`'s array order IS temporal call order - this is what lets the
// tests below assert draw ORDER (every stroke before every dot before the
// callout circle), not just call PRESENCE. `toHaveBeenCalledWith` alone
// cannot see order, and a strokes/dots/circles reordering bug is exactly
// the kind of regression this migration (scripts/renderAnnotatedFrame.ts
// drawing pipeline's plan instead of its own geometry) could introduce.
type LogEntry = {
  fn: 'moveTo' | 'lineTo' | 'arc' | 'stroke' | 'fill';
  args: number[];
  strokeStyle: string;
  fillStyle: string;
  lineWidth: number;
  dash: number[];
};

let currentDash: number[] = [];
let log: LogEntry[] = [];

function record(fn: LogEntry['fn'], args: number[]): void {
  log.push({ fn, args, strokeStyle: ctx.strokeStyle, fillStyle: ctx.fillStyle, lineWidth: ctx.lineWidth, dash: [...currentDash] });
}

const ctx = {
  drawImage: vi.fn(),
  beginPath: vi.fn(),
  moveTo: vi.fn((x: number, y: number) => record('moveTo', [x, y])),
  lineTo: vi.fn((x: number, y: number) => record('lineTo', [x, y])),
  stroke: vi.fn(() => record('stroke', [])),
  arc: vi.fn((x: number, y: number, r: number, start: number, end: number) => record('arc', [x, y, r, start, end])),
  fill: vi.fn(() => record('fill', [])),
  setLineDash: vi.fn((dash: number[]) => {
    currentDash = dash;
  }),
  strokeStyle: '',
  fillStyle: '',
  lineWidth: 0,
};

vi.mock('canvas', () => ({
  loadImage: vi.fn(async () => ({ width: 100, height: 200 })),
  createCanvas: vi.fn(() => ({ getContext: () => ctx, toBuffer: () => Buffer.from('png') })),
}));
vi.mock('node:fs', () => ({ default: { writeFileSync: vi.fn(), rmSync: vi.fn() } }));
vi.mock('node:child_process', () => ({ execFile: vi.fn((_cmd, _args, cb) => cb(null, '', '')) }));

import { renderAnnotatedFrame } from '../renderAnnotatedFrame';
import { LEFT_SHOULDER, OVERLAY_STYLE, RIGHT_ELBOW, RIGHT_SHOULDER, RIGHT_WRIST, type Landmark } from 'pipeline';

beforeEach(() => {
  log = [];
  currentDash = [];
  ctx.strokeStyle = '';
  ctx.fillStyle = '';
  ctx.lineWidth = 0;
  vi.clearAllMocks();
});

describe('renderAnnotatedFrame', () => {
  // ffmpeg's `-ss <seconds>` returns the first frame at or AFTER the seek,
  // so an instant inside frame N's own display window lands on N+1 - the
  // opposite of AVFoundation (measured both ways, 2026-09-16). Selecting by
  // decoded frame index is the one addressing scheme that means the same
  // thing as the landmark series' own frame numbering.
  it('grabs the still by decoded frame index, never by a seek timestamp', async () => {
    const { execFile } = await import('node:child_process');
    const landmarks = Array.from({ length: 33 }, () => [0.5, 0.25, 0, 1] as Landmark);
    await renderAnnotatedFrame({
      source: { kind: 'fromVideo', videoPath: '/clip.mp4', frameIndex: 12 },
      imageLandmarks: landmarks,
      side: 'right',
      priorityJoint: null,
      outPath: '/tmp/out.png',
    });
    const args = vi.mocked(execFile).mock.calls[0]![1] as string[];
    expect(args.join(' ')).toContain(String.raw`select=eq(n\,12)`);
    expect(args).not.toContain('-ss');
  });

  it("scales the plan's normalized coordinates by the real image size", async () => {
    const landmarks: Landmark[] = Array.from({ length: 33 }, () => [0.5, 0.25, 0, 1]);

    await renderAnnotatedFrame({
      source: { kind: 'fromVideo', videoPath: '/clip.mp4', frameIndex: 12 },
      imageLandmarks: landmarks,
      side: 'right',
      priorityJoint: null,
      outPath: '/out.png',
    });

    // 0.5 * 100 = 50, 0.25 * 200 = 50 - not the raw 0.5/0.25.
    expect(ctx.moveTo).toHaveBeenCalledWith(50, 50);
    expect(ctx.arc).toHaveBeenCalledWith(50, 50, 4, 0, 2 * Math.PI);
  });

  // A single fixture reused by the tests below: every landmark gets a
  // DISTINCT normalized coordinate (index i -> x=0.1+0.01*i, y=0.2+0.005*i),
  // so an index/connectivity bug (e.g. an edge drawn between the wrong two
  // landmarks) cannot hide behind identical points the way the uniform
  // fixture above would let it. With the mocked 100x200 image, landmark i
  // scales to exactly (10+i, 40+i) - easy to hand-verify per assertion.
  // RIGHT_WRIST is deliberately given visibility 0.1 (below
  // OVERLAY_STYLE.confidentVisibility=0.5): this is the historical "whole
  // far arm vanishes" bug's landmark (see renderAnnotatedFrame.ts's and
  // overlay.ts's header comments) - a regression that drops or fails to dim
  // a low-confidence landmark must fail the tests below.
  // Scaled coordinates are derived from the SAME normalized-value
  // expressions the fixture uses, rather than a separately hand-computed
  // formula (e.g. `10 + i`) - `point[0] * image.width` in floating point
  // does not always equal an algebraically-equal but differently-ordered
  // computation bit-for-bit, and this test needs exact equality, not
  // closeness, to pin down draw calls precisely.
  const normX = (i: number) => 0.1 + i * 0.01;
  const normY = (i: number) => 0.2 + i * 0.005;
  function makeMixedConfidenceLandmarks(): Landmark[] {
    return Array.from({ length: 33 }, (_, i) => [normX(i), normY(i), 0, i === RIGHT_WRIST ? 0.1 : 0.9] as Landmark);
  }
  const scaledX = (i: number) => normX(i) * 100;
  const scaledY = (i: number) => normY(i) * 200;

  async function renderMixed() {
    await renderAnnotatedFrame({
      source: { kind: 'fromVideo', videoPath: '/clip.mp4', frameIndex: 12 },
      imageLandmarks: makeMixedConfidenceLandmarks(),
      side: 'right',
      priorityJoint: 'elbow',
      outPath: '/out.png',
    });
  }

  it('draws every stroke, then every dot, then the callout circle last - never reordered, never interleaved', async () => {
    await renderMixed();

    const fillIndices = log.map((e, i) => (e.fn === 'fill' ? i : -1)).filter((i) => i >= 0);
    const strokeIndices = log.map((e, i) => (e.fn === 'stroke' ? i : -1)).filter((i) => i >= 0);
    expect(fillIndices.length).toBeGreaterThan(0);
    // >1 stroke call: 34 skeleton edges (dashed + solid passes) plus one
    // circle stroke - the circle's is the LAST stroke call, all the
    // skeleton edges' stroke calls come before every dot fill.
    expect(strokeIndices.length).toBeGreaterThan(1);

    const circleStrokeIndex = strokeIndices[strokeIndices.length - 1];
    const segmentStrokeIndices = strokeIndices.slice(0, -1);

    // The very last entry in the whole log is the callout circle's stroke -
    // nothing is drawn after it.
    expect(circleStrokeIndex).toBe(log.length - 1);
    // Every skeleton-edge stroke happens before every dot fill.
    expect(Math.max(...segmentStrokeIndices)).toBeLessThan(Math.min(...fillIndices));
    // Every dot fill happens before the callout circle's stroke.
    expect(Math.max(...fillIndices)).toBeLessThan(circleStrokeIndex);
  });

  it('keeps stroke width and joint/callout radii absolute pixels - never scaled by the (non-square) image size', async () => {
    await renderMixed();

    // If width/radius were ever scaled by image.width (100) or image.height
    // (200) - a plausible mistake since points ARE scaled - these would
    // come out as e.g. 300/600 or 400/5600 instead of the plan's own
    // absolute values.
    const strokeWidths = log.filter((e) => e.fn === 'stroke').map((e) => e.lineWidth);
    expect(strokeWidths.every((w) => w === OVERLAY_STYLE.lineWidth)).toBe(true);

    // Every arc call except the last is a joint dot; the circle (drawn
    // after every dot, per the order test above) is always the last one.
    const arcEntries = log.filter((e) => e.fn === 'arc');
    const dotRadii = arcEntries.slice(0, -1).map((e) => e.args[2]);
    expect(dotRadii.length).toBeGreaterThan(0);
    expect(dotRadii.every((r) => r === OVERLAY_STYLE.jointRadius)).toBe(true);

    const circleArc = arcEntries.at(-1)!;
    expect(circleArc.args[2]).toBe(OVERLAY_STYLE.calloutRadius);
  });

  it('never drops a low-confidence landmark - draws it dimmed and dashed instead of omitting it', async () => {
    await renderMixed();

    // The dashed, dimmed edge between RIGHT_ELBOW (confident) and
    // RIGHT_WRIST (visibility 0.1, below threshold) - one uncertain
    // endpoint makes the whole segment uncertain, per overlay.ts.
    const dimEdgeMoveTo = log.find(
      (e) => e.fn === 'moveTo' && e.args[0] === scaledX(RIGHT_ELBOW) && e.args[1] === scaledY(RIGHT_ELBOW) && e.dash.length > 0,
    );
    expect(dimEdgeMoveTo).toBeDefined();
    expect(dimEdgeMoveTo!.strokeStyle).toBe(OVERLAY_STYLE.telestratorDim);
    expect(dimEdgeMoveTo!.dash).toEqual(OVERLAY_STYLE.dash);
    const dimEdgeLineTo = log.find(
      (e) => e.fn === 'lineTo' && e.args[0] === scaledX(RIGHT_WRIST) && e.args[1] === scaledY(RIGHT_WRIST),
    );
    expect(dimEdgeLineTo).toBeDefined();

    // RIGHT_WRIST's own joint dot is still drawn - dimmed, not dropped.
    const dimDot = log.find(
      (e) => e.fn === 'arc' && e.args[0] === scaledX(RIGHT_WRIST) && e.args[1] === scaledY(RIGHT_WRIST) && e.args[2] === OVERLAY_STYLE.jointRadius,
    );
    expect(dimDot).toBeDefined();
    expect(dimDot!.fillStyle).toBe(OVERLAY_STYLE.chalkDim);

    // A confident edge (both shoulders, visibility 0.9) draws solid, full
    // color, no dash - the contrast case, proving the dim path isn't just
    // "always dashed."
    const confidentEdgeMoveTo = log.find(
      (e) => e.fn === 'moveTo' && e.args[0] === scaledX(LEFT_SHOULDER) && e.args[1] === scaledY(LEFT_SHOULDER) && e.dash.length === 0,
    );
    expect(confidentEdgeMoveTo).toBeDefined();
    expect(confidentEdgeMoveTo!.strokeStyle).toBe(OVERLAY_STYLE.telestrator);
    const confidentEdgeLineTo = log.find(
      (e) => e.fn === 'lineTo' && e.args[0] === scaledX(RIGHT_SHOULDER) && e.args[1] === scaledY(RIGHT_SHOULDER),
    );
    expect(confidentEdgeLineTo).toBeDefined();
  });

  it('draws the flaw-callout circle at the priority joint, solid, with the dash pattern reset before it', async () => {
    await renderMixed();

    const circleArc = log.filter((e) => e.fn === 'arc').at(-1)!;
    // side: 'right', priorityJoint: 'elbow' -> RIGHT_ELBOW.
    expect(circleArc.args).toEqual([scaledX(RIGHT_ELBOW), scaledY(RIGHT_ELBOW), OVERLAY_STYLE.calloutRadius, 0, 2 * Math.PI]);

    const circleStroke = log.at(-1)!;
    expect(circleStroke.fn).toBe('stroke');
    expect(circleStroke.strokeStyle).toBe(OVERLAY_STYLE.flag);
    // Solid: the setLineDash([]) reset between the skeleton pass and the
    // dot pass must still be in effect here - a regression that forgot the
    // reset (or that reordered the circle before it) would leave this
    // dashed instead.
    expect(circleStroke.dash).toEqual([]);
  });
});

it('writes the clean companion before drawing any pose strokes',async()=>{
 const fs=(await import('node:fs')).default;
 let strokesAtCleanWrite=-1;
 vi.mocked(fs.writeFileSync).mockImplementation((file)=>{if(file==='/clean.jpg')strokesAtCleanWrite=ctx.stroke.mock.calls.length;});
 ctx.stroke.mockClear();
 await renderAnnotatedFrame({source:{kind:'fromVideo',videoPath:'/video.mp4',frameIndex:0},imageLandmarks:Array.from({length:33},()=>[.5,.5,0,1]),side:'right',priorityJoint:'elbow',outPath:'/annotated.jpg',cleanOutPath:'/clean.jpg'});
 expect(strokesAtCleanWrite).toBe(0);expect(ctx.stroke).toHaveBeenCalled();
 expect(fs.writeFileSync).toHaveBeenCalledWith('/clean.jpg',expect.any(Buffer));
});
