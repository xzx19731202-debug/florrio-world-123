import { createDirectEntities } from './direct-entities.mjs';
import { createPaintStack } from './paint-stack.mjs';
import { directTerrainPatch } from './direct-terrain.mjs';

// Only the original world's sorted traversal is split. The native scrolling
// terrain and ground effects stay below it, the HUD stays above it.
export function createDirectRenderer(
  runtime,
  document,
  stats,
  makeGpu,
  makeEntities = createDirectEntities,
  terrainPatch = directTerrainPatch,
  makePaint = createPaintStack,
  makeHud,
) {
  const entities = makeEntities(runtime, document, stats);
  let hud = document.getElementById('canvas'),
    surface = document.createElement('canvas'),
    ground = document.createElement('canvas');
  let overlay, primary, ui, hudSender;
  let background = ground.getContext('2d');
  const length = 4648944 >> 2;
  let gpu,
    scene,
    tx,
    ty,
    z,
    first = 0,
    last = 0,
    active = false,
    visible = false,
    collecting = false;
  Object.assign(stats, {
    mode: 'direct',
    directStops: 0,
    directSuffix: 0,
    directPaintSaves: 0,
    directPaintNativeSaves: 0,
    directCooldownMasks: 0,
    directTransitions: 0,
    directLocalClips: 0,
    directEmptyClips: 0,
    directBatchCalls: 0,
    directSingleCalls: 0,
    hudBitmapFrames: 0,
    hudBitmapPixels: 0,
    hudBitmapStreak: 0,
    hudBitmapLongest: 0,
    hudTextBuilds: 0,
    hudTextHits: 0,
    damageTextHits: 0,
    directStamps: 0,
    directPathTiles: 0,
    directInvisiblePaths: 0,
    directStampPixels: 0,
    directFrames: 0,
    directGroundCrops: 0,
    directGroundSavings: 0,
    directDraws: 0,
    directInstances: 0,
    directBodies: 0,
    directRects: 0,
    directPlateInstances: 0,
    directBars: 0,
    directItems: 0,
    directParticles: 0,
    directTransfers: 0,
    directLifts: 0,
    directHits: 0,
    directUploads: 0,
    directEvictions: 0,
    directResidualPaint: 0,
    directFallback: 0,
    directLosses: 0,
    directPages: 0,
    directBytes: 0,
    directState: 'init',
  });
  for (const c of [ground, surface]) {
    c.className = 'world-layer';
    c.setAttribute('aria-hidden', 'true');
    c.hidden = true;
    hud.before(c);
  }
  let resumeTick, lossTimer;
  function unavailable(msg) {
    stats.directError = msg;
    stats.gpu = 'unavailable';
    document.worldGraphicsError?.(msg);
  }
  function init(local = false) {
    try {
      gpu = background && makeGpu(surface, stats, local);
      // Snapshot each native path once. Each sender still owns its upload
      // IDs and pending changes, so either can flush or fall back first.
      const paths = gpu?.ordered && makeHud ? new WeakMap() : null;
      hudSender = paths ? makeHud(stats, paths) : null;
      if (hudSender) gpu.setVectors?.(makeHud({}, paths));
      if (gpu?.remote)
        background = new OffscreenCanvas(ground.width, ground.height).getContext('2d');
      stats.directState = gpu ? 'ready' : 'unavailable';
      stats.gpu = gpu ? 'direct' : 'unavailable';
    } catch (err) {
      gpu = null;
      stats.directState = 'failed';
      stats.gpu = 'unavailable';
      console.warn('Direct renderer initialization failed', err);
    }
    if (!gpu) unavailable('WebGL2 initialization failed');
    else if (resumeTick) {
      const tick = resumeTick;
      resumeTick = null;
      requestAnimationFrame(tick);
    }
  }
  function listen() {
    surface.addEventListener('worldpresenterreset', () => {
      stats.directState = 'lost';
      stats.gpu = 'lost';
      stats.directLosses++;
      hudSender?.stop();
      gpu?.stop?.();
      gpu?.resetAtlas?.();
      reset();
    });
    surface.addEventListener('worldpresenterready', () => {
      if (!gpu) return;
      stats.directState = 'ready';
      stats.gpu = 'direct';
    });
    surface.addEventListener('worldpresenterfailed', () => {
      // A worker which owns the transferred canvas cannot replace it in
      // place. Ask the host to retry once with a page-owned WebGL2 surface.
      if (surface.gameLink) {
        gpu = null;
        stats.directState = 'lost';
        surface.replaceWith();
        return;
      }
      const next = surface.cloneNode(false);
      surface.replaceWith(next);
      surface = next;
      show(false);
      stats.directLosses++;
      overlay = null;
      listen();
      background = ground.getContext('2d');
      init(true);
    });
    surface.addEventListener('webglcontextlost', (e) => {
      e.preventDefault();
      stats.directLosses++;
      stats.directState = 'lost';
      stats.gpu = 'lost';
      gpu = null;
      if (document.worldGraphicsError)
        lossTimer = setTimeout(() => {
          if (!gpu) unavailable('WebGL2 context could not be restored');
        }, 8000);
      show(false);
    });
    surface.addEventListener('webglcontextrestored', () => {
      if (lossTimer) clearTimeout(lossTimer);
      reset();
      init(true);
    });
  }
  listen();
  init();
  function show(value) {
    if (value === visible) return;
    if (!value) {
      hudSender?.stop();
      gpu?.stop?.();
      if (gpu?.remote) stats.motionFps = stats.motionInputFps = 0;
    }
    surface.hidden = !value;
    // The worker already composites the map below the entities.
    ground.hidden = !value || !!gpu?.remote;
    visible = value;
  }
  function reset() {
    collecting = active = false;
    first = last = 0;
    entities.reset();
  }
  function open(system, context) {
    reset();
    const w = runtime.HEAPU32,
      f = runtime.HEAPF32,
      u = runtime.HEAPU8;
    const n = w[length],
      base = w[length + 2],
      c = context >> 2;
    if (
      !gpu ||
      !context ||
      !system ||
      w[c + 57] ||
      n < 15 ||
      !base ||
      u[base] !== 17 ||
      u[base + 5] !== 3 ||
      u[base + 10] !== 3 ||
      !hud.width ||
      !hud.height
    )
      return;
    if (
      background.canvas.width !== hud.width ||
      background.canvas.height !== hud.height ||
      (!gpu.remote && (surface.width !== hud.width || surface.height !== hud.height))
    ) {
      background.canvas.width = hud.width;
      background.canvas.height = hud.height;
      if (gpu.remote) {
        gpu.resize(hud.width, hud.height);
      } else {
        surface.width = hud.width;
        surface.height = hud.height;
      }
    }
    if (!gpu.ready()) return;
    z = f[c];
    stats.directScale = z;
    tx = f[c + 4];
    ty = f[c + 5];
    if (!(z > 0) || f[c + 1] || f[c + 2] || f[c + 3] !== z || !Number.isFinite(z + tx + ty)) return;
    entities.begin(system, context, scene, gpu.remote);
    first = n;
    collecting = true;
  }
  let lastScale = 0;
  let delta = 0,
    seed = false,
    liftStart = 0;
  function gate(op, a, b) {
    if (op === -9) {
      if (gpu?.ready()) entities.bounds(a, b);
      return 0;
    }
    if (op === -8) {
      const resume = entities.sort(a);
      seed = !resume;
      return resume || b;
    }
    if (op === -6) {
      delta = a;
      return 0;
    }
    if (op === -5 && collecting) {
      stats.directBatchCalls++;
      return entities.batch(a, b, delta);
    }
    if (op === -4 && collecting) {
      stats.directSingleCalls++;
      return entities.visit(a, b);
    }
    if (op === -2) {
      if (seed) entities.seedOrder(a);
      open(a, b);
    }
    if (op === -3 && collecting) {
      last = runtime.HEAPU32[length];
      collecting = false;
    }
    return 0;
  }
  function invalidate(c) {
    if (c && gpu) gpu.invalidate(c.blit ? c : c.canvas);
    if (hudSender && c && !c.blit) hudSender.invalidate(c.canvas);
  }
  function paint(op, v, p, contexts, play, mobs) {
    if (p + 5 > v.byteLength || v.getUint32(p + 1, true) !== 0) return 0;
    // A clip or a non-standard blend mode affects later draws as well.
    // Keep the entire remaining suffix on the synchronized foreground.
    if (op === 12 || op === 13 || (op === 50 && v.getUint8(p + 5) !== 0)) {
      gpu.flush();
      active = false;
      stats.directStops++;
      return 0;
    }
    // A native fade can leave a creature at zero opacity for several
    // updates. Fill/stroke leave the current path and the paint state
    // intact. Keep executing the saves, transforms, clips and restores.
    if (op >= 8 && op <= 11) {
      const ctx = contexts[0];
      const bytes = op === 10 ? 10 : op === 11 ? 9 : 5;
      if (
        ctx.globalAlpha === 0 &&
        ctx.globalCompositeOperation === 'source-over' &&
        (!ctx.filter || ctx.filter === 'none') &&
        p + bytes <= v.byteLength
      ) {
        stats.directInvisiblePaths++;
        return bytes;
      }
      if (op === 8 && p >= 26 && v.getUint8(p - 26) === 31) return gpu.shadow(v, p, ctx);
      return 0;
    }
    if (op === 33) {
      // A parent may reset its stroke width after painting an attachment.
      // Only prefilter its prefix. stamp() validates the entire remaining
      // native group, and leaves the enclosing restore to the decoder.
      if (
        p + 25 <= v.byteLength &&
        v.getUint8(p + 9) === 45 &&
        (v.getUint8(p + 15) === 22 || (v.getUint8(p + 15) === 33 && v.getUint8(p + 24) === 22))
      )
        return gpu.stamp(v, p, contexts, play, mobs, true, makePaint);
      // The decoder has to seed reusable label & health templates before
      // the cold-stroke fallback can consume the leading commands.
      return 0;
    }
    if (op === 40 || op === 41) return gpu.glyph(v, p, contexts[0], op === 41);
    if (op === 19) return gpu.square(v, p, contexts[0]);
    if (op === 36) return gpu.crop(v, p, contexts);
    // Some circular effects start by clearing the path. Keep text runs
    // out of discovery, but let balanced vector groups use the GPU strip.
    if (
      op === 3 &&
      p + 10 <= v.byteLength &&
      (v.getUint8(p + 5) !== 14 || (p + 11 <= v.byteLength && v.getUint8(p + 10) === 6)) &&
      v.getUint8(p + 5) !== 42
    ) {
      if (v.getUint8(p + 5) === 25 && p + 103 <= v.byteLength && v.getUint8(p + 14) === 25) {
        const used = gpu.scopedCrop?.(v, p, contexts);
        if (used) return used;
      }
      return gpu.stamp(v, p, contexts, play, mobs, false, makePaint);
    }
    return 0;
  }
  function mark(op, v, p) {
    if (!active || p + 5 > v.byteLength || v.getUint32(p + 1, true)) return;
    if (
      (op >= 8 && op <= 11) ||
      op === 19 ||
      op === 20 ||
      (op >= 34 && op <= 41) ||
      op === 74 ||
      op === 76 ||
      op === 254
    ) {
      // Preserve a long GPU run after a single interleaved native effect.
      // Bound the cost of repeated transitions by holding the rest of the
      // paint order on the transparent top layer after the first transfer.
      if (stats.directLifts === liftStart) gpu.mark();
      else {
        gpu.flush();
        active = false;
        stats.directSuffix++;
      }
      stats.directResidualPaint++;
    }
  }
  function sync(a, b, left = 0, upper = 0) {
    const m = a.getTransform();
    if (left || upper) {
      m.e += left;
      m.f += upper;
    }
    b.setTransform(m);
    b.globalAlpha = a.globalAlpha;
    b.lineWidth = a.lineWidth;
    b.lineCap = a.lineCap;
    b.lineJoin = a.lineJoin;
    b.fillStyle = a.fillStyle;
    b.strokeStyle = a.strokeStyle;
    b.imageSmoothingEnabled = a.imageSmoothingEnabled;
  }
  function canBlit(ctx, patch, contexts) {
    const src = contexts[patch.id]?.canvas;
    return (
      src &&
      src.width >= patch.sw &&
      src.height >= patch.sh &&
      (patch.blit === 15 || patch.sw * patch.sh <= hud.width * hud.height * 1.55) &&
      ctx.globalAlpha === 1 &&
      ctx.imageSmoothingEnabled &&
      ctx.globalCompositeOperation === 'source-over' &&
      ctx.getTransform().isIdentity
    );
  }
  function render(a, n, contexts, play, insideCell) {
    const u = runtime.HEAPU8;
    // The WASM startup sequence also calls this entry point to allocate
    // surfaces before synchronously asking for their dimensions.
    if (!gpu || stats.motionState === 'restoring') {
      if (
        !last &&
        (n < 15 ||
          u[a] !== 17 ||
          u[a + 1] ||
          u[a + 2] ||
          u[a + 3] ||
          u[a + 4] ||
          u[a + 5] !== 3 ||
          u[a + 10] !== 3)
      )
        return false;
      reset();
      return true;
    }
    if (
      !last ||
      u[a] !== 17 ||
      u[a + 5] !== 3 ||
      u[a + 10] !== 3 ||
      last > n ||
      !first ||
      last < first
    ) {
      if (n >= 5 && u[a] === 17 && !u[a + 1] && !u[a + 2] && !u[a + 3] && !u[a + 4]) {
        stats.directFallback++;
        show(false);
      }
      return false;
    }
    const screen = contexts[0];
    const presenting = gpu?.ready() && !background.isContextLost?.();
    if (!presenting) {
      reset();
      return true;
    }
    const combined = gpu.remote;
    if (combined) {
      if (!overlay || overlay.canvas.width !== hud.width || overlay.canvas.height !== hud.height) {
        const layer = new OffscreenCanvas(hud.width, hud.height);
        layer.id = 'canvas';
        overlay = layer.getContext('2d');
        sync(screen, overlay);
      }
      if (!visible) screen.clearRect(0, 0, hud.width, hud.height);
      contexts[0] = overlay;
    }
    try {
      let top = contexts[0];
      {
        const landscape = hud.dataset.fakeLandscape === 'true' ? 'true' : 'false';
        if (surface.dataset.fakeLandscape !== landscape)
          surface.dataset.fakeLandscape = ground.dataset.fakeLandscape = landscape;
        // The main target enters the entity pass under three saved scopes.
        // Replay the prefix only once. The native restores stay on the HUD.
        top.clearRect(0, 0, hud.width, hud.height);
        // During the first part of zoom the native map is rescaled every
        // frame. As soon as it is filling cells in place we can keep that
        // resolution resident, even while the camera is still moving.
        const reuse = Math.abs(z - lastScale) < z * (gpu.ordered ? 0.012 : 0.002);
        lastScale = z;
        let patch =
          combined && reuse && terrainPatch(u, a, first, hud.width, hud.height, insideCell);
        // With a resident map and only clear/save/save before its blit, the
        // effects can target the transfer surface directly. All recognized
        // path operations use absolute transforms and an integer crop.
        // Validate against the previous map before native replay invalidates
        // its source. Always replay the scroll to keep the native pixels live.
        const scroll = patch?.scroll && gpu.scroll(patch, contexts[patch.id]);
        let plan;
        let target = background,
          ox = 0,
          oy = 0;
        if (
          patch &&
          patch.blit === 15 &&
          patch.width &&
          patch.height &&
          gpu.effects &&
          canBlit(top, patch, contexts)
        ) {
          plan = gpu.planGround?.(u, a + 56, first - 56);
          const pen = !plan && gpu.effects(patch.width, patch.height, gpu.ordered && makePaint);
          if (pen && !pen.isContextLost?.()) {
            target = pen;
            ox = patch.left;
            oy = patch.top;
            stats.directGroundCrops++;
            stats.directGroundSavings +=
              hud.width * hud.height - pen.canvas.width * pen.canvas.height;
          }
        }
        if (!plan) {
          sync(top, target);
          contexts[0] = target;
          try {
            if (target !== background) {
              // terrainPatch proved that the effect stream never restores
              // past its start and leaves one scope open. The presenter
              // already protects the staging surface until transfer.
              // canBlit required identity on the original context.
              target.setTransform(1, 0, 0, 1, -ox, -oy);
              play(a + 56, first - 56, ox, oy);
            } else if (patch) {
              play(a, patch.blit, 0, 0);
              if (!canBlit(background, patch, contexts)) {
                play(a + patch.blit, first - patch.blit, 0, 0);
                patch = null;
              } else {
                const offset = patch.blit + 41;
                if (patch.blit > 15 && patch.width && patch.height)
                  plan = gpu.planGround?.(u, a + offset, first - offset);
                if (plan) {
                  // Only the clear and two saves target the screen before
                  // the map blit. We skipped the third save with the effects.
                  target.restore();
                  target.restore();
                } else play(a + offset, first - offset, 0, 0);
              }
            } else play(a, first, 0, 0);
          } finally {
            contexts[0] = top;
          }
        }
        // The game loop owns both surfaces. The background's native
        // stack stays separate, including its clipping and scrolling.
        if (combined && gpu.ordered) {
          if (primary?.canvas !== top.canvas) primary = makePaint(top, stats);
          top = contexts[0] = primary.begin();
        }
        top.save();
        top.save();
        top.save();
        if (plan) {
          // The arrow's save has been restored. The disks leave only
          // their common matrix and white fill before the entity pass.
          if (plan.disks) {
            top.setTransform(plan.z, 0, 0, plan.z, plan.x, plan.y);
            top.fillStyle = '#ffffff';
          }
        } else {
          sync(target, top, ox, oy);
          target.restore();
          if (target === background) {
            target.restore();
            target.restore();
          }
        }
        gpu.begin(top, tx, ty, z);
        if (patch)
          gpu.terrain(
            patch,
            contexts[patch.id].canvas,
            target.canvas,
            target !== background,
            scroll,
            plan,
          );
        else if (gpu.remote) gpu.background(background.canvas.transferToImageBitmap());
        liftStart = stats.directLifts;
        active = true;
        show(true);
        stats.directFrames++;
        stats.directBytes += last - first;
      }
      try {
        let p = first;
        entities.prepare(a, active ? gpu : null);
        const count = entities.count,
          offsets = entities.offsets;
        for (let i = 0; i < count; i++) {
          const next = offsets[i];
          if (next > p) play(a + p, next - p, 0, 0);
          p = next;
          entities.draw(i, active ? gpu : null, top);
        }
        if (last > p) play(a + p, last - p, 0, 0);
        if (active) gpu.flush();
        gpu.end?.(!active);
      } finally {
        active = false;
      }
      const small = contexts[2];
      if (small && top === primary) {
        if (ui?.canvas !== small.canvas) ui = makePaint(small, stats);
        contexts[2] = ui.begin();
      }
      let packet;
      try {
        if (combined && hudSender && primary === top && contexts[2] === ui && gpu.hudReady?.())
          hudSender.start(primary, ui, stats.directSampleTime ?? performance.now());
        play(a + last, n - last, 0, 0);
        packet = hudSender?.end();
      } finally {
        hudSender?.abort();
        // A resize or layer switch may have already handed the surface
        // back. Never replace a newer context with one from this packet.
        if (ui && contexts[2] === ui) contexts[2] = ui.releasePaint();
        if (primary && contexts[0] === primary) contexts[0] = primary.releasePaint();
      }
      if (combined) {
        if (packet) {
          stats.hudBitmapStreak = 0;
          gpu.overlay(null, packet, hudSender);
        } else {
          stats.hudBitmapFrames++;
          stats.hudBitmapPixels += overlay.canvas.width * overlay.canvas.height;
          stats.hudBitmapLongest = Math.max(stats.hudBitmapLongest, ++stats.hudBitmapStreak);
          gpu.overlay(overlay.canvas.transferToImageBitmap());
        }
        gpu.finish();
      }
    } finally {
      contexts[0] = screen;
    }
    reset();
    return true;
  }
  return {
    gate,
    render,
    paint,
    mark,
    invalidate,
    pathData(path, view, p, n) {
      // A later path edit must invalidate both senders. Only one copies
      // the appended bytes. Existing packets retain their original prefix.
      if (n === undefined) gpu?.invalidateVectorPath?.(path);
      hudSender?.path(path, view, p, n);
    },
    reset,
    sample() {
      stats.directSampleTime = performance.now();
    },
    bind(s) {
      scene = s;
      stats.mode = 'direct';
    },
    schedule(tick) {
      if (!gpu) {
        if (stats.directState === 'lost') resumeTick = tick;
        return true;
      }
      if (gpu.remote && !gpu.ready()) {
        const wait = () => {
          if (!gpu) {
            if (stats.directState === 'lost') resumeTick = tick;
            return;
          }
          if (gpu.ready()) tick(performance.now());
          else requestAnimationFrame(wait);
        };
        requestAnimationFrame(wait);
        return true;
      }
      return visible && gpu.schedule?.(tick);
    },
    // A growing or fading web occasionally asks for a much larger native
    // path tile than the ones seeded for steady movement. Rasterize this
    // one-shot mask on the CPU before it enters the persistent GL atlas.
    // Avoid a new GPU path pipeline in the middle of a busy display frame.
    pathTile(v, p, id) {
      if (!active || !gpu.remote || p < 0 || p + 199 > v.byteLength) return false;
      const op = (k, code, target = id) =>
        v.getUint8(p + k) === code && v.getUint32(p + k + 1, true) === target;
      const f = (k) => v.getFloat32(p + k, true);
      if (
        !op(0, 0) ||
        !op(62, 17) ||
        !op(67, 3) ||
        !op(72, 21) ||
        !op(80, 6) ||
        !op(109, 10) ||
        !op(119, 14) ||
        !op(124, 4) ||
        !op(129, 6, 0) ||
        !op(158, 36, 0) ||
        v.getUint32(p + 163, true) !== id ||
        f(183) !== -60 ||
        f(187) !== -60 ||
        f(191) !== 120 ||
        f(195) !== 120
      )
        return false;
      stats.directPathTiles++;
      return true;
    },
    coldBar(v, p, ctx) {
      return active ? gpu.fadingBar(v, p, ctx) : 0;
    },
    notePose() {
      stats.directPoseGpu++;
    },
    combine: () => active,
    get bodies() {
      return gpu.bodies;
    },
    get rectangles() {
      return gpu.rectangles;
    },
    start: () => true,
    item(...args) {
      gpu.item(...args);
    },
    particles(...args) {
      gpu.particles(...args);
    },
    begin() {},
    flush() {},
  };
}
