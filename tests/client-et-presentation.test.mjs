import assert from 'node:assert/strict';
import test from 'node:test';
import {
  traceReader,
  measurePresentation,
  presentationGaps,
  measureNetwork,
  measureGameFrames,
  measureThreadTime,
} from '../tools/client/et-presentation.mjs';

test('game thread CPU separates time spent drawing, other native work and inter-frame tasks', () => {
  const mark = (part, ts, tts) => ({ name: 'et-loop-' + part, pid: 1, tid: 2, ts, tts });
  const marks = [
    mark('start', 1000, 100),
    mark('draw', 2000, 800),
    mark('painted', 3000, 1200),
    mark('draw', 4000, 1600),
    mark('painted', 7000, 2200),
    mark('end', 8000, 2400),
    mark('start', 13000, 2800),
    mark('end', 14000, 3700),
    mark('start', 19000, 3800),
    mark('end', 19100, 3900),
  ];
  const frames = [{ phase: 'zoom' }, { phase: 'still' }, { phase: 'move' }];
  const summary = measureThreadTime(marks.slice().reverse(), frames);
  assert.equal(summary.all.count, 2);
  assert.equal(summary.missed165.count, 1);
  assert.equal(summary.missed165.offCpuMajority, 1);
  assert.deepEqual(summary.worst[0], {
    frame: 0,
    phase: 'still',
    elapsed: 12,
    cpu: 2.7,
    offCpu: 9.3,
    draw: 4,
    drawCpu: 1,
    otherMain: 3,
    otherMainCpu: 1.3,
    gap: 5,
    gapCpu: 0.4,
    misses: 1,
  });
  assert.equal(measureThreadTime([{ name: 'et-loop-start', ts: 1 }], frames).available, false);
  assert.throws(() => measureThreadTime(marks.slice(0, -1), frames), /match observed frames/);
  assert.throws(() => measureThreadTime(marks.slice(1), frames), /Nested draw/);
  assert.throws(
    () => measureThreadTime([...marks, { ...marks.at(-1), tid: 3 }], frames),
    /Mixed game/,
  );
});

test('a worker running at 165 cannot pass for native updates or missing HUD samples', () => {
  const frames = Array.from({ length: 165 }, () => ({
    dt: 1000 / 165,
    hudFps: 165,
    submissions: 1,
  }));
  assert.ok(measureGameFrames(frames).sustained165);
  for (const patch of [
    { dt: 2000 / 165 },
    { hudFps: undefined },
    { hudFps: 82.5 },
    { submissions: 0 },
  ]) {
    assert.equal(measureGameFrames(frames.map((f) => ({ ...f, ...patch }))).sustained165, false);
  }
  delete frames[80].hudFps;
  assert.equal(measureGameFrames(frames).sustained165, false);
  frames[80].hudFps = 165;
  frames[80].dt *= 2;
  assert.equal(measureGameFrames(frames).misses, 1);
  assert.equal(measureGameFrames(frames).sustained165, false);
});

test('large GPU diagnostics keep only selected events across arbitrary chunk boundaries', () => {
  const display = { name: 'Display::FrameDisplayed', ts: 100 };
  const complex = {
    name: 'Surface::CommitFrame',
    args: { list: [{ title: 'quoted " ]} and a slash \\' }] },
  };
  const mark = { name: 'et-zoom', ts: 199 };
  const json = JSON.stringify({
    traceEvents: [display, { name: 'Other' }, complex, mark],
    metadata: { ignored: true },
  });
  for (const size of [1, 2, 17, 1000]) {
    const reader = traceReader();
    for (let i = 0; i < json.length; i += size) reader.push(json.slice(i, i + size));
    assert.deepEqual(reader.finish(), [display, complex, mark]);
  }
  const partial = traceReader();
  partial.push(json.slice(0, -40));
  assert.throws(() => partial.finish(), /Incomplete/);
});

test('a compositor gap keeps duplicate counts and reports ordered events', () => {
  const { events } = fixture();
  assert.deepEqual(presentationGaps([], events), []);
  const before = events[398].ts;
  events.splice(400, 2);
  const raw = [
    { name: 'Swap throttled', ts: before + 6000 },
    { name: 'Surface::CommitFrame', ts: before + 100, dur: 12, args: { SurfaceId: 'test' } },
    { name: 'Swap throttled', ts: before - 1 },
    { name: 'Swap throttled', ts: before + 13000 },
  ];
  const [gap] = presentationGaps(raw, events);
  assert.equal(gap.missed, 1);
  assert.equal(gap.sameTime, 2);
  assert.equal(gap.timeline.length, 2);
  assert.deepEqual(gap.timeline[0], {
    name: 'Surface::CommitFrame',
    offsetMs: 0.1,
    durationMs: 0.012,
    surface: 'test',
  });
  assert.equal(gap.timeline[1].offsetMs, 6);
});

test('gap diagnostics retain preceding style updates and clip GPU process raster work', () => {
  const { events } = fixture();
  const before = events[398].ts;
  events.splice(400, 2);
  const data = {
    nodeName: 'DIV',
    reason: 'Attribute',
    extraData: 'hidden',
    stackTrace: [{ functionName: 'discoveryStatus' }],
  };
  const style = (delta) => ({
    name: 'StyleRecalcInvalidationTracking',
    ts: before + delta,
    args: { data },
  });
  const raster = (delta, dur) => ({
    name: 'RasterDecoderImpl::DoEndRasterCHROMIUM',
    ts: before + delta,
    dur,
  });
  const [gap] = presentationGaps(
    [
      style(-51000),
      style(-10000),
      style(13500),
      raster(-500, 700),
      raster(2000, 875),
      raster(14000, 100),
    ],
    events,
  );
  assert.deepEqual(gap.styles, [
    {
      offsetMs: -10,
      node: 'DIV',
      reason: 'Attribute',
      detail: 'hidden',
      origin: 'discoveryStatus',
    },
  ]);
  assert.deepEqual(gap.raster, { count: 2, totalMs: 1.075, longestMs: 0.875 });
});

test('socket costs are matched with the previous main loop and preserve empty intervals', () => {
  const x = measureNetwork([
    { phase: 'zoom', dt: 30, draw: 30, main: 50, socket: [[1, 1, 9, 10]] },
    {
      phase: 'move',
      dt: 110,
      draw: 11,
      main: 15,
      socket: [
        [40, 1, 20, 21],
        [55, 1, 8, 9],
      ],
    },
    { phase: 'move', dt: 20, draw: 2, main: 4, socket: [] },
  ]);
  assert.deepEqual(x.zoom, x.over100ms);
  assert.equal(x.missed165.intervals, 2);
  assert.deepEqual(x.still, { intervals: 0 });
  assert.equal(x.all.packets, 2);
  assert.equal(x.all.bytes, 95);
  assert.equal(x.move.meanMs.other, 5);
  assert.equal(x.move.meanMs.socket, 0);
  assert.deepEqual(x.zoom.meanMs, {
    interval: 110,
    draw: 30,
    otherMain: 20,
    socket: 30,
    enqueue: 2,
    dispatch: 28,
    other: 30,
  });
  assert.equal(x.all.socketP95Ms, 30);
  assert.equal(x.all.socketMaxMs, 30);
});

function fixture() {
  const events = [],
    snapshots = [];
  for (let i = 0; i < 495; i++) {
    const frame = { name: 'Display::FrameDisplayed', ts: Math.round(((i + 0.5) * 1e6) / 165) };
    events.push(frame, frame);
  }
  for (const [i, name] of ['zoom', 'still', 'move', 'end'].entries()) {
    events.push({ name: 'et-' + name, ts: i * 1e6 });
    snapshots.push({
      motionState: 'ready',
      motionFrames: i * 165,
      motionFresh: i * 165,
      motionTime: i * 1000,
      motionInterpolated: i * 145,
      motionMissed: 0,
      motionPaced: 0,
      motionDropped: 0,
      directFrames: i * 20,
    });
  }
  return { events, snapshots };
}

test('ET measures unique presentation timestamps separately from interpolations and game updates', () => {
  const { events, snapshots } = fixture();
  const { all, move } = measurePresentation(events, snapshots);
  assert.ok(all.sustained165 && move.sustained165);
  assert.equal(all.workerFrames, 495);
  assert.equal(all.interpolated, 435);
  assert.equal(all.dropped, 0);
  assert.equal(all.freshHz, 165);
  assert.equal(all.worldHz, 20);
  assert.equal(all.misses, 0);
});

test('a fully paced half-rate game loop stays visible in a full-rate presentation trace', () => {
  const { events, snapshots } = fixture();
  for (const [i, sample] of snapshots.entries())
    sample.motionPaced = sample.directFrames = Math.floor(i * 82.5);
  const { all, still } = measurePresentation(events, snapshots);
  assert.equal(all.displayFps.toFixed(1), '165.0');
  assert.equal(all.worldHz.toFixed(1), '82.3');
  assert.equal(all.pacedSubmissions, 247);
  assert.equal(still.pacedSubmissions, 83);
});

test('an uninterrupted worker does not conceal dropped display frames or incomplete traces', () => {
  const { events, snapshots } = fixture();
  events.splice(400, 4);
  const { all, still, move } = measurePresentation(events, snapshots);
  assert.equal(all.misses, 2);
  assert.equal(still.misses, 2);
  assert.equal(all.sustained165, false);
  assert.equal(move.sustained165, true);
  events.pop();
  assert.throws(() => measurePresentation(events, snapshots), /Incomplete Chrome trace/);
});

test('a display tick with no fresh composition fails even if Chrome presents every refresh', () => {
  const { events, snapshots } = fixture();
  snapshots[3].motionFresh--;
  const { all, move } = measurePresentation(events, snapshots);
  assert.equal(all.misses, 0);
  assert.equal(all.sustained165, false);
  assert.equal(move.sustained165, false);
});

test('loop gaps clip overlapping callbacks, marking tasks and nested GC to the game thread', () => {
  const tasks = [];
  const reader = traceReader(tasks);
  const evt = (name, ts, dur, args) => ({ name, ts, dur, pid: 1, tid: 7, args });
  const events = [
    evt('et-loop-start', 0),
    evt('et-loop-end', 3500),
    evt('et-loop-start', 14000),
    evt('et-loop-end', 16000),
    evt('FunctionCall', 1000, 3000, { data: { functionName: 'gameFrame', url: 'not collected' } }),
    evt('ThreadControllerImpl::RunTask', 4500, 5000, {
      src_file: 'v8/src/heap/incremental-marking-job.cc',
    }),
    evt('MajorGC', 4800, 4400),
    evt('ThreadControllerImpl::RunTask', 9500, 3000, {
      src_file: 'v8/src/heap/cppgc-internal/sweeper.cc',
    }),
    evt('FireAnimationFrame', 13500, 3400),
    evt('FunctionCall', 13800, 3000, { data: { functionName: 'gameFrame' } }),
    { ...evt('MajorGC', 0, 16000), tid: 8 },
    { ...evt('MajorGC', 0, 16000), pid: 2 },
    evt('Receive mojo message', 12400, 400),
    evt('RunTask', 12500, 100, { src_file: 'unrelated/sweeper.cc' }),
    evt('TimerFire', 12900, 40),
    evt('MinorGC', 100, 36),
    evt('MinorGC', 15950, 400),
    evt('MajorGC', 16001, 400),
  ];
  reader.push(JSON.stringify({ traceEvents: events.map((e) => ({ ...e, tts: e.ts })) }));
  const frames = [{ phase: 'move' }, { phase: 'move' }];
  const r = measureThreadTime(reader.finish(), frames, tasks);
  const { wallMs, slices } = r.worst[0].gapTasks;
  assert.equal(r.worst[0].gap, 10.5);
  assert.deepEqual(r.gc, {
    minor: { count: 2, totalMs: 0.086, longestMs: 0.05 },
    major: { count: 1, totalMs: 4.4, longestMs: 4.4 },
    sweep: { count: 1, totalMs: 3, longestMs: 3 },
  });
  assert.deepEqual(wallMs, {
    gc: 8,
    callback: 0.7,
    animationFrame: 0.3,
    otherTask: 0.3,
    unattributed: 1.2,
  });
  assert.equal(slices.find((e) => e.label === 'MajorGC').duration, 4.4);
  assert.equal(slices.find((e) => e.label === 'sweeper.cc').at, 6);
  assert.equal(slices.at(-1).duration, 0.2);
  assert.ok(!JSON.stringify(tasks).includes('not collected'));
});
test('no named tasks does not treat unknown loop time as idle or GC', () => {
  const marks = ['start', 'end', 'start', 'end'].map((m, i) => ({
    name: 'et-loop-' + m,
    ts: [100, 500, 11100, 12000][i],
    tts: i * 200,
    tid: 7,
    pid: 5,
  }));
  const frames = [{ phase: 'move' }, { phase: 'move' }];
  assert.equal(measureThreadTime(marks, frames).worst[0].gapTasks, undefined);
  const r = measureThreadTime(marks, frames, []).worst[0].gapTasks;
  assert.equal(r.wallMs.unattributed, 10.6);
  assert.equal(r.wallMs.gc, 0);
});
