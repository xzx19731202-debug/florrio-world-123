// Version-bound network and Canvas bridges. The archived files stay immutable.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkRenderCommands } from './render-commands.mjs';
import { createDirectEntities } from './direct-entities.mjs';
import { createHudSender, replayHud } from './hud-packet.mjs';
import { createPaintStack } from './paint-stack.mjs';
import { directTerrainPatch } from './direct-terrain.mjs';
import { createDirectRenderer } from './direct-renderer.mjs';
import { createDirectParts } from './direct-parts.mjs';
import { createDirectGpu } from './direct-gpu.mjs';
import { createDirectDevice } from './direct-device.mjs';
import { createMotionPresenter } from './direct-presenter.mjs';
import { createPoseCache } from './direct-poses.mjs';
import { createPlatePrograms } from './plate-programs.mjs';
import { createWorldLabels } from './world-labels.mjs';
import { createCanvasCache } from './canvas-cache.mjs';
import { createMobPrograms } from './mob-programs.mjs';
import { createMobCache } from './mob-cache.mjs';
import { createTerrainCache } from './terrain-cache.mjs';
import { createSpriteBatch } from './sprite-batch.mjs';
import { createSpriteGpu } from './sprite-gpu.mjs';
import { createHotbarCache } from './direct-hotbar.mjs';
import { createRetainedGrid } from './retained-grid.mjs';
import { createItemPages } from './item-pages.mjs';

export { buildHash } from './protocol.mjs';
import { buildHash } from './protocol.mjs';
export const bridgeIds = Object.freeze({
  websocketConstruct: 4612512,
  websocketClose: 4613265,
  startupHostname: 4625081,
});
const originalSha256 = 'bb8c221a1c41953eb40351d2a4ee8b8eaffdba5e81a8b8c5528d0b80a40852ef';
const originalBytes = 133694;
const wasmSha256 = '049ab99c570f9209b7b4ebfdd3f772c05751bebf1ab0fb78618e40c376262f42';
const snapshot = new URL('../../reference/52618cae/client.js', import.meta.url);
const sha256 = (value) => createHash('sha256').update(value).digest('hex');
const embed = (fn) => fn.toString().replaceAll('\r\n', '\n');
// Use the names recovered alongside this exact client. They only seed text
// metrics, never inventory contents, localization or equipment state.
const petalNames = Object.fromEntries(
  ['en_US', 'ja_JP', 'pt_BR', 'ru_RU', 'vi_VN', 'zh_CN', 'zh_TW'].map((locale) => {
    const file = new URL(`embedded/i18n/${locale}/petals.txt`, snapshot);
    const names = Array.from(
      readFileSync(file, 'utf8').matchAll(/^Petals\/[^/\r\n]+\/Name=([^\r\n]+)/gm),
      (m) => m[1],
    );
    return [locale, Array.from(new Set(names))];
  }),
);
const edits = [
  {
    id: 'http-discovery-url',
    before: 'var n=y(h),q=a+112,t=y(q);',
    after: 'var n=window.__worldLocal.http(y(h)),q=a+112,t=y(q);',
    purpose: 'Rewrite only recovered discovery URLs before the original XMLHttpRequest.open.',
  },
  {
    id: 'websocket-url-before-validation',
    before: `${bridgeIds.websocketConstruct}:a=>{a=y(a);var b=new WebSocket(a);`,
    after: `${bridgeIds.websocketConstruct}:a=>{a=window.__worldLocal.socket(y(a));var b=new WebSocket(a);`,
    purpose:
      'Map the socket URL before construction and preserve the original hostname comparison.',
  },
  {
    id: 'websocket-release-input',
    before: 'X.set(c,d);b.zh.push([1,d,c.length]);Xa()}',
    after: 'X.set(c,d);b.zh.push([1,d,c.length]);Xa();document.releaseSocketInput?.(c.buffer)}',
    purpose: 'Release the worker-owned input buffer after the WASM copy and queue dispatch.',
  },
  {
    id: 'startup-hostname',
    before: `${bridgeIds.startupHostname}:()=>R(location.hostname)`,
    after: `${bridgeIds.startupHostname}:()=>R("localhost")`,
    purpose:
      'Use the supported startup hostname while retaining the real page origin and Passkey RP ID.',
  },
  {
    // Negative IDs belong to the derived renderer. The original text
    // probes use Rc's double alignment followed by two integers.
    id: 'canvas-measure-dispatch',
    before: 'function Sc(a,b,c){b=Rc(b,c);return Tc[a].apply(null,b)}',
    after: `function Sc(a,b,c){
      if(a===-7)return worldPlates.batch(b,c);
      if(a===-9||a===-8||a<=-2&&a>=-6)return worldDirect.gate(a,b,c);
      if(a<=-256&&a>=-511)return worldScene.enter(-a-256,b,c)||0;
      if(a<0)return a===-1?worldPlates.leave(b):worldPlates.enter(-a,b,c);
      if(a===4614591)return Tc[4614591]();
      if((a===4614332||a===4614462)&&P[b]===100&&P[b+1]===105&&P[b+2]===105&&!P[b+3]){
        const j=((c>>2)+1)&-2;
        return a===4614332?Tc[4614332](la[j>>1],m[j+2],m[j+3]):Tc[4614462](la[j>>1],m[j+2],m[j+3])
      }
      b=Rc(b,c);return Tc[a].apply(null,b)
    }`,
    purpose: 'Read fixed text arguments directly and forward the argument-independent flag query.',
  },
  {
    id: 'canvas-measure-import',
    before: 'c:Sc,a:Sc,d:function(a,b,c){b=Rc(b,c);return Tc[a].apply(null,b)}',
    after: 'c:Sc,a:Sc,d:Sc',
    purpose: 'Use the same dispatcher for all three native return types.',
  },
  {
    id: 'canvas-world-labels',
    before: 'Jc=k.asm.yg;kd.unshift(k.asm.Of);',
    after: 'Jc=k.asm.yg;worldLabels.install(Jc);kd.unshift(k.asm.Of);',
    purpose: 'Reuse unchanged localized label text through the two native formatter slots.',
  },
  {
    id: 'canvas-label-frame',
    before: '||(eb(a),k.postMainLoop&&',
    after:
      '||(worldSprites.frame(performance.now()),worldDirect.sample(),worldScene.begin(performance.now()),worldPlates.begin(),worldLabels.begin(),eb(a),worldLabels.end(),worldPlates.end(),worldScene.end(),worldDirect.reset(),k.postMainLoop&&',
    purpose: 'Constrain native text reuse to one game loop iteration.',
  },
  {
    id: 'canvas-text-metrics',
    before:
      'function Ac(a,b){$a.font="700 "+(2048*b|0)/2048+"px Game, Microsoft YaHei, sans-serif";return $a.measureText(a)}',
    after: `const worldCanvasCache=(${embed(createCanvasCache)})(document,${JSON.stringify(petalNames)},true);function Ac(a,b){return worldCanvasCache.measure($a,a,b)}`,
    purpose: 'Reuse measurements from the native text context until fonts change.',
  },
  {
    id: 'canvas-text-bounds',
    before:
      '4614332:(a,b,c)=>{a=Ac("0aA-_",a);L[b>>2]=-a.fontBoundingBoxAscent;L[c>>2]=a.fontBoundingBoxDescent}',
    after: '4614332:(a,b,c)=>worldCanvasCache.bounds($a,a,L,b,c)',
    purpose: 'Reuse font ascent and descent while preserving native measurement outputs.',
  },
  {
    id: 'canvas-text-width',
    before: '4614462:(a,b,c)=>Ac($b(b,c),a).width',
    after: '4614462:(a,b,c)=>worldCanvasCache.width($a,a,P,b,c,$b)',
    purpose: 'Reuse measured widths only after comparing the current UTF-8 data.',
  },
  {
    id: 'direct-refresh',
    before: 'u.requestAnimationFrame(u.Kg.cj)',
    after: 'worldDirect.schedule(u.Kg.cj)||u.requestAnimationFrame(u.Kg.cj)',
    purpose: 'Let a live direct presenter request one game update per refresh.',
  },
  {
    id: 'canvas-batch-start',
    before: 'function Hd(a,b){',
    after: `const worldSprites=(${embed(createSpriteBatch)})(document,${embed(createSpriteGpu)},'direct');window.__worldRender=worldSprites.stats;const worldDirect=(${embed(createDirectRenderer)})(k,document,worldSprites.stats,(c,s,local)=>{const device=${embed(createDirectDevice)};return (${embed(createDirectGpu)})(c,s,local?device:(canvas)=>(${embed(createMotionPresenter)})(canvas,s,device),${embed(createDirectParts)})},${embed(createDirectEntities)},${embed(directTerrainPatch)},${embed(createPaintStack)},(stats,paths)=>(${embed(createHudSender)})(stats,${embed(replayHud)},paths));const worldScene=(${embed(createPoseCache)})(k,document,worldSprites.stats,worldSprites,worldDirect);worldDirect.bind(worldScene);const worldPlates=(${embed(createPlatePrograms)})(k,worldSprites.stats,worldSprites.enabled,()=>worldCanvasCache);const worldLabels=(${embed(createWorldLabels)})(k,worldSprites.stats,worldSprites.enabled);const worldHotbar=(${embed(createHotbarCache)})(document,worldSprites.stats);const worldGrid=(${embed(createRetainedGrid)})(document,worldSprites.stats);const worldItems=(${embed(createItemPages)})(document,worldSprites,true);function Hd(a,b){worldSprites.begin();if(!worldDirect.render(a,b,x,worldPlay,worldMobs.insideCell))worldPlay(a,b,0,0);worldScene.submit();worldCanvasCache.flush();worldSprites.finish();worldScene.flush();worldPlates.flush()}function worldPlay(a,b,ox,oy,bytes=P,decode=$b){worldDecode(a,b,ox,oy,bytes,decode)}function worldDecode(a,b,ox,oy,P,$b){const combined=P===k.HEAPU8&&worldDirect.combine();`,
    purpose: 'Prepare bounded item caches and expose local renderer diagnostics.',
  },
  {
    id: 'canvas-mob-cache',
    before: 'function Hd(a,b){worldSprites.begin();',
    after: `const worldMobs=(${embed(createMobCache)})(document,worldSprites.stats,undefined,${embed(createMobPrograms)});const worldTerrain=(${embed(createTerrainCache)})(document,worldSprites.stats,(r,g,b)=>worldCanvasCache.color(r,g,b),worldMobs.insideCell);function Hd(a,b){const tick=document.timeline?.currentTime,now=performance.now(),late=tick!=null&&now-tick>3;worldMobs.begin(late,now);worldCanvasCache.begin(now);worldHotbar?.begin(now);worldTerrain.begin(P,a,b,late);worldSprites.begin();worldScene.prepare(P,a,b,ma,x,worldPlay,worldMobs.bounds);`,
    purpose: 'Bound native pose raster work per submitted command buffer.',
  },
  {
    id: 'canvas-short-clip',
    before: 'case 12:x[d()].clip();break;',
    after: 'case 12:{const id=d(),dc=x[id];if(!dc.shortClip?.(v,a-q,id))dc.clip();break}',
    purpose: 'Keep parent state lazy for balanced, single-draw HUD clips.',
  },
  {
    id: 'canvas-layer-offset',
    before: 'Kd,Ld,Md,Nd,Od);break;case 7:',
    after: 'Kd,Ld,Md,Nd-ox,Od-oy);break;case 7:',
    purpose: 'Replay the original inventory commands at integer offsets in a cropped surface.',
  },
  {
    id: 'canvas-source-lifetime',
    before: 'let F=c();switch(F){case 0:let G=d()',
    after:
      'let F=c();if(P[a]|P[a+1]){const id=P[a]|P[a+1]<<8;if(id>4&&(F===12||F===13)&&x[id])x[id].worldClipped=true;if(id===4&&F!==42)worldCanvasCache.flush();if(F<=1||F===7||F>=8&&F<=11||F>=17&&F<=20||F>=34&&F<=41||F===51||F===53||F===74||F===76){worldDirect.invalidate(x[id]);worldItems.invalidate(id);worldSprites.invalidate(id);if(id>4)worldHotbar?.invalidate(id);worldGrid.invalidate(id)}if(F>1&&F<=53&&x[id] instanceof worldItems.Item)x[id].materialize()}switch(F){case 0:let G=d()',
    purpose: 'Discard cached image handles when the native source is painted or recycled.',
  },
  {
    id: 'canvas-mob-paths',
    before: 'let F=c();if(P[a]|P[a+1])',
    after:
      // Context allocation, resize, retirement and layer operations can
      // replace the native target or reset its stack mid-packet.
      'let F=c();if((F<=1||F===7||F===53||F>=73&&F<=76)&&P[a]<=2){const target=v.getUint32(a-q,true);if(x[target]?.releasePaint)x[target]=x[target].releasePaint()}if(combined&&worldDirect.combine()){const used=worldScene.step(F,v,a-q-1,x,worldPlay,worldMobs,worldCanvasCache,worldPlates)||worldDirect.paint(F,v,a-q-1,x,worldPlay,worldMobs);if(used){a+=used-1;continue}worldDirect.mark(F,v,a-q-1)}if(F>=61&&F<=70){const path=v.getUint32(a-q,true);if(F>=63)worldDirect.pathData(ma[path],v,a-q-1);worldMobs.invalidate(path,F,v,a-q+4);worldTerrain.invalidate(path)}if(P[a]|P[a+1])',
    purpose: 'Invalidate poses if a referenced native Path2D changes.',
  },
  {
    id: 'canvas-item-pages',
    before: 'case 0:let G=d(),I=d(),S=d()',
    after:
      'case 0:if(worldSprites.enabled&&P[a+114]===30){const used=worldItems.capture(v,a-q-1,x,worldPlay,(id,restored)=>{worldSprites.invalidate(id);if(id>4)worldHotbar?.invalidate(id);worldGrid.invalidate(id);Ya();restored?cc(id):bc(id)});if(used){a+=used-1;break}}let G=d(),I=d(),S=d()',
    purpose:
      'Compose small native items in shared pages instead of allocating one context per drop.',
  },
  {
    // Only texture/image creation captures locals in callbacks. Scoping
    // these two cases keeps that allocation out of every other opcode.
    id: 'canvas-create-scope',
    before: 'switch(F){case 0:if(worldSprites',
    after: 'switch(F){case 0:{if(worldSprites',
    purpose: 'Scope the context loss callbacks to native surface creation.',
  },
  {
    id: 'canvas-create-end',
    before: 'cc(G)};break;case 1:',
    after: 'cc(G)};break;}case 1:',
    purpose: 'End the retained scope before the surface release opcode.',
  },
  {
    id: 'canvas-image-scope',
    before: 'case 71:let Ab=d()',
    after: 'case 71:{let Ab=d()',
    purpose: 'Scope the load callbacks to image creation.',
  },
  {
    id: 'canvas-image-end',
    before: 'wa[Ab]=r;break;case 72:',
    after: 'wa[Ab]=r;break;}case 72:',
    purpose: 'End the retained scope before the image release opcode.',
  },
  {
    id: 'canvas-item-release',
    before: 'case 1:let ha=d(),T=x[ha].canvas;',
    after:
      'case 1:let ha=d();if(x[ha] instanceof worldItems.Item){x[ha].release();break}let T=x[ha].canvas;',
    purpose: 'Release an individual page cell when the native item goes away.',
  },
  {
    id: 'canvas-direct-display',
    before: 'x[Gg]=pc.getContext("2d",{alpha:!!Hg,willReadFrequently:!1})',
    after:
      'x[Gg]=Gg===0?pc.getContext("2d",{alpha:true,willReadFrequently:false}):pc.getContext("2d",{alpha:!!Hg,willReadFrequently:!1})',
    purpose: 'Keep synchronized transparent HUD presentation over the two world layers.',
  },
  {
    id: 'canvas-transition-fill',
    before: 'x[yf].drawImage(x[zf].canvas,Af,Bf,Cf,Df);',
    after:
      'if(yf!==0||Af!==0||Bf!==0||!x[0].transition?.(v,a-q,zf,x[zf],Cf,Df))x[yf].drawImage(x[zf].canvas,Af,Bf,Cf,Df);',
    purpose: 'Keep the native iris clip while submitting a verified opaque fill to the HUD.',
  },
  {
    id: 'canvas-item-crop',
    before: 'x[Ef].drawImage(x[Ff].canvas,Gf,Hf,If,Jf,Kf,Lf,Mf,Nf);',
    after:
      'if(x[Ff] instanceof worldItems.Item&&Gf>=0&&Hf>=0&&If>0&&Jf>0&&Gf+If<=x[Ff].width&&Hf+Jf<=x[Ff].height)x[Ff].blit(x[Ef],Gf,Hf,If,Jf,Kf,Lf,Mf,Nf);else x[Ef].drawImage(x[Ff].canvas,Gf,Hf,If,Jf,Kf,Lf,Mf,Nf);',
    purpose: 'Read the logical item crop from its page on the native Canvas path.',
  },
  {
    id: 'canvas-small-surface',
    before: 'S=d(),B=c(),M;B&4?',
    after: 'S=d(),B=c(),M,W=G>4&&worldSprites.acquire(I,S,B);if(W)M=W.canvas;else{B&4?',
    purpose:
      'Pool tiny texture handles only. The reserved HUD canvases may start at 1x1 before resize.',
  },
  {
    id: 'canvas-small-surface-fallback',
    before:
      'const W=M.getContext("2d",{storage:B&1?"discardable":"persistent",\r\nalpha:!!(B&2),willReadFrequently:!1});x[G]=W;',
    after:
      'W=M.getContext("2d",{storage:B&1?"discardable":"persistent",alpha:!!(B&2),willReadFrequently:!!(B===3&&I===S&&I>96&&I<=512&&worldDirect.pathTile(v,a-q-14,G))})}x[G]=W;',
    purpose:
      'Keep native surface lifetimes and isolate one-shot path masks on the direct renderer.',
  },
  {
    id: 'canvas-small-recycle',
    before: 'T.oncontextrestored=null;T.width=0;T.height=0;x[ha]=null;',
    after:
      'T.oncontextrestored=null;if(!worldSprites.release(x[ha])){T.width=0;T.height=0}x[ha]=null;',
    purpose: 'Reset and recycle small surfaces released by the original renderer.',
  },
  {
    id: 'canvas-empty-groups',
    before: 'case 3:x[d()].save();break;',
    after:
      'case 3:if(worldSprites.enabled&&P[a+4]===14&&P[a+9]===6&&P[a+38]===16&&P[a+59]===12){worldCanvasCache.flush();const used=worldGrid.draw(v,a-q-1,x,worldPlay,worldCanvasCache.font);if(used){a+=used-1;break}}if(worldSprites.enabled&&P[a+4]===14&&P[a+9]===4&&a+14<=t&&v.getUint32(a-q,true)===0&&v.getUint32(a-q+5,true)===0&&v.getUint32(a-q+10,true)===0){x[0].beginPath();a+=14;break}x[d()].save();break;',
    purpose:
      'Reuse unchanged inventory viewports and collapse empty groups while retaining the path reset.',
  },
  {
    id: 'canvas-mob-groups',
    before: 'case 3:if(worldSprites.enabled&&P[a+4]===14',
    after:
      'case 253:a+=worldScene.run(v,a-q-1,x[0],worldSprites.bodies)-1;break;case 3:if(P[a]===2&&P[a+4]===14&&P[a+9]===26&&x[2]?.cooldown?.(v,a-q-1,worldCanvasCache.color)){a+=92;break}if(worldHotbar&&P[a]===2&&P[a+4]===45&&P[a+10]===6&&P[a+39]===36){const used=worldHotbar.draw(v,a-q-1,x,worldPlay,worldCanvasCache,$b);if(used){a+=used-1;break}}if(worldScene&&P[a]===0&&(P[a+4]===253||P[a+4]===3&&P[a+9]===253)){const count=worldScene.run(v,a-q-1,x[0],worldSprites.bodies);if(count){a+=count-1;break}}if(!combined&&worldSprites.enabled&&P[a]===0&&P[a+4]!==42&&!(P[a+4]===14&&P[a+9]===4)){const used=(P[a+4]===3&&P[a+9]===21&&worldMobs.pairs(v,a-q-1,x[0],ma,worldCanvasCache.color))||(P[a+4]===25&&P[a+13]===6&&worldMobs.shadows(v,a-q-1,x,worldSprites.rectangles))||worldMobs.draw(v,a-q-1,x,worldPlay,worldSprites.bodies);if(used){a+=used-1;break}}if(worldSprites.enabled&&P[a+4]===14',
    purpose: 'Reuse balanced creature groups at the current interpolated body transform.',
  },
  {
    id: 'canvas-loot-instances',
    before: 'case 6:let Id=d(),Jd=f()',
    after:
      'case 6:if(worldSprites.enabled&&P[a]===0&&P[a+28]===36){const used=worldSprites.draw(v,a-q-1,x);if(used){a+=used-1;break}}let Id=d(),Jd=f()',
    purpose: 'Batch consecutive small native drop icons in painter order with a Canvas fallback.',
  },
  {
    id: 'canvas-particle-instances',
    before: 'case 25:let ze=d(),Ae=f()',
    after:
      'case 25:if(worldSprites.enabled&&P[a]===0&&P[a+8]===21&&P[a+16]===22&&P[a+53]===19){const used=worldSprites.particles(v,a-q-1,x[0],worldCanvasCache.color);if(used){a+=used-1;break}}let ze=d(),Ae=f()',
    purpose: 'Clip and instance consecutive native particle bursts during camera transitions.',
  },
  {
    id: 'canvas-path-construction',
    before: 'case 61:ma[d()]=new Path2D;break;',
    after:
      'case 61:{const id=d(),path=ma[id]=new Path2D;const n=P[a]===63?worldMobs.append(v,a-q,id,path):0;worldDirect.pathData(path,v,a-q,n);a+=n;break}',
    purpose:
      'Append consecutive native segments to a new Path2D after invalidating its old handle.',
  },
  {
    id: 'canvas-path-fades',
    before: 'case 25:if(worldSprites.enabled',
    after:
      'case 25:if(!combined&&P[a]===0&&P[a+8]===25&&P[a+17]===21&&P[a+25]===10){const n=worldMobs.fills(v,a-q-1,x[0],ma,worldCanvasCache.color);if(n){a+=n-1;break}}if(worldSprites.enabled',
    purpose: 'Apply adjacent native path fills without repeating paint changes on the foreground.',
  },
  {
    id: 'canvas-full-health',
    before: 'case 33:let sf=',
    after:
      'case 254:{const used=worldCanvasCache.plateRun(v,a-q-1,x,worldSprites.stats,worldSprites.rectangles,worldPlates);if(used)a+=used-1;else{worldPlates.replay(v,a-q-1,worldPlay);a+=15}break}case 33:if(worldSprites.enabled&&P[a]===0&&P[a+8]===14&&P[a+13]===6){const run=worldCanvasCache.plateRun(v,a-q-1,x,worldSprites.stats,worldSprites.rectangles,worldPlates);if(run){a+=run-1;break}const used=worldCanvasCache.plate(v,a-q-1,P,x,$b,worldSprites.stats,combined&&worldDirect.combine()&&worldDirect.rectangles);if(used){worldSprites.stats.plates++;a+=used-1;break}const bar=combined&&worldDirect.coldBar(v,a-q-1,x[0]);if(bar){a+=bar-1;break}}let sf=',
    purpose: 'Batch full plates and reuse just the text while health is changing.',
  },
  {
    id: 'canvas-label-replay',
    before: 'x[pg].font="700 "+(2048*qg|0)/2048+"px Game, Microsoft YaHei, sans-serif";',
    after:
      'worldCanvasCache.setFont(x,pg,qg);if(worldSprites.enabled&&pg===4&&P[a]===3&&P[a+1]===2&&P[a+5]===42&&qg>=8){const run=worldCanvasCache.hudRun(v,a-q,P,x,qg,$b,worldSprites.small,worldSprites.stats,ox,oy,worldHotbar?.cropping());if(run){a+=run;break}}if(P[a]===3&&P[a+5]===42&&(qg===13||qg===14||qg===16||worldSprites.enabled&&P[a+1]===2&&qg>=10&&qg<=45))a+=worldCanvasCache.label(v,a-q,P,x,pg,qg,$b,null,worldSprites.small,combined&&worldDirect.combine()&&worldDirect.rectangles);',
    purpose: 'Reuse minified world labels and cull offscreen text at the current transform.',
  },
  {
    id: 'canvas-map-cells',
    before: 'case 21:let te=d(),fc=c(),gc=c(),hc=c();',
    after:
      'case 21:if(worldSprites.enabled&&P[a+7]===6&&P[a+36]===10){const id=v.getUint32(a-q,true);const used=worldTerrain.draw(v,a-q-1,x[id],id,ma);if(used){a+=used-1;break}}let te=d(),fc=c(),gc=c(),hc=c();',
    purpose: 'Reuse native terrain cells when scrolling or changing camera scale.',
  },
  {
    id: 'canvas-fill-color',
    before:
      'String.fromCharCode(35,aa(fc>>4&15),aa(fc&15),aa(gc>>4&15),aa(gc&15),aa(hc>>4&15),aa(hc&15))',
    after: 'worldCanvasCache.color(fc,gc,hc)',
    purpose: 'Reuse the CSS color across repeated shape fills.',
  },
  {
    id: 'canvas-stroke-color',
    before:
      'String.fromCharCode(35,aa(ic>>4&15),aa(ic&15),aa(jc>>4&15),aa(jc&15),aa(kc>>4&15),aa(kc&15))',
    after: 'worldCanvasCache.color(ic,jc,kc)',
    purpose: 'Reuse the CSS color across repeated shape outlines.',
  },
];

// The archived decoder is a single large switch. Rare image and path cases
// used to invalidate the same optimized code as the hot transform loop.
// Partition the already adapted cases at build time. Each group gets the
// original byte readers and its own cursor, also for recursive worldPlay.
// No stream copies, per-command objects or shared mutable cursor at runtime.
function partitionCanvas(source) {
  const start = source.indexOf('function worldDecode(a,b,ox,oy,P,$b){');
  const end = source.indexOf('function Th(a){', start);
  const before = source.slice(start, end);
  const readers = before.slice(before.indexOf('function c(){'), before.indexOf('const q=a,'));
  const branch = 'switch(F){';
  const first = before.indexOf(branch + 'case 0:');
  const last = before.indexOf('default:throw Error("Bad cmd', first);
  const close = '}A=F}}';
  if (
    start < 0 ||
    end < start ||
    first < 0 ||
    last < first ||
    !readers.startsWith('function c(){') ||
    !before.endsWith(close)
  ) {
    throw new Error('Unexpected canvas decoder layout');
  }
  const cases = before.slice(first + branch.length, last);
  checkRenderCommands(cases, true);
  const args = '(F,a,b,ox,oy,P,$b,q,t,v,combined)';
  // Keep the cursor local even across nested worldPlay calls. Capturing
  // the readers' shared cursor builds a new closure context per command.
  function inlineReaders(body, name) {
    const code = body
      .replace(/\bc\(\)/g, 'P[a++]')
      .replace(/\bd\(\)/g, 'worldWord(P,a+=4)')
      .replace(/\bf\(\)/g, 'v.getFloat32((a+=4)-4-q,true)')
      // The archived text reader uses the UTF-8 byte count, including
      // neither the NUL nor the length of the decoded JS string.
      .replace(
        /\b(kg|og)=h\(\);/g,
        (_, key) => key + ';{let end=a;while(P[end]!=0)end++;' + key + '=$b(a,end-a);a=end+1;}',
      );
    if (/\b[cdefhn]\(/.test(code)) throw new Error('Unexpected canvas reader in ' + name);
    return code;
  }
  let cursor = 0,
    hot = '',
    dispatch = '',
    helpers = 'function worldWord(P,end){return P[end-4]|P[end-3]<<8|P[end-2]<<16|P[end-1]<<24}';
  for (const [name, low, high, extra] of [
    ['Create', 0, 3, 253],
    ['Save', 3, 4],
    // 4 through 20 remain inline, including transforms, paths and fills.
    ['Paint', 21, 34, 254],
    ['Image', 34, 40],
    ['Text', 40, 43],
    ['Stroke', 43, 51],
    ['Path', 51, 77],
  ]) {
    const from = cases.indexOf('case ' + low + ':', cursor);
    const to = high === 77 ? cases.length : cases.indexOf('case ' + high + ':', from + 1);
    if (from < cursor || to <= from) throw new Error('Unexpected canvas group ' + name);
    const group = cases.slice(from, to);
    if (extra && !group.includes('case ' + extra + ':'))
      throw new Error('Missing canvas batch ' + extra);
    hot += cases.slice(cursor, from);
    cursor = to;
    const test = 'F>=' + low + '&&F<' + high + (extra ? '||F===' + extra : '');
    const signature = 'world' + name + args;
    dispatch += 'if(' + test + ')a=' + signature + ';else ';
    const fixed = name !== 'Create' && name !== 'Path';
    const body = fixed ? inlineReaders(group, name) : group;
    helpers +=
      'function ' + signature + '{' + (fixed ? '' : readers) + branch + body + '}return a}';
  }
  return {
    id: 'canvas-command-groups',
    purpose: 'Isolate command families while retaining the original readers, handlers and order.',
    before,
    after:
      before.slice(0, before.indexOf(readers)) +
      inlineReaders(before.slice(before.indexOf('const q=a,'), first), 'loop') +
      dispatch +
      '{' +
      branch +
      inlineReaders(hot, 'transforms') +
      before.slice(last, -close.length) +
      '}}A=F}}' +
      helpers,
  };
}

export function adaptClient({ source = readFileSync(snapshot) } = {}) {
  const bytes = Buffer.isBuffer(source) ? source : Buffer.from(source);
  if (bytes.length !== originalBytes || sha256(bytes) !== originalSha256) {
    throw new Error(`Unsupported client build; expected ${buildHash} (${originalSha256})`);
  }
  let derived = bytes.toString('utf8');
  checkRenderCommands(derived);
  const changes = [];
  function apply(edit) {
    const offset = derived.indexOf(edit.before);
    if (offset < 0 || derived.indexOf(edit.before, offset + edit.before.length) !== -1) {
      throw new Error(`Expected exactly one bridge match: ${edit.id}`);
    }
    const sourceOffset = bytes.indexOf(edit.before);
    changes.push({ ...edit, expectedMatches: 1, matches: 1, sourceUtf8Offset: sourceOffset });
    derived = derived.slice(0, offset) + edit.after + derived.slice(offset + edit.before.length);
  }
  for (const edit of edits) apply(edit);
  apply(partitionCanvas(derived));
  return {
    source: derived,
    audit: {
      schemaVersion: 1,
      buildHash,
      kind: 'network-and-canvas',
      original: {
        path: 'reference/52618cae/client.js',
        bytes: bytes.length,
        sha256: originalSha256,
      },
      derived: { bytes: Buffer.byteLength(derived), sha256: sha256(derived) },
      wasm: { changed: false, sha256: wasmSha256 },
      changes,
      requiredCompanion: 'web/local.js',
      limitations: ['This adaptation does not implement or bypass any gameplay decoder.'],
    },
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const output = path.resolve(process.argv[2] || 'build/runtime');
  const { source, audit } = adaptClient();
  await mkdir(output, { recursive: true });
  await writeFile(path.join(output, 'client.js'), source);
  await writeFile(
    path.join(output, 'client-adaptations.json'),
    JSON.stringify(audit, null, 2) + '\n',
  );
  console.log(`Adapted ${buildHash}: ${audit.derived.sha256}`);
}
