// Trace the browser's presentation clock separately from both JS loops.
// CDP page throttling does not simulate a slower GPU or slow every Worker.
import assert from 'node:assert/strict';

const phases = ['zoom', 'still', 'move', 'end'];
const period = 1000 / 165;

// Use actual loop start times. document.timeline.currentTime can remain
// unchanged across Worker messages and is not the game's update clock.
export function measureGameFrames(frames) {
  const count = frames.length;
  if (!count) return { count, sustained165: false };
  const hud = [];
  let ms = 0,
    singles = 0,
    misses = 0;
  for (const f of frames) {
    ms += f.dt;
    if (f.submissions === 1) singles++;
    misses += Math.max(0, Math.round(f.dt / period) - 1);
    if (Number.isFinite(f.hudFps)) hud.push(f.hudFps);
  }
  hud.sort((a, b) => a - b);
  return {
    count,
    mainLoopFps: (1000 * count) / ms,
    misses,
    singles,
    hudSamples: hud.length,
    hudMin: hud[0],
    hudP05: hud[Math.floor(hud.length * 0.05)],
    hudMedian: hud[Math.floor(hud.length / 2)],
    sustained165:
      ms > 0 &&
      Math.abs(ms / period - count) < 0.5 &&
      misses === 0 &&
      singles === count &&
      hud.length === count &&
      Math.round(hud[Math.floor(hud.length / 2)]) >= 165,
  };
}

export function measurePresentation(events, snapshots) {
  const times = [
    ...new Set(events.filter((e) => e.name === 'Display::FrameDisplayed').map((e) => e.ts)),
  ].sort((a, b) => a - b);
  const marks = phases.map((name) => events.find((e) => e.name === 'et-' + name)?.ts);
  assert(
    marks.every((t, i) => Number.isFinite(t) && (!i || t > marks[i - 1])),
    'Incomplete Chrome trace',
  );
  function range(start, end) {
    const list = times.filter((t) => t >= marks[start] && t < marks[end]);
    assert(list.length > 1, 'Missing browser display events');
    const dt = list.slice(1).map((t, i) => (t - list[i]) / 1000);
    const ms = (list.at(-1) - list[0]) / 1000;
    const misses = dt.reduce((n, d) => n + Math.max(0, Math.round(d / period) - 1), 0);
    const delta = (k) => snapshots[end][k] - snapshots[start][k];
    const fresh = delta('motionFresh');
    const workerMs = delta('motionTime');
    const updates = delta('directFrames');
    const elapsed = (marks[end] - marks[start]) / 1000;
    const complete =
      list[0] - marks[start] < 1500 * period && marks[end] - list.at(-1) < 1500 * period;
    dt.sort((a, b) => a - b);
    return {
      ms,
      displayFps: (dt.length * 1000) / ms,
      misses,
      max: dt.at(-1),
      p99: dt[Math.ceil(dt.length * 0.99) - 1],
      workerFrames: delta('motionFrames'),
      fresh,
      interpolated: delta('motionInterpolated'),
      freshHz: (fresh * 1000) / workerMs,
      worldSubmissions: updates,
      pacedSubmissions: delta('motionPaced'),
      dropped: delta('motionDropped'),
      worldHz: (updates * 1000) / elapsed,
      sustained165:
        complete &&
        updates > 0 &&
        Math.abs(workerMs - elapsed) <= 320 &&
        dt.every((d) => Math.round(d / period) === 1) &&
        Math.abs(ms / period - dt.length) < 0.5 &&
        fresh > 0 &&
        fresh === delta('motionFrames') &&
        delta('motionMissed') === 0 &&
        Math.abs(workerMs / period - fresh) < 0.5 &&
        snapshots[start].motionState === 'ready' &&
        snapshots[end].motionState === 'ready',
    };
  }
  return { all: range(0, 3), zoom: range(0, 1), still: range(1, 2), move: range(2, 3) };
}

const timelineEvents = new Set([
  'Surface::CommitFrame',
  'DisplayDamageTracker::HasPendingSurfaces',
  'DisplayScheduler::DrawAndSwap',
  'DisplayScheduler::OnBeginFrameDeadline',
  'SkiaOutputSurfaceImplOnGpu::SwapBuffers',
  'DXGISwapChainImageBacking::Present',
  'Swap throttled',
]);
// Retain only task labels and clocks. Keep URL, stack and message data
// out of the report. Chrome emits nested events for one task, for example
// RunTask > MajorGC > mark/compact. Never add their inclusive durations.
const taskNames = new Set([
  'MajorGC',
  'MinorGC',
  'ThreadControllerImpl::RunTask',
  'RunTask',
  'FireAnimationFrame',
  'FunctionCall',
  'v8.callFunction',
  'RunMicrotasks',
  'TimerFire',
  'Receive mojo message',
  'HandlePostMessage',
  'MessagePort::OnMessage',
]);
function taskEvent(e) {
  const path = e.args?.src_file?.replaceAll('\\', '/');
  const source = path?.split('/').at(-1);
  const fn = e.args?.data?.functionName;
  return {
    name: e.name,
    ts: e.ts,
    dur: e.dur,
    pid: e.pid,
    tid: e.tid,
    heapTask: path?.includes('/heap/'),
    source: source || undefined,
    fn: typeof fn === 'string' ? fn.slice(0, 80) : undefined,
  };
}
// Full diagnostic window on the native game thread, including short
// collections on frames that didn't miss a refresh. Report the three
// event families separately. A sweep can enclose another GC event.
function gcStats(tasks, begin, end) {
  const row = () => ({ count: 0, totalMs: 0, longestMs: 0 });
  const minor = row(),
    major = row(),
    sweep = row();
  for (const task of tasks) {
    const target =
      task.name === 'MinorGC'
        ? minor
        : task.name === 'MajorGC'
          ? major
          : task.heapTask && task.source === 'sweeper.cc'
            ? sweep
            : null;
    if (!target) continue;
    const duration = Math.min(end, task.ts + task.dur) - Math.max(begin, task.ts);
    if (duration <= 0) continue;
    target.count++;
    target.totalMs += duration;
    target.longestMs = Math.max(target.longestMs, duration);
  }
  for (const item of [minor, major, sweep]) {
    item.totalMs /= 1000;
    item.longestMs /= 1000;
  }
  return { minor, major, sweep };
}
function gapSummary(tasks, begin, end) {
  const matches = [];
  for (const task of tasks) {
    const { ts, dur, name, source, fn } = task;
    if (ts >= end) break;
    if (ts + dur <= begin) continue;
    let category = 'otherTask';
    if (
      name === 'MajorGC' ||
      name === 'MinorGC' ||
      (task.heapTask &&
        (source === 'incremental-marking-job.cc' ||
          source === 'minor-gc-job.cc' ||
          source === 'sweeper.cc'))
    )
      category = 'gc';
    else if (name === 'FunctionCall' || name === 'v8.callFunction' || name === 'RunMicrotasks')
      category = 'callback';
    else if (name === 'FireAnimationFrame') category = 'animationFrame';
    matches.push({
      start: Math.max(ts, begin),
      end: Math.min(ts + dur, end),
      category,
      label: fn || source || name,
    });
  }
  const points = [begin, end];
  for (const m of matches) points.push(m.start, m.end);
  points.sort((a, b) => a - b);
  // Attribute each time slice once, preferring the most specific event.
  // Uncovered time may be idle, preemption, a short or untraced task.
  const totals = { gc: 0, callback: 0, animationFrame: 0, otherTask: 0, unattributed: 0 };
  const priority = { gc: 0, callback: 1, animationFrame: 2, otherTask: 3 };
  matches.sort(
    (a, b) => priority[a.category] - priority[b.category] || a.end - a.start - (b.end - b.start),
  );
  const slices = [];
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1],
      b = points[i];
    if (a === b) continue;
    const task = matches.find((m) => m.start <= a && m.end >= b);
    const category = task?.category ?? 'unattributed';
    totals[category] += b - a;
    const tail = slices.at(-1);
    if (tail && tail.category === category && tail.label === task?.label) tail.duration += b - a;
    else slices.push({ at: (a - begin) / 1000, category, label: task?.label, duration: b - a });
  }
  for (const k in totals) totals[k] /= 1000;
  for (const slice of slices) slice.duration /= 1000;
  return { wallMs: totals, slices };
}

// Chrome records monotonic wall time (ts) and time scheduled on the
// issuing thread (tts) in microseconds. The latter does not include the
// GPU, other workers, sleep or preemption. Keep the last unclosed
// interval out of the totals. The frame counter never uses this data.
export function measureThreadTime(raw, frames, tasks) {
  const marks = raw.filter((e) => e.name.startsWith('et-loop-')).sort((a, b) => a.ts - b.ts);
  const first = marks[0];
  if (!first || marks.some((e) => !Number.isFinite(e.tts)))
    return { available: false, reason: 'Chrome did not provide thread timestamps' };
  assert(
    marks.every((e) => e.pid === first.pid && e.tid === first.tid),
    'Mixed game threads',
  );
  const intervals = [];
  let start,
    end,
    draw,
    paintWall = 0,
    paintCpu = 0,
    i = 0;
  for (const e of marks) {
    switch (e.name) {
      case 'et-loop-start':
        if (start) {
          assert(end && !draw, 'Incomplete previous game loop');
          assert(frames[i], 'Missing frame for game loop');
          const elapsed = e.ts - start.ts,
            cpu = e.tts - start.tts;
          const main = end.ts - start.ts,
            mainCpu = end.tts - start.tts;
          intervals.push({
            frame: i - 1,
            phase: frames[i].phase,
            elapsed: elapsed / 1000,
            cpu: cpu / 1000,
            offCpu: (elapsed - cpu) / 1000,
            draw: paintWall / 1000,
            drawCpu: paintCpu / 1000,
            otherMain: (main - paintWall) / 1000,
            otherMainCpu: (mainCpu - paintCpu) / 1000,
            gap: (elapsed - main) / 1000,
            gapCpu: (cpu - mainCpu) / 1000,
            misses: Math.max(0, Math.round(elapsed / (1000 * period)) - 1),
          });
        }
        i++;
        start = e;
        end = undefined;
        paintWall = paintCpu = 0;
        break;
      case 'et-loop-draw':
        assert(start && !end && !draw, 'Nested draw markers');
        draw = e;
        break;
      case 'et-loop-painted':
        assert(draw, 'Unexpected end of drawing');
        paintWall += e.ts - draw.ts;
        paintCpu += e.tts - draw.tts;
        draw = undefined;
        break;
      case 'et-loop-end':
        assert(start && !end && !draw, 'Unexpected game loop end');
        end = e;
        break;
    }
  }
  assert(end && i === frames.length, 'Game loop markers do not match observed frames');
  function group(rows) {
    if (!rows.length) return { count: 0 };
    const meanMs = {};
    for (const k of [
      'elapsed',
      'cpu',
      'offCpu',
      'draw',
      'drawCpu',
      'otherMain',
      'otherMainCpu',
      'gap',
      'gapCpu',
    ])
      meanMs[k] = rows.reduce((n, x) => n + x[k], 0) / rows.length;
    return {
      count: rows.length,
      meanMs,
      offCpuMajority: rows.filter((x) => x.offCpu > x.cpu).length,
    };
  }
  const late = intervals.filter((x) => x.misses);
  const worst = late.sort((a, b) => b.elapsed - a.elapsed).slice(0, 12);
  let gc;
  if (tasks) {
    const sameThread = tasks
      .filter((e) => e.pid === first.pid && e.tid === first.tid)
      .sort((a, b) => a.ts - b.ts);
    gc = gcStats(sameThread, first.ts, marks.at(-1).ts);
    const starts = marks.filter((e) => e.name === 'et-loop-start');
    const ends = marks.filter((e) => e.name === 'et-loop-end');
    for (const interval of worst) {
      const i = interval.frame;
      interval.gapTasks = gapSummary(sameThread, ends[i].ts, starts[i + 1].ts);
    }
  }
  return {
    available: true,
    all: group(intervals),
    gc,
    missed165: group(late),
    worst,
  };
}

// A 40s GPU trace at 165 Hz can exceed V8's maximum string length.
// Scan one event at a time, keeping only the events used below. Chunks
// may split a key, an escaped quote or an object inside nested arguments.
export function traceReader(tasks) {
  const events = [];
  let prefix = '',
    open = false,
    closed = false,
    partial = '',
    quoted = false,
    escaped = false,
    depth = 0;
  function push(chunk) {
    if (closed) return;
    if (!open) {
      prefix += chunk;
      const header = /"traceEvents"\s*:\s*\[/.exec(prefix);
      if (!header) return;
      chunk = prefix.slice(header.index + header[0].length);
      prefix = '';
      open = true;
    }
    let start = depth ? 0 : -1;
    for (let i = 0; i < chunk.length; i++) {
      const ch = chunk.charCodeAt(i);
      if (quoted) {
        if (escaped) escaped = false;
        else if (ch === 92) escaped = true;
        else if (ch === 34) quoted = false;
      } else if (ch === 34) quoted = true;
      else if (ch === 123) {
        if (depth++ === 0) start = i;
      } else if (ch === 125) {
        if (--depth !== 0) continue;
        const e = JSON.parse(partial + chunk.slice(start, i + 1));
        if (
          tasks &&
          taskNames.has(e.name) &&
          e.dur > 0 &&
          (e.dur >= 50 ||
            e.name === 'MinorGC' ||
            e.name === 'MajorGC' ||
            e.args?.src_file?.endsWith('sweeper.cc'))
        )
          tasks.push(taskEvent(e));
        if (
          e.name === 'Display::FrameDisplayed' ||
          e.name?.startsWith('et-') ||
          e.name === 'StyleRecalcInvalidationTracking' ||
          e.name === 'RasterDecoderImpl::DoEndRasterCHROMIUM' ||
          timelineEvents.has(e.name)
        )
          events.push(e);
        partial = '';
        start = -1;
      } else if (ch === 93 && !depth) {
        closed = true;
        return;
      }
    }
    if (start >= 0) partial += chunk.slice(start);
  }
  return {
    push,
    finish() {
      assert(closed, 'Incomplete traceEvents array');
      return events;
    },
  };
}

// Keep only the Chrome compositor events near missed refreshes. These
// are observations across surfaces, not a one-to-one mapping to game frames.
export function presentationGaps(raw, events) {
  const start = events.find((e) => e.name === 'et-zoom').ts;
  const end = events.find((e) => e.name === 'et-end').ts;
  const times = events
    .filter((e) => e.name === 'Display::FrameDisplayed' && e.ts >= start && e.ts < end)
    .map((e) => e.ts)
    .sort((a, b) => a - b);
  const gaps = [];
  for (let i = 1; i < times.length; i++) {
    const before = times[i - 1],
      after = times[i];
    const missed = Math.round((after - before) / (1000 * period)) - 1;
    if (missed <= 0) continue;
    let sameTime = 1;
    while (times[i + sameTime] === after) sameTime++;
    gaps.push({
      before,
      after,
      elapsedMs: (after - start) / 1000,
      intervalMs: (after - before) / 1000,
      missed,
      sameTime,
      timeline: [],
    });
  }
  if (!gaps.length) return gaps;
  // An attribute mutation can request a main-frame commit several
  // refreshes before Viz waits on it. Retain only the short lead-in.
  const styles = raw.filter((e) => e.name === 'StyleRecalcInvalidationTracking' && e.args?.data);
  const raster = raw.filter(
    (e) => e.name === 'RasterDecoderImpl::DoEndRasterCHROMIUM' && e.dur > 0,
  );
  const selected = raw.filter((e) => timelineEvents.has(e.name)).sort((a, b) => a.ts - b.ts);
  let i = 0;
  for (const gap of gaps) {
    gap.styles = styles
      .filter((e) => e.ts >= Math.max(start, gap.before - 50000) && e.ts < gap.after)
      .sort((a, b) => a.ts - b.ts)
      .map(({ ts, args: { data } }) => ({
        offsetMs: (ts - gap.before) / 1000,
        node: data.nodeName,
        reason: data.reason,
        detail: data.extraData,
        origin: data.stackTrace?.[0]?.functionName,
      }));
    // CPU durations in Chrome's GPU process, clipped to this gap. Do not
    // sum nested flush events or treat this as hardware GPU execution time.
    let total = 0,
      longest = 0,
      count = 0;
    for (const e of raster) {
      const us = Math.min(e.ts + e.dur, gap.after) - Math.max(e.ts, gap.before);
      if (us <= 0) continue;
      count++;
      total += us;
      longest = Math.max(longest, us);
    }
    gap.raster = { count, totalMs: total / 1000, longestMs: longest / 1000 };
    while (i < selected.length && selected[i].ts < gap.before) i++;
    while (i < selected.length && selected[i].ts < gap.after) {
      const e = selected[i++];
      gap.timeline.push({
        name: e.name,
        offsetMs: (e.ts - gap.before) / 1000,
        durationMs: e.dur === undefined ? undefined : e.dur / 1000,
        surface: e.args?.SurfaceId ?? e.args?.pending_surface_id,
      });
    }
  }
  return gaps;
}

// Each socket list is reset after postMainLoop. It belongs to the gap
// between the previous sample's end and the current sample's start.
// Never attribute it to the draw call in the current sample.
export function measureNetwork(frames) {
  const result = {};
  for (const phase of ['zoom', 'still', 'move', 'all', 'missed165', 'over100ms']) {
    const times = [];
    let elapsed = 0,
      draw = 0,
      logic = 0,
      packets = 0,
      bytes = 0,
      copy = 0,
      dispatch = 0,
      socket = 0;
    for (let i = 1; i < frames.length; i++) {
      const prev = frames[i - 1],
        next = frames[i];
      if (phase === 'missed165') {
        if (Math.round(next.dt / period) < 2) continue;
      } else if (phase === 'over100ms' ? next.dt <= 100 : phase !== 'all' && prev.phase !== phase)
        continue;
      elapsed += next.dt;
      draw += prev.draw;
      logic += prev.main - prev.draw;
      let receive = 0;
      for (const [size, enqueue, process, total] of next.socket) {
        packets++;
        bytes += size;
        copy += enqueue;
        dispatch += process;
        receive += total;
      }
      socket += receive;
      times.push(receive);
    }
    const intervals = times.length;
    if (!intervals) {
      result[phase] = { intervals: 0 };
      continue;
    }
    times.sort((a, b) => a - b);
    const mean = (sum) => +(sum / intervals).toFixed(3);
    result[phase] = {
      intervals,
      packets,
      bytes,
      meanMs: {
        interval: mean(elapsed),
        draw: mean(draw),
        otherMain: mean(logic),
        socket: mean(socket),
        enqueue: mean(copy),
        dispatch: mean(dispatch),
        other: mean(elapsed - draw - logic - socket),
      },
      socketP95Ms: times[Math.ceil(times.length * 0.95) - 1],
      socketMaxMs: times.at(-1),
    };
  }
  return result;
}

export async function startPresentation(page, rate, viz = false, game = page, gapTime = false) {
  const session = await page.context().newCDPSession(page);
  if (rate !== 1) await session.send('Emulation.setCPUThrottlingRate', { rate });
  await session.send('Tracing.start', {
    categories:
      '-*,disabled-by-default-display.framedisplayed,blink.user_timing' +
      (gapTime ? ',toplevel,v8,devtools.timeline' : '') +
      (viz ? ',gpu,viz,disabled-by-default-devtools.timeline.invalidationTracking' : ''),
    ...(gapTime ? { bufferSizeInKb: 512000 } : { options: 'record-as-much-as-possible' }),
    transferMode: 'ReturnAsStream',
  });
  const snapshots = [];
  async function mark(phase) {
    snapshots.push(
      await game.evaluate((name) => {
        const {
          motionState,
          motionFrames,
          motionFresh,
          motionInterpolated,
          motionTime,
          motionMissed,
          motionPaced,
          motionDropped,
          directFrames,
        } = window.__worldRender;
        const { width, height } = document.getElementById('canvas');
        performance.mark('et-' + (name || 'end'));
        window.etPhase = name;
        return {
          motionState,
          motionFrames,
          motionFresh,
          motionInterpolated,
          motionTime,
          motionMissed,
          motionPaced,
          motionDropped,
          directFrames,
          width,
          height,
        };
      }, phase),
    );
  }
  async function finish() {
    const done = new Promise((resolve) => session.once('Tracing.tracingComplete', resolve));
    await session.send('Tracing.end');
    const { stream: handle, dataLossOccurred } = await done;
    const tasks = gapTime ? [] : undefined;
    const reader = traceReader(tasks);
    try {
      for (;;) {
        const chunk = await session.send('IO.read', { handle });
        reader.push(chunk.data);
        if (chunk.eof) break;
      }
    } finally {
      await session.send('IO.close', { handle });
      await session.detach();
    }
    assert(!dataLossOccurred, 'Incomplete Chrome trace');
    const raw = reader.finish();
    const events = raw
      .filter(
        (e) =>
          e.name === 'Display::FrameDisplayed' ||
          (e.name.startsWith('et-') && !e.name.startsWith('et-loop-')),
      )
      .map(({ name, ts }) => ({ name, ts }));
    const results = measurePresentation(events, snapshots);
    const loopMarks = raw
      .filter((e) => e.name.startsWith('et-loop-'))
      .map(({ name, ts, tts, tid, pid }) => ({ name, ts, tts, tid, pid }));
    return {
      events,
      snapshots,
      results,
      gaps: viz ? presentationGaps(raw, events) : undefined,
      loopMarks: loopMarks.length ? loopMarks : undefined,
      tasks,
    };
  }
  return { mark, finish };
}
