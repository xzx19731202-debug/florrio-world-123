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
    flat out vec4 particle;
    void main() {
      vec2 corner = vec2(gl_VertexID & 1, gl_VertexID >> 1);
      mat2 transform = mat2(basis.xy,basis.zw);
      vec2 point;
      particle = vec4(0.);
      if (source.w < 0.) {
        // The original unit square has an orthogonal, uniform transform.
        // Extend by half a pixel on each side for analytical edge coverage.
        float side = length(basis.xy);
        uv = (corner - .5) * (side + 1.);
        point = position + transform * (uv / side);
        particle = vec4(source.xyz, side);
      } else {
        point = transform * ((corner - .5) * vec2(90.,80.)) + position;
        uv = (source.xy + corner * source.zw) / ${atlasSize}.0;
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
    flat in vec4 particle;
    out vec4 color;
    void main() {
      if (particle.w > 0.) {
        vec2 cover = clamp(.5 * (particle.w + 1.) - abs(uv), 0., min(1.,particle.w));
        color = vec4(particle.xyz,1.) * (alpha * cover.x * cover.y);
      } else {
        color = texture(atlas, uv) * alpha;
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
  return { draw };
}
