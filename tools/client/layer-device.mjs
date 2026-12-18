// All targets share one premultiplied atlas. A strip is drawn into the
// existing world atlas, the UI group into a GPU texture, and the final
// commands directly into the presentation framebuffer.
export function createLayerDevice(host) {
  const { gl, atlas: world } = host;
  const stats = {
    layerHudFrames: 0,
    layerStripFrames: 0,
    layerHudCompat: 0,
    layerStripCompat: 0,
    layerGlyphBuilds: 0,
    layerMaskBuilds: 0,
    layerPathMeshes: 0,
    layerPathShares: 0,
    layerMaskPasses: 0,
    layerReason: '',
    layerHits: 0,
    layerUploads: 0,
    layerEvictions: 0,
    layerUploadPixels: 0,
    layerDraws: 0,
    layerInstances: 0,
    layerBufferBytes: 0,
    layerBufferSaved: 0,
    layerGroupReuse: 0,
    layerListReuse: 0,
    layerEntries: 0,
    layerPeakEntries: 0,
    layerPeakPixels: 0,
    layerLivePixels: 0,
    layerAtlasBytes: 2048 * 3072 * 4,
    layerCompatPixels: 0,
    layerCompatStreak: 0,
    layerCompatLongest: 0,
  };
  const vert = `#version 300 es
    layout(location=0) in vec4 axes;
    layout(location=1) in vec4 target;
    layout(location=2) in vec4 param;
    layout(location=3) in vec4 tint;
    layout(location=4) in vec4 clip;
    layout(location=5) in vec4 flags;
    uniform vec2 viewport;
    out vec2 pos;
    out vec2 unit;
    out vec2 local;
    flat out vec4 shape;
    flat out vec4 color;
    flat out vec4 crop;
    flat out vec4 extra;
    flat out float radius;
    void main(){
      vec2 q=vec2(gl_VertexID&1,gl_VertexID>>1);
      mat2 transform=mat2(axes.xy,axes.zw);
      pos=target.xy+transform*(q-.5);
      if(flags.y==1.||flags.y==4.||flags.y==7.){
        pos=q*abs(viewport);
        q=inverse(transform)*(pos-target.xy)+.5;
      }
      unit=q;
      gl_Position=vec4((pos*2./abs(viewport)-1.)*vec2(1.,sign(viewport.y)),0.,1.);
      local=(target.z==1.||target.z==2.)?(q*2.-1.)*(param.xy+flags.w):param.xy+q*param.zw;
      if(target.z==3.||target.z==4.)local=clip.xy+q*clip.zw;
      shape=param;
      crop=clip;
      radius=tint.w;
      color=vec4(tint.rgb,1.)*target.a;
      extra=vec4(target.z,flags.xyz);
    }`;
  const frag = `#version 300 es
    precision highp float;
    uniform sampler2D images;
    uniform sampler2D layer;
    uniform sampler2D backdrop;
    uniform ivec2 copyOffset;
    in vec2 pos;
    in vec2 unit;
    in vec2 local;
    flat in vec4 shape;
    flat in vec4 color;
    flat in vec4 crop;
    flat in vec4 extra;
    flat in float radius;
    out vec4 result;
    float box(vec2 p,vec2 halfSize,float r) {
      vec2 q=abs(p)-halfSize+r;
      return length(max(q,0.))+min(max(q.x,q.y),0.)-r;
    }
    float circle(vec2 p,vec2 size) {
      vec2 q=p/max(size,vec2(0.0001));
      return (length(q)-1.)*min(size.x,size.y);
    }
    float segmentDistance(vec2 p,vec2 a,vec2 b) {
      vec2 d=b-a;
      vec2 v=p-a-d*clamp(dot(p-a,d)/max(1e-10,dot(d,d)),0.,1.);
      return dot(v,v);
    }
    float cross2(vec2 a,vec2 b){return a.x*b.y-a.y*b.x;}
    float coverage(float d,float border){
      float width=max(0.00001,length(vec2(dFdx(d),dFdy(d))));
      return clamp(.5+(border-d)/width,0.,1.)-(border>0.?clamp(.5+(-border-d)/width,0.,1.):0.);
    }
    float lum(vec3 c){return dot(c,vec3(.3,.59,.11));}
    float low(vec3 c){return min(c.r,min(c.g,c.b));}
    float high(vec3 c){return max(c.r,max(c.g,c.b));}
    vec3 withLum(vec3 c,float l){
      c+=l-lum(c);
      float n=low(c),x=high(c);
      if(n<0.)c=l+(c-l)*l/max(l-n,.00001);
      if(x>1.)c=l+(c-l)*(1.-l)/max(x-l,.00001);
      return c;
    }
    vec3 withSat(vec3 c,vec3 ref){
      return (c-low(c))*(high(ref)-low(ref))/max(.00001,high(c)-low(c));
    }
    vec3 hard(vec3 src,vec3 dst){
      return mix(2.*src*dst,1.-2.*(1.-src)*(1.-dst),greaterThan(src,vec3(.5)));
    }
    // The blend functions take unassociated colours. Composite only
    // once in premultiplied space to preserve translucent edge pixels.
    vec4 blend(vec4 s,vec4 d,float mode){
      if(mode==1.)return s*d.a;
      if(mode==4.)return d*s.a;
      if(mode==7.)return s;
      vec3 a=s.rgb/max(s.a,.00001),b=d.rgb/max(d.a,.00001),rgb;
      if(mode==8.)rgb=abs(a-b);
      else if(mode==10.)rgb=a*b;
      else if(mode==11.)rgb=withLum(withSat(b,a),lum(b));
      else if(mode==12.)rgb=withLum(withSat(a,b),lum(b));
      else if(mode==13.)rgb=hard(b,a);
      else if(mode==14.)rgb=min(a,b);
      else if(mode==15.)rgb=hard(a,b);
      else {
        vec3 g=mix(((16.*b-12.)*b+4.)*b,sqrt(b),greaterThan(b,vec3(.25)));
        rgb=b+(2.*a-1.)*mix(b*(1.-b),g-b,greaterThan(a,vec3(.5)));
      }
      return s*(1.-d.a)+d*(1.-s.a)+vec4(rgb,1.)*s.a*d.a;
    }
    void main(){
      float mode=extra.z;
      vec4 c=color;
      if(extra.x==1.||extra.x==2.){
        float d=extra.x==2.?circle(local,shape.xy):box(local,shape.xy,shape.z);
        c*=coverage(d,shape.w);
      }else if(extra.x==3.){
        float dist=1e20;vec2 prev=vec2(0.);
        for(int i=1;i<=8;i++){
          float t=float(i)*.125;
          vec2 q=t*(2.*(1.-t)*shape.xy+t*shape.zw);
          dist=min(dist,segmentDistance(local,prev,q));
          prev=q;
        }
        c*=coverage(sqrt(dist)-radius,0.);
      }else if(extra.x==4.){
        vec2 a=shape.xy,b=shape.zw;
        float dir=sign(cross2(a,b));
        vec3 edge=dir*vec3(cross2(a,local),cross2(b-a,local-a),cross2(-b,local-b));
        vec3 weights=clamp(edge/max(fwidth(edge),vec3(.000001))+.5,0.,1.);
        c*=abs(dir)*weights.x*weights.y*weights.z;
      }else{
        vec2 margin=min(shape.zw*.5,vec2(.5));
        vec2 uv=clamp(local,shape.xy+margin,shape.xy+shape.zw-margin);
        if(extra.y==0.)uv=floor(uv)+.5;
        if(extra.x==5.)c*=texture(layer,uv/vec2(textureSize(layer,0)));
        else c*=texture(images,uv/vec2(2048.,3072.));
      }
      float clipAlpha=1.;
      if(extra.w>0.){
        vec2 q=pos-crop.xy;
        if(extra.w>1.){float a=extra.w-5.;q=mat2(cos(a),sin(a),-sin(a),cos(a))*q;}
        float d=radius<0.?circle(q,crop.zw):box(q,crop.zw,radius);
        clipAlpha=coverage(d,0.);
        if(radius==-2.)clipAlpha=1.-clipAlpha;
      }
      if(mode==1.||mode==4.||mode==7.||mode==8.||mode>=10.){
        if(any(lessThan(unit,vec2(0.)))||any(greaterThan(unit,vec2(1.))))c=vec4(0.);
        vec4 b=texelFetch(backdrop,ivec2(gl_FragCoord.xy)-copyOffset,0);
        result=mix(b,blend(c,b,mode),clipAlpha);
      }else result=c*clipAlpha;
    }`;
  function program(v, f) {
    const obj = gl.createProgram();
    for (const [kind, code] of [
      [gl.VERTEX_SHADER, v],
      [gl.FRAGMENT_SHADER, f],
    ]) {
      const s = gl.createShader(kind);
      gl.shaderSource(s, code);
      gl.compileShader(s);
      gl.attachShader(obj, s);
      gl.deleteShader(s);
    }
    gl.linkProgram(obj);
    if (!gl.getProgramParameter(obj, gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(obj));
    return obj;
  }
  const shader = program(vert, frag);
  gl.useProgram(shader);
  const viewport = gl.getUniformLocation(shader, 'viewport'),
    offset = gl.getUniformLocation(shader, 'copyOffset');
  gl.uniform1i(gl.getUniformLocation(shader, 'images'), 0);
  gl.uniform1i(gl.getUniformLocation(shader, 'layer'), 1);
  gl.uniform1i(gl.getUniformLocation(shader, 'backdrop'), 2);
  const target = gl.createFramebuffer();
  function texture() {
    const t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return t;
  }
  const images = texture();
  gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, 2048, 3072);
  const layer = texture(),
    backdrop = texture();
  let lw = 0,
    lh = 0,
    bw = 0,
    bh = 0,
    groupValid = false;
  // Pages are evicted atomically. The map owns only live positions.
  // In-flight draws have already been submitted before reusing a page.
  function pages(n, w, h, top) {
    return Array.from({ length: n }, (_, i) => ({
      x: (i * w) % 2048,
      y: top + Math.floor((i * w) / 2048) * h,
      w,
      h,
      rows: [],
      used: 0,
      keys: [],
      time: 0,
      pixels: 0,
      readers: 0,
      serial: 0,
    }));
  }
  const small = pages(4, 512, 512, 1024),
    large = pages(2, 1024, 1024, 0);
  const normal = small.concat(large);
  const wide = pages(1, 2048, 512, 1536);
  const transient = pages(8, 512, 512, 2048);
  const allPages = normal.concat(wide, transient);
  const slots = new Map();
  // Lists depend on page placement, not the contents of unrelated pages.
  // A bit per target lets an eviction invalidate just its dependent lists.
  let recording = 0,
    invalid = 3;
  function touch(p) {
    p.serial = serial;
    p.time = now;
    p.readers = (p.readers || 0) | recording;
  }
  function reuse() {
    if (invalid & recording) return false;
    for (const p of allPages) if (p.readers & recording) touch(p);
    return true;
  }
  function record() {
    for (const p of allPages) p.readers &= ~recording;
    invalid &= ~recording;
  }
  let serial = 0,
    nextSweep = 0,
    now = 0;
  function evict(p) {
    for (const k of p.keys) slots.delete(k);
    stats.layerLivePixels -= p.pixels;
    stats.layerEntries = slots.size;
    p.pixels = 0;
    p.time = p.serial = p.used = p.keys.length = p.rows.length = 0;
    groupValid = false;
    invalid |= p.readers;
    p.readers = 0;
    stats.layerEvictions++;
  }
  function reserve(key, w, h) {
    if (w > 2048 || h > 1024 || !(w > 0 && h > 0)) return;
    const dynamic =
      typeof key === 'string' && (key[0] === 'p' || key[0] === 's') && w <= 512 && h <= 512;
    const bank = dynamic ? transient : w > 1024 ? wide : w > 512 || h > 512 ? large : normal;
    const height = (h + 7) & ~7;
    let page, row;
    for (const p of bank) {
      if (p.keys.length >= 1024) continue;
      for (const r of p.rows)
        if (r.h >= h && r.h <= height + 8 && p.w - r.x >= w && (!row || row.h > r.h)) {
          page = p;
          row = r;
        }
      if (row && row.h === height) break;
    }
    if (!page) {
      page = bank.find((p) => p.keys.length < 1024 && p.used + height <= p.h);
      if (!page) {
        for (const p of bank)
          if (p.serial !== serial && height <= p.h && (!page || p.serial < page.serial)) page = p;
        if (!page) {
          // Make space at the next transaction boundary, never under
          // already-recorded commands that still depend on this page.
          pressure = bank.find((p) => p.w >= w && p.h >= height);
          return;
        }
        evict(page);
      }
      row = { x: 0, y: page.used, h: height };
      page.rows.push(row);
      page.used += height;
    }
    const slot = { x: page.x + row.x, y: page.y + row.y, w, h, page };
    row.x += w;
    touch(page);
    page.keys.push(key);
    slots.set(key, slot);
    trackAllocation(page, w * h);
    return slot;
  }
  function trackAllocation(page, pixels) {
    page.pixels = (page.pixels || 0) + pixels;
    stats.layerLivePixels += pixels;
    stats.layerEntries = slots.size;
    stats.layerPeakEntries = Math.max(stats.layerPeakEntries, slots.size);
    stats.layerPeakPixels = Math.max(stats.layerPeakPixels, stats.layerLivePixels);
  }
  function tile(key, w, h, source) {
    const prev = slots.get(key);
    if (prev) {
      touch(prev.page);
      stats.layerHits++;
      return prev;
    }
    if (!source) return;
    const slot = reserve(key, w, h);
    if (!slot) return;
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, images);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, slot.x, slot.y, w, h, gl.RGBA, gl.UNSIGNED_BYTE, source);
    stats.layerUploadPixels += w * h;
    stats.layerUploads++;
    return slot;
  }
  const streams = Array.from({ length: 3 }, () => ({
    buffer: gl.createBuffer(),
    vao: gl.createVertexArray(),
    shadow: new Float32Array(0),
    size: 0,
    index: -1,
  }));
  function bind(stream, start) {
    if (stream.index === start) return;
    for (let i = 0; i < 6; i++) {
      gl.enableVertexAttribArray(i);
      gl.vertexAttribPointer(i, 4, gl.FLOAT, false, 96, start * 96 + i * 16);
      gl.vertexAttribDivisor(i, 1);
    }
    stream.index = start;
  }
  function sync(stream, list, retained) {
    const data = list.values,
      n = list.count * 24;
    gl.bindVertexArray(stream.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, stream.buffer);
    if (retained) {
      stats.layerBufferSaved += n * 4;
      return true;
    }
    if (n > stream.shadow.length) {
      stream.shadow = new Float32Array(data.length);
      gl.bufferData(gl.ARRAY_BUFFER, data.byteLength, gl.DYNAMIC_DRAW);
      stream.size = 0;
    }
    const previous = stream.shadow;
    const same = stream.size === n;
    let first = 0,
      last = n;
    const limit = Math.min(n, stream.size);
    while (first < limit && previous[first] === data[first]) first++;
    if (same) while (last > first && previous[last - 1] === data[last - 1]) last--;
    if (last > first) {
      gl.bufferSubData(gl.ARRAY_BUFFER, first * 4, data, first, last - first);
      if (first === 0 && last === data.length) previous.set(data);
      else previous.set(data.subarray(first, last), first);
      stats.layerBufferBytes += (last - first) * 4;
    }
    stats.layerBufferSaved += (n - last + first) * 4;
    stream.size = n;
    return same && last === first;
  }
  function draw(list, retained) {
    flushMasks();
    const { w, h, id, count, values } = list;
    const stream = streams[id];
    const unchanged = sync(stream, list, retained);
    if (id === 1 && unchanged && groupValid && lw === w && lh === h) {
      stats.layerGroupReuse++;
      return;
    }
    gl.useProgram(shader);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, images);
    gl.activeTexture(gl.TEXTURE1);
    if (id === 1 && (lw !== w || lh !== h)) {
      gl.bindTexture(gl.TEXTURE_2D, layer);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      lw = w;
      lh = h;
    }
    gl.bindTexture(gl.TEXTURE_2D, id === 0 && lw ? layer : images);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, bw ? backdrop : images);
    gl.uniform2f(viewport, w, id ? h : -h);
    const y = id === 2 ? 1792 : 0;
    gl.viewport(0, y, w, h);
    if (id) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, target);
      gl.framebufferTexture2D(
        gl.FRAMEBUFFER,
        gl.COLOR_ATTACHMENT0,
        gl.TEXTURE_2D,
        id === 1 ? layer : world,
        0,
      );
      if (id === 2) {
        gl.enable(gl.SCISSOR_TEST);
        gl.scissor(0, y, w, h);
      }
      gl.clear(gl.COLOR_BUFFER_BIT);
      if (id === 2) gl.disable(gl.SCISSOR_TEST);
      else groupValid = true;
    } else gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    for (let start = 0; start < count; ) {
      const i = start * 24,
        mode = values[i + 21];
      let end = start + 1;
      const full = mode === 1 || mode === 4 || mode === 7;
      const readback = full || mode === 8 || mode >= 10;
      if (!readback) while (end < count && values[end * 24 + 21] === mode) end++;
      if (mode === 9) gl.blendFunc(gl.ONE, gl.ONE);
      else if (mode === 2) gl.blendFunc(gl.DST_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
      else if (mode === 3) gl.blendFunc(gl.ONE_MINUS_DST_ALPHA, gl.ONE);
      else if (mode === 5) gl.blendFunc(gl.ZERO, gl.ONE_MINUS_SRC_ALPHA);
      else if (mode === 6) gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_COLOR);
      if (readback) {
        const rx = (Math.abs(values[i]) + Math.abs(values[i + 2])) * 0.5;
        const ry = (Math.abs(values[i + 1]) + Math.abs(values[i + 3])) * 0.5;
        const left = full ? 0 : Math.max(0, Math.floor(values[i + 4] - rx));
        const cy = id ? values[i + 5] : h - values[i + 5];
        const top = full ? 0 : Math.max(0, Math.floor(cy - ry));
        const width = full ? w : Math.min(w, Math.ceil(values[i + 4] + rx)) - left;
        const height = full ? h : Math.min(h, Math.ceil(cy + ry)) - top;
        if (width <= 0 || height <= 0) {
          start = end;
          continue;
        }
        gl.bindTexture(gl.TEXTURE_2D, backdrop);
        if (width > bw || height > bh) {
          bw = Math.max(bw, width);
          bh = Math.max(bh, height);
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, bw, bh, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
        }
        gl.copyTexSubImage2D(gl.TEXTURE_2D, 0, 0, 0, left, top + y, width, height);
        gl.uniform2i(offset, left, top + y);
        gl.disable(gl.BLEND);
      }
      bind(stream, start);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, end - start);
      if (readback) gl.enable(gl.BLEND);
      else if (mode) gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      stats.layerDraws++;
      start = end;
    }
    if (id === 2) stats.layerStripFrames++;
    if (!id) {
      stats.layerHudFrames++;
      stats.layerCompatStreak = 0;
    }
    stats.layerInstances += count;
  }
  // Pack independent path masks in one MSAA stencil pass. Their guard
  // pixels keep adjacent winding regions disjoint. Only resolve used rows.
  const side = 512;
  let mesh,
    resolve,
    mask,
    triangles,
    points,
    vertices = 0,
    nextX = 0,
    nextY = 0,
    rowHeight = 0;
  const xy = new Float32Array(6 * 32768);
  const jobs = [];
  let jobCount = 0,
    maskRule;
  function setupMasks() {
    mesh = program(
      `#version 300 es
      layout(location=0) in vec2 pos;
      void main(){gl_Position=vec4(pos/256.-1.,0.,1.);}`,
      `#version 300 es
      precision highp float;
      out vec4 outColor;
      void main(){outColor=vec4(1.);}`,
    );
    const samples = Math.min(4, gl.getParameter(gl.MAX_SAMPLES));
    mask = gl.createFramebuffer();
    resolve = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, mask);
    for (const [kind, at] of [
      [gl.RGBA8, gl.COLOR_ATTACHMENT0],
      [gl.DEPTH24_STENCIL8, gl.DEPTH_STENCIL_ATTACHMENT],
    ]) {
      const buffer = gl.createRenderbuffer();
      gl.bindRenderbuffer(gl.RENDERBUFFER, buffer);
      gl.renderbufferStorageMultisample(gl.RENDERBUFFER, samples, kind, side, side);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, at, gl.RENDERBUFFER, buffer);
    }
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE)
      throw Error('WebGL2 mask target unavailable');
    gl.bindFramebuffer(gl.FRAMEBUFFER, resolve);
    const tex = texture();
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, side, side);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    triangles = gl.createVertexArray();
    points = gl.createBuffer();
    gl.bindVertexArray(triangles);
    gl.bindBuffer(gl.ARRAY_BUFFER, points);
    gl.bufferData(gl.ARRAY_BUFFER, xy.byteLength, gl.STREAM_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  }
  function flushMasks() {
    if (!jobCount) return;
    if (!mesh) setupMasks();
    gl.bindFramebuffer(gl.FRAMEBUFFER, mask);
    gl.bindVertexArray(triangles);
    gl.bindBuffer(gl.ARRAY_BUFFER, points);
    xy.set([0, 0, side, 0, 0, side, side, side], vertices);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, xy, 0, vertices + 8);
    gl.useProgram(mesh);
    gl.viewport(0, 0, side, side);
    gl.enable(gl.STENCIL_TEST);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.STENCIL_BUFFER_BIT);
    gl.stencilFunc(gl.ALWAYS, 0, 255);
    gl.stencilOpSeparate(gl.FRONT, gl.KEEP, gl.KEEP, gl.INCR_WRAP);
    gl.stencilOpSeparate(gl.BACK, gl.KEEP, gl.KEEP, gl.DECR_WRAP);
    gl.colorMask(false, false, false, false);
    gl.drawArrays(gl.TRIANGLES, 0, vertices / 2);
    gl.colorMask(true, true, true, true);
    gl.stencilOp(gl.KEEP, gl.KEEP, gl.KEEP);
    gl.stencilFunc(gl.NOTEQUAL, 0, maskRule === 'evenodd' ? 1 : 255);
    gl.drawArrays(gl.TRIANGLE_STRIP, vertices / 2, 4);
    gl.disable(gl.STENCIL_TEST);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, resolve);
    const h = nextY + rowHeight;
    gl.blitFramebuffer(0, 0, side, h, 0, 0, side, h, gl.COLOR_BUFFER_BIT, gl.NEAREST);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, resolve);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, images);
    for (let j = 0; j < jobCount; j++) {
      const item = jobs[j],
        slot = item.slot;
      gl.copyTexSubImage2D(gl.TEXTURE_2D, 0, slot.x, slot.y, item.x, item.y, slot.w, slot.h);
      item.slot = null;
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    jobCount = vertices = nextX = nextY = rowHeight = 0;
    stats.layerMaskPasses++;
  }
  const opcodes = [11, 12, 6, 15, 42, 13, 14, 5];
  let firstX, firstY, lastX, lastY, sub;
  function vertex(x, y) {
    if (sub < 0) {
      sub = 1;
      lastX = firstX;
      lastY = firstY;
    }
    if (!sub) {
      firstX = x;
      firstY = y;
    } else if (sub > 1) {
      xy[vertices++] = firstX;
      xy[vertices++] = firstY;
      xy[vertices++] = lastX;
      xy[vertices++] = lastY;
      xy[vertices++] = x;
      xy[vertices++] = y;
    }
    lastX = x;
    lastY = y;
    sub++;
  }
  function polygon(key, w, h, bytes, density, left, top, rule, count) {
    if (w > side || h > side || bytes.length > 3000) return;
    if (maskRule !== rule) flushMasks();
    maskRule = rule;
    if (nextX + w > side) {
      nextX = 0;
      nextY += rowHeight;
      rowHeight = 0;
    }
    if (nextY + h > side || vertices + 6 * 256 + 8 > xy.length || jobCount >= 512) flushMasks();
    const v = count ? null : new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength),
      initial = vertices;
    const sx = nextX - left,
      sy = nextY - top;
    sub = 0;
    // Convert either packet encoding into oriented fans. Opposite-facing
    // triangles cancel in the stencil, including holes and self-crossings.
    let i = 0;
    function number() {
      if (count) return bytes[i++];
      const x = v.getFloat32(i, true);
      i += 4;
      return x;
    }
    while (i < (count || bytes.length)) {
      const op = count ? bytes[i] : opcodes[bytes[i] - 63];
      i += count ? 2 : 5;
      if (op === 5) {
        if (sub) {
          lastX = firstX;
          lastY = firstY;
          sub = -1;
        }
        continue;
      }
      const x = number() * density + sx,
        y = number() * density + sy;
      if (op === 11 || op === 12) {
        if (op === 11) sub = 0;
        vertex(x, y);
      } else if (op === 6) {
        const u = x + number() * density,
          z = y + number() * density;
        sub = 0;
        vertex(x, y);
        vertex(u, y);
        vertex(u, z);
        vertex(x, z);
        lastX = x;
        lastY = y;
        sub = -1;
      } else if ((op === 13 || op === 14) && sub) {
        const u = number() * density + sx,
          z = number() * density + sy;
        const cubic = op === 14;
        const e = cubic ? number() * density + sx : u,
          f = cubic ? number() * density + sy : z;
        const a = lastX,
          b = lastY;
        const curvature = Math.abs(a - 2 * x + u) + Math.abs(b - 2 * y + z);
        const bound = cubic
          ? 3 * Math.max(curvature, Math.abs(x - 2 * u + e) + Math.abs(y - 2 * z + f))
          : curvature;
        const n = Math.max(1, Math.ceil(Math.sqrt(bound)));
        if (vertices - initial + n * 6 > 6 * 252) {
          vertices = initial;
          return;
        }
        for (let j = 1; j <= n; j++) {
          const t = j / n,
            q = 1 - t;
          if (cubic)
            vertex(
              q * q * q * a + 3 * q * t * (q * x + t * u) + t * t * t * e,
              q * q * q * b + 3 * q * t * (q * y + t * z) + t * t * t * f,
            );
          else vertex(q * q * a + 2 * q * t * x + t * t * u, q * q * b + 2 * q * t * y + t * t * z);
        }
      } else if (op === 15 || op === 42) {
        const rx = number() * density,
          ry = op === 15 ? rx : number() * density;
        const angle = op === 15 ? 0 : number(),
          start = number(),
          end = number(),
          ccw = bytes[i++] & 1;
        const turn = Math.PI * 2;
        let arc = end - start;
        if (ccw) arc = arc <= -turn ? -turn : arc > 0 ? (arc % turn) - turn : arc;
        else arc = arc >= turn ? turn : arc < 0 ? (arc % turn) + turn : arc;
        const n = Math.max(1, Math.ceil(Math.abs(arc) * Math.sqrt(Math.max(rx, ry))));
        if (!Number.isFinite(n) || vertices - initial + (n + 1) * 6 > 6 * 252) {
          vertices = initial;
          return;
        }
        const co = Math.cos(angle),
          si = Math.sin(angle);
        for (let j = 0; j <= n; j++) {
          const t = start + (arc * j) / n,
            u = Math.cos(t) * rx,
            z = Math.sin(t) * ry;
          vertex(x + co * u - si * z, y + si * u + co * z);
        }
      } else {
        vertices = initial;
        return;
      }
      if (vertices - initial >= 6 * 252) {
        vertices = initial;
        return;
      }
    }
    if (vertices === initial) return;
    const slot = reserve(key, w, h);
    if (!slot) {
      vertices = initial;
      return;
    }
    const job = (jobs[jobCount++] ??= {});
    job.x = nextX;
    job.y = nextY;
    job.slot = slot;
    nextX += w;
    rowHeight = Math.max(rowHeight, h);
    stats.layerPathMeshes++;
    return slot;
  }
  function restore() {
    flushMasks();
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.activeTexture(gl.TEXTURE0);
    host.restore();
  }
  function begin() {
    serial++;
    now = performance.now();
    if (now >= nextSweep) {
      nextSweep = now + 1000;
      for (const page of allPages)
        if (page.used && now - page.time > 30000) {
          evict(page);
          break;
        }
    }
  }
  function stop() {
    for (const page of allPages) if (page.used) evict(page);
    for (const t of [backdrop, layer]) {
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    }
    lw = lh = bw = bh = 0;
    groupValid = false;
    restore();
  }
  restore();
  let pressure;
  function prepare(strip) {
    recording = strip ? 2 : 1;
    if (pressure) {
      evict(pressure);
      pressure = null;
    }
    serial++;
    let cold,
      free = 0;
    for (const p of transient) {
      if (p.used < 370) free++;
      if (p.used && (!cold || p.time < cold.time || (p.time === cold.time && p.used > cold.used)))
        cold = p;
    }
    if (free < 2 && cold && cold.serial < serial - 1) evict(cold);
  }
  return { begin, prepare, reuse, record, tile, stats, draw, polygon, restore, stop };
}
