// Offscreen, premultiplied WebGL2 pass for native loot and particle runs.
// The native Canvas compositor still owns ordering, clipping and all HUD draws.
export function createSpriteGpu(document, width, height, atlasSize, lost) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const gl = canvas.getContext('webgl2', {
    alpha: true,
    premultipliedAlpha: true,
    antialias: false,
    depth: false,
    stencil: false,
    preserveDrawingBuffer: false,
    failIfMajorPerformanceCaveat: true,
  });
  if (!gl) return null;
  canvas.addEventListener('webglcontextlost', lost);
  const vertex = `#version 300 es
    layout(location=0) in vec4 basis;
    layout(location=1) in vec2 position;
    layout(location=2) in vec4 source;
    layout(location=3) in float opacity;
    uniform vec4 viewport;
    out vec2 uv;
    out float alpha;
    flat out vec4 bounds;
    flat out vec4 particle;
    void main() {
      vec2 corner = vec2(gl_VertexID & 1, gl_VertexID >> 1);
      mat2 transform = mat2(basis.xy,basis.zw);
      vec2 point;
      particle = vec4(0.);
      // Negative source.x selects a tightly packed status/shadow tile.
      vec2 origin = vec2(source.x < 0. ? -source.x-1. : source.x, source.y);
      bounds = source.x < 0. ? vec4(origin + 0.5, origin + max(source.zw - 0.5, vec2(0.5))) / ${atlasSize}.0
                            : vec4(0.,0.,1.,1.);
      if (source.z < 0.) {
        float radius = basis.x * 5.;
        uv = (corner - .5) * (vec2(basis.y,0.)*2.+2.*radius+1.);
        point = position+uv;
        particle=vec4(basis.yzw,-basis.x);
      } else if (source.w < 0.) {
        // The original unit square has an orthogonal, uniform transform.
        // Extend by half a pixel on each side for analytical edge coverage.
        float side = length(basis.xy);
        uv = (corner - .5) * (side + 1.);
        point = position + transform * (uv / side);
        particle = vec4(source.xyz, side);
      } else {
        point = transform * ((corner - .5) * vec2(90.,80.)) + position;
        uv = (origin + corner * source.zw) / ${atlasSize}.0;
      }
      vec2 clip = (point - viewport.xy) / viewport.zw * 2. - 1.;
      gl_Position = vec4(clip.x,-clip.y,0.,1.);
      alpha = opacity;
    }`;
  const fragment = `#version 300 es
    precision highp float;
    uniform sampler2D atlas;
    in vec2 uv;
    in float alpha;
    flat in vec4 bounds;
    flat in vec4 particle;
    out vec4 color;
    float stroke(float right, float radius){
      if (right <= -particle.x) return 0.;
      float dx=max(max(-particle.x-uv.x,uv.x-right),0.);
      return clamp(radius+.5-length(vec2(dx,uv.y)),0.,min(1.,2.*radius));
    }
    void main() {
      if (particle.w < 0.) {
        float k=-particle.w;
        float a=stroke(particle.x,5.*k),b=stroke(particle.y,3.*k),c=stroke(particle.z,3.5*k);
        color=vec4(vec3(34./255.),1.)*a;
        color=mix(color,vec4(vec3(221.,52.,52.)/255.,1.),b);
        color=mix(color,vec4(vec3(117.,221.,52.)/255.,1.),c);
      } else if (particle.w > 0.) {
        vec2 cover = clamp(.5 * (particle.w + 1.) - abs(uv), 0., min(1.,particle.w));
        color = vec4(particle.xyz,1.) * (alpha * cover.x * cover.y);
      } else {
        color = texture(atlas, clamp(uv, bounds.xy, bounds.zw)) * alpha;
      }
    }`;
  const program = gl.createProgram();
  if (!program) return null;
  for (const [type, code] of [
    [gl.VERTEX_SHADER, vertex],
    [gl.FRAGMENT_SHADER, fragment],
  ]) {
    const shader = gl.createShader(type);
    if (!shader) return null;
    gl.shaderSource(shader, code);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
    gl.deleteShader(shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    gl.deleteProgram(program);
    return null;
  }
  gl.useProgram(program);
  const viewport = gl.getUniformLocation(program, 'viewport');
  const buffer = gl.createBuffer();
  const texture = gl.createTexture();
  if (!buffer || !texture) return null;
  gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
  gl.bufferData(gl.ARRAY_BUFFER, 8192 * 44, gl.STREAM_DRAW);
  for (const [location, components, offset] of [
    [0, 4, 0],
    [1, 2, 16],
    [2, 4, 24],
    [3, 1, 40],
  ]) {
    gl.enableVertexAttribArray(location);
    gl.vertexAttribPointer(location, components, gl.FLOAT, false, 44, offset);
    gl.vertexAttribDivisor(location, 1);
  }
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, atlasSize, atlasSize);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  gl.enable(gl.SCISSOR_TEST);
  if (
    gl.getError() !== gl.NO_ERROR ||
    gl.drawingBufferWidth !== width ||
    gl.drawingBufferHeight !== height
  )
    return null;

  let uploaded = -1;
  function draw(ctx, atlas, version, data, count, x, y, w, h) {
    if (gl.isContextLost() || w < 1 || h < 1) return false;
    // Grow only when a window resize makes the occupied rectangle larger.
    // Camera movement and animation never resize the drawing buffer.
    if (w > width || h > height) {
      canvas.width = width = Math.max(width, ctx.canvas.width);
      canvas.height = height = Math.max(height, ctx.canvas.height);
      if (gl.drawingBufferWidth !== width || gl.drawingBufferHeight !== height) {
        lost();
        return false;
      }
    }
    if (atlas && uploaded !== version) {
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, atlas);
      if (gl.getError() !== gl.NO_ERROR) {
        lost();
        return false;
      }
      uploaded = version;
    }
    gl.scissor(0, 0, w, h);
    gl.viewport(0, 0, w, h);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.uniform4f(viewport, x, y, w, h);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, data, 0, count * 11);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, count);
    if (gl.isContextLost()) return false;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.drawImage(canvas, 0, height - h, w, h, x, y, w, h);
    return true;
  }

  // Only long contiguous runs reach this pass. A separate fixed-size atlas
  // keeps health plates and shadows resident across changing loot uploads.
  // Keys for immutable text tiles are weak. Mutable native handles are
  // invalidated before any command can modify or replace their source.
  let rectTexture,
    stamp = 0;
  const images = new WeakMap(),
    handles = new Map(),
    cells = [];
  function invalidate(id) {
    const slot = handles.get(id);
    if (slot) {
      handles.delete(id);
      slot.used = -1;
    }
  }
  function rectangles(ctx, sources, ids, data, count, x, y, w, h) {
    if (gl.isContextLost()) return false;
    if (!rectTexture) {
      rectTexture = gl.createTexture();
      if (!rectTexture) return false;
      gl.bindTexture(gl.TEXTURE_2D, rectTexture);
      gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, atlasSize, atlasSize);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    } else gl.bindTexture(gl.TEXTURE_2D, rectTexture);
    try {
      stamp++;
      let uploads = 0;
      for (let j = 0; j < count; j++) {
        if (data[j * 11 + 8] < 0) continue;
        const src = sources[j],
          id = ids[j];
        if (data[j * 11 + 8] > src.width || data[j * 11 + 9] > src.height) return false;
        let slot = id ? handles.get(id) : images.get(src);
        if (!slot || slot.used < 0) {
          if (src.width > 126 || src.height > 126 || uploads >= 4) return false;
          let index = cells.length;
          if (index >= 64) {
            index = 0;
            for (let k = 1; k < 64; k++) if (cells[k].used < cells[index].used) index = k;
            const old = cells[index];
            if (old.used >= stamp - 8) return false;
            if (old.id) handles.delete(old.id);
            old.used = -1;
          }
          const u = (index % 8) * 128 + 1,
            v = (index >> 3) * 128 + 1;
          gl.texSubImage2D(gl.TEXTURE_2D, 0, u, v, gl.RGBA, gl.UNSIGNED_BYTE, src);
          if (gl.getError() !== gl.NO_ERROR) return false;
          uploads++;
          slot = cells[index] = { u, v, id, used: stamp };
          if (id) handles.set(id, slot);
          else images.set(src, slot);
        }
        slot.used = stamp;
        data[j * 11 + 6] = -slot.u - 1;
        data[j * 11 + 7] = slot.v;
      }
      return draw(ctx, null, 0, data, count, x, y, w, h);
    } finally {
      gl.bindTexture(gl.TEXTURE_2D, texture);
    }
  }

  // One 4 MiB page dedicated to reusable creature frames. Small and
  // large slots have independent LRU lists. Frame surfaces are pooled,
  // so their object identity alone is not a valid texture key.
  const resident = new WeakMap(),
    small = [],
    large = [];
  let bodyTexture,
    shrink,
    serial = 0;
  function bodies(ctx, sources, data, count, x, y, w, h) {
    if (gl.isContextLost()) return false;
    if (!bodyTexture) {
      bodyTexture = gl.createTexture();
      if (!bodyTexture) return false;
      gl.bindTexture(gl.TEXTURE_2D, bodyTexture);
      gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, atlasSize, atlasSize);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    } else gl.bindTexture(gl.TEXTURE_2D, bodyTexture);
    try {
      serial++;
      let uploads = 0;
      for (let j = 0; j < count; j++) {
        const f = sources[j],
          i = j * 11;
        let slot = resident.get(f);
        if (!slot || slot.version !== f.version) {
          if (uploads >= 4) return false;
          const big = f.width > 64,
            side = big ? 128 : 64,
            slots = big ? large : small,
            cap = (atlasSize / side) ** 2 / 2;
          let index = slot && slot.version !== -1 ? slot.index : slots.length;
          if (index >= cap) {
            index = 0;
            for (let k = 1; k < cap; k++) if (slots[k].used < slots[index].used) index = k;
            const old = slots[index];
            if (old.used >= serial - 3) return false;
            old.version = -1;
          }
          let image = f.canvas;
          if (f.width > 128) {
            // A zoom can temporarily retain a much larger fallback tier.
            // Limit the upload to the far-view resolution.
            if (!shrink) {
              const temp = document.createElement('canvas');
              temp.width = temp.height = 128;
              shrink = temp.getContext('2d');
            }
            if (!shrink || shrink.isContextLost?.()) return false;
            shrink.clearRect(0, 0, 128, 128);
            shrink.drawImage(image, 0, 0, 128, 128);
            image = shrink.canvas;
          }
          const u = (index * side) % atlasSize,
            v = (big ? atlasSize / 2 : 0) + Math.floor((index * side) / atlasSize) * side;
          gl.texSubImage2D(gl.TEXTURE_2D, 0, u, v, gl.RGBA, gl.UNSIGNED_BYTE, image);
          if (gl.getError() !== gl.NO_ERROR) return false;
          uploads++;
          slot = slots[index] = { u, v, index, version: f.version, used: serial };
          resident.set(f, slot);
        }
        slot.used = serial;
        data[i + 6] = -slot.u - 1;
        data[i + 7] = slot.v;
      }
      return draw(ctx, null, 0, data, count, x, y, w, h);
    } finally {
      gl.bindTexture(gl.TEXTURE_2D, texture);
    }
  }
  return { draw, rectangles, bodies, invalidate };
}
