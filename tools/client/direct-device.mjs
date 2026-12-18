// Single shader and texture layout for main-thread and worker presentation.
export function createDirectDevice(canvas, size = 2048) {
  const gl = canvas.getContext('webgl2', {
    alpha: true,
    premultipliedAlpha: true,
    depth: false,
    stencil: false,
    antialias: false,
    preserveDrawingBuffer: false,
    failIfMajorPerformanceCaveat: true,
  });
  if (!gl) return null;
  const limit = 8192;

  const vs = `#version 300 es
    layout(location=0) in vec4 axes;
    layout(location=1) in vec4 rect;
    layout(location=2) in vec4 data;
    uniform vec2 pixel;
    uniform vec3 camera;
    uniform vec4 groundUV;
    uniform vec4 groundRect;
    uniform vec2 texel;
    out vec2 point;
    flat out vec4 bounds;
    flat out vec4 shape;
    flat out float alpha;
    void main(){
      vec2 q=vec2(gl_VertexID&1,gl_VertexID>>1);
      vec2 center=rect.xy;
      vec2 p=q-.5;
      alpha=data.z;
      bounds=vec4(0.);
      shape=vec4(0.);
      if(data.w==2.){
        point=p*(vec2(2.*axes.y,0.)+10.*axes.x+1.);
        shape=vec4(axes.yzw,-axes.x);
        bounds.x=rect.z;
        p=center+point;
      }else if(data.w==3.){
        float side=length(axes.xy);
        point=p*(side+1.);
        shape=vec4(rect.zw,data.x,side);
        p=center+mat2(axes.xy,axes.zw)*(point/side);
      }else if(data.w==6.){
        float len=length(axes.xy);
        vec2 axis=axes.xy/len;
        float bend=axes.w*len*.5;
        float border=rect.z+1.;
        point=q*vec2(len,abs(bend))+vec2(0.,min(0.,bend))+2.*p*border;
        p=center+mat2(axis,vec2(-axis.y,axis.x))*point;
        shape=vec4(len,axes.zw*len,0.);
        bounds=vec4(rect.zw,data.xy);
      }else if(data.w==8.){
        // One oriented quad for the shaft and both wings. Work in the
        // coordinate frame of the tip, with the shaft along the X axis.
        vec2 a=axes.xy-center;
        float len=length(a);
        vec2 axis=a/len;
        mat2 rot=mat2(axis,vec2(-axis.y,axis.x));
        vec2 b=(axes.zw-center)*rot;
        vec2 c=(rect.zw-center)*rot;
        float margin=data.x+1.;
        vec2 lo=min(vec2(0.),min(b,c))-margin;
        vec2 hi=max(vec2(len,0.),max(b,c))+margin;
        point=mix(lo,hi,q);
        p=center+rot*point;
        shape=vec4(len,b,0.);
        bounds=vec4(c,data.x,-1.);
      }else if(data.w==7.){
        vec2 r=vec2(length(axes.xy),length(axes.zw));
        point=2.*p*(r+1.);
        p=center+mat2(axes.xy,axes.zw)*(point/r);
        shape=vec4(-r,0.,0.);
        bounds=vec4(rect.zw,data.xy);
      }else{
        p=mat2(axes.xy,axes.zw)*p+center;
        if(data.w==1.)p=p*camera.z+camera.xy;
        point=(rect.zw+q*data.xy)*texel;
        bounds=vec4((rect.zw+.5)*texel,(rect.zw+max(vec2(.5),data.xy-.5))*texel);
      }
      if(data.w==5.) {
        p=q*data.xy;
        point=(p-groundUV.xy)*groundUV.zw;
        point=mix(groundRect.xy,groundRect.zw,point);
        bounds=groundRect+vec4(texel,-texel)*.5;
      }
      gl_Position=vec4(p*pixel+vec2(-1.,1.),0.,1.);
    }`;
  const fs = `#version 300 es
    precision highp float;
    uniform sampler2D atlas;
    in vec2 point;
    flat in vec4 bounds;
    flat in vec4 shape;
    flat in float alpha;
    out vec4 color;
    float line(float right,float radius){
      if(right<=-shape.x)return 0.;
      float dx=max(0.,max(-shape.x-point.x,point.x-right));
      return clamp(radius+.5-length(vec2(dx,point.y)),0.,min(1.,radius*2.));
    }
    float segment(vec2 p,vec2 v){
      vec2 delta=p-v*clamp(dot(p,v)/max(.000001,dot(v,v)),0.,1.);
      return dot(delta,delta);
    }
    // Use the same four subpixel locations for all three segments.
    // A sample where the wings meet the shaft still contributes once.
    float arrow(vec2 p){
      vec2 delta=p-vec2(clamp(p.x,0.,shape.x),0.);
      float d=min(dot(delta,delta),min(segment(p,shape.yz),segment(p,bounds.xy)));
      return step(d,bounds.z*bounds.z);
    }
    void main(){
      if(bounds.w<0.){
        vec2 u=dFdx(point),v=dFdy(point);
        vec2 a=(u-3.*v)*.125, b=(3.*u+v)*.125;
        float coverage=(arrow(point+a)+arrow(point-a)+arrow(point+b)+arrow(point-b))*.25;
        color=vec4(vec3(.2),1.)*(coverage*alpha);
      }else if(shape.w<0.){
        float k=-shape.w;
        color=vec4(vec3(34./255.),1.)*line(shape.x,5.*k);
        color=mix(color,vec4(vec3(221.,52.,52.)/255.,1.),line(shape.y,3.*k)*bounds.x);
        color=mix(color,vec4(vec3(117.,221.,52.)/255.,1.),line(shape.z,3.5*k)*alpha);
      }else if(shape.w>0.){
        vec2 cover=clamp(.5*(shape.w+1.)-abs(point),0.,min(1.,shape.w));
        color=vec4(shape.xyz,1.)*(cover.x*cover.y*alpha);
      }else if(shape.x>0.){
        // Invert the monotone X coordinate, then project to the closest
        // point of the actual quadratic. Clamping t keeps both round caps.
        vec2 c=shape.yz;
        vec2 k=vec2(shape.x,0.)-2.*c;
        float x=clamp(point.x,0.,shape.x);
        float t=x/(c.x+sqrt(max(0.,c.x*c.x+k.x*x)));
        for(int i=0;i<2;i++){
          vec2 d=c+k*t;
          vec2 e=(d+c)*t-point;
          t=clamp(t-dot(e,d)/max(.0001,2.*dot(d,d)+dot(e,k)),0.,1.);
        }
        float dist=length((2.*c+k*t)*t-point);
        color=vec4(bounds.yzw,1.)*clamp(bounds.x+.5-dist,0.,1.);
      }else if(shape.x<0.){
        if(bounds.w==1.){
          // The Canvas hairline limit scales opacity for tiny disks.
          float r=-shape.x;
          float a=clamp(max(r,.5)+.5-length(point),0.,1.)*min(1.,r*2.);
          color=vec4(a*alpha);
          return;
        }
        vec2 q=point/shape.xy;
        float dist=(dot(q,q)-1.)/max(.0001,2.*length(q/shape.xy));
        color=vec4(bounds.xyz,1.)*(alpha*clamp(.5-dist,0.,1.));
      }else{
        color=texture(atlas,clamp(point,bounds.xy,bounds.zw))*alpha;
      }
    }`;
  const program = gl.createProgram();
  for (const [type, code] of [
    [gl.VERTEX_SHADER, vs],
    [gl.FRAGMENT_SHADER, fs],
  ]) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, code);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
    gl.deleteShader(shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(program));
  gl.useProgram(program);
  const pixel = gl.getUniformLocation(program, 'pixel'),
    camera = gl.getUniformLocation(program, 'camera'),
    groundUV = gl.getUniformLocation(program, 'groundUV'),
    groundRect = gl.getUniformLocation(program, 'groundRect'),
    texel = gl.getUniformLocation(program, 'texel');
  function bindStream(stream) {
    gl.bindVertexArray(stream.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, stream.buffer);
  }
  function makeStream(bytes) {
    const stream = { vao: gl.createVertexArray(), buffer: gl.createBuffer() };
    bindStream(stream);
    gl.bufferData(gl.ARRAY_BUFFER, bytes, gl.STREAM_DRAW);
    for (let i = 0; i < 3; i++) {
      gl.enableVertexAttribArray(i);
      gl.vertexAttribPointer(i, 4, gl.FLOAT, false, 48, i * 16);
      gl.vertexAttribDivisor(i, 1);
    }
    return stream;
  }
  // The screen quad is immutable between resizes. Keep it out of the
  // per-frame instance stream, and rotate the latter while the GPU reads it.
  let persistent;
  const streams = [makeStream(limit * 48)];
  if (size > 2048) streams.push(makeStream(limit * 48), makeStream(limit * 48));
  let cursor = 0,
    quad;
  function texture() {
    const t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return t;
  }
  // Keep separate slots for the native screen pass and a small transient sprite.
  const layer = () => ({ texture: texture(), width: 0, height: 0, bitmap: null });
  const transfer = layer(),
    atlas = texture();
  let full;
  // The first screen composite and the first small image have fixed slots.
  // A zoom can contain another composite plus four large pose masks. Keep
  // separate upload slots in submission order for these immutable sources.
  const extra = [];
  const budget = 8 * 1024 * 1024;
  let epoch = 0,
    cursorExtra = 0,
    extraPixels = 0,
    lastSweep = 0;
  let imageUploads = 0,
    imageHits = 0;
  function imageSlot(image) {
    const screen = image.width === canvas.width && image.height === canvas.height;
    const base = screen ? (full ??= layer()) : transfer;
    if (base.frame !== epoch || base.bitmap === image) {
      base.frame = epoch;
      return base;
    }
    const i = cursorExtra;
    const slot = extra[i];
    const total = extraPixels + image.width * image.height - (slot ? slot.width * slot.height : 0);
    if (i >= 5 || total > budget) return base;
    cursorExtra++;
    extraPixels = total;
    const target = slot ?? (extra[i] = layer());
    target.frame = epoch;
    return target;
  }
  function sweep() {
    if (!extra.length || epoch - lastSweep < 60) return;
    lastSweep = epoch;
    const last = extra.at(-1);
    if (epoch - last.frame < 720) return;
    extraPixels -= last.width * last.height;
    gl.deleteTexture(extra.pop().texture);
  }
  function bindLayer(slot, image, immutable = false) {
    gl.bindTexture(gl.TEXTURE_2D, slot.texture);
    if (!image || (immutable && image === slot.bitmap)) return;
    if (slot.width === image.width && slot.height === image.height) {
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, image);
    } else {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
      slot.width = image.width;
      slot.height = image.height;
    }
    slot.bitmap = immutable ? image : null;
  }
  gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, size, size);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  gl.uniform2f(texel, 1 / size, 1 / size);
  if (gl.getError() !== gl.NO_ERROR) return null;
  const backdrop = new Float32Array(12);
  let ground, overlay;
  function bindGround(image, updates) {
    if (!ground) {
      ground = layer();
      // The active rectangle may cross the backing boundary. Clamp in
      // logical map coordinates in the shader before wrapping at the seam.
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);
    }
    bindLayer(ground, image);
    if (updates)
      for (const piece of updates)
        gl.texSubImage2D(gl.TEXTURE_2D, 0, piece.x, piece.y, gl.RGBA, gl.UNSIGNED_BYTE, piece.map);
  }
  // Keep the dominant world batch on the device between game samples.
  // Shape, texture coordinates, velocity and correction stay immutable.
  // Separate VAOs let interleaved draws stream without overwriting it.
  return {
    gl,
    atlas,
    restore() {
      gl.useProgram(program);
      bindStream(streams[cursor]);
      gl.bindTexture(gl.TEXTURE_2D, atlas);
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.uniform2f(texel, 1 / size, 1 / size);
    },
    ready: () =>
      !gl.isContextLost() &&
      gl.drawingBufferWidth === canvas.width &&
      gl.drawingBufferHeight === canvas.height,
    begin(w, h, tx, ty, z) {
      epoch++;
      cursorExtra = 0;
      sweep();
      if (streams.length > 1) {
        cursor = (cursor + 1) % streams.length;
        bindStream(streams[cursor]);
      }
      gl.viewport(0, 0, w, h);
      gl.uniform2f(pixel, 2 / w, -2 / h);
      gl.uniform3f(camera, tx, ty, z);
      gl.clear(gl.COLOR_BUFFER_BIT);
    },
    background(image, w, h, hud = false, terrain) {
      if (hud) {
        if (!overlay) overlay = layer();
        bindLayer(overlay, image);
      } else bindGround(image, terrain?.updates);
      const crop = terrain?.region;
      if (crop) {
        gl.uniform4f(
          groundRect,
          crop.x / crop.w,
          crop.y / crop.h,
          (crop.x + terrain.sw) / crop.w,
          (crop.y + terrain.sh) / crop.h,
        );
      } else gl.uniform4f(groundRect, 0, 0, 1, 1);
      if (terrain) {
        gl.uniform4f(groundUV, terrain.dx, terrain.dy, 1 / terrain.dw, 1 / terrain.dh);
        gl.uniform2f(texel, 1 / (crop?.w ?? terrain.sw), 1 / (crop?.h ?? terrain.sh));
      } else {
        gl.uniform4f(groundUV, 0, 0, 1 / w, 1 / h);
        gl.uniform2f(texel, 1 / w, 1 / h);
      }
      if (!quad) quad = makeStream(48);
      else gl.bindVertexArray(quad.vao);
      if (backdrop[0] !== w || backdrop[3] !== h) {
        backdrop[0] = backdrop[8] = w;
        backdrop[3] = backdrop[9] = h;
        backdrop[4] = w * 0.5;
        backdrop[5] = h * 0.5;
        backdrop[10] = 1;
        backdrop[11] = 5;
        gl.bindBuffer(gl.ARRAY_BUFFER, quad.buffer);
        gl.bufferSubData(gl.ARRAY_BUFFER, 0, backdrop);
        gl.bindBuffer(gl.ARRAY_BUFFER, streams[cursor].buffer);
      }
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, 1);
      gl.bindVertexArray(streams[cursor].vao);
      gl.bindTexture(gl.TEXTURE_2D, atlas);
      gl.uniform2f(texel, 1 / size, 1 / size);
    },
    upload(x, y, w, h, image, left = 0, top = 0) {
      if (left || top) {
        gl.pixelStorei(gl.UNPACK_SKIP_PIXELS, left);
        gl.pixelStorei(gl.UNPACK_SKIP_ROWS, top);
      }
      gl.texSubImage2D(gl.TEXTURE_2D, 0, x, y, w, h, gl.RGBA, gl.UNSIGNED_BYTE, image);
      if (left || top) {
        gl.pixelStorei(gl.UNPACK_SKIP_PIXELS, 0);
        gl.pixelStorei(gl.UNPACK_SKIP_ROWS, 0);
      }
    },
    get imageStats() {
      return {
        motionImageHits: imageHits,
        motionImageUploads: imageUploads,
        motionExtraPixels: extraPixels,
      };
    },
    releaseImages() {
      while (extra.length) gl.deleteTexture(extra.pop().texture);
      extraPixels = 0;
    },
    draw(vertices, count, src, immutable = false, _consume, offset) {
      if (offset !== undefined) {
        if (!persistent) persistent = makeStream(limit * 48);
        else bindStream(persistent);
        if (vertices) gl.bufferSubData(gl.ARRAY_BUFFER, offset * 4, vertices);
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, count);
        bindStream(streams[cursor]);
        return;
      }
      if (src) {
        const slot = immutable ? imageSlot(src) : transfer;
        if (immutable && slot.bitmap === src) imageHits++;
        else imageUploads++;
        bindLayer(slot, src, immutable);
        gl.uniform2f(texel, 1 / src.width, 1 / src.height);
      }
      gl.bufferSubData(gl.ARRAY_BUFFER, 0, vertices, 0, count * 12);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, count);
      if (src) {
        gl.bindTexture(gl.TEXTURE_2D, atlas);
        gl.uniform2f(texel, 1 / size, 1 / size);
      }
    },
  };
}
