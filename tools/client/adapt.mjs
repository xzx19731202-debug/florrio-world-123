// Version-bound network and Canvas bridges. The archived files stay immutable.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCanvasCache } from './canvas-cache.mjs';
import { createMobCache } from './mob-cache.mjs';
import { createTerrainCache } from './terrain-cache.mjs';
import { createSpriteBatch } from './sprite-batch.mjs';
import { createSpriteGpu } from './sprite-gpu.mjs';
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
    id: 'startup-hostname',
    before: `${bridgeIds.startupHostname}:()=>R(location.hostname)`,
    after: `${bridgeIds.startupHostname}:()=>R("localhost")`,
    purpose:
      'Use the supported startup hostname while retaining the real page origin and Passkey RP ID.',
  },
  {
    // In the pinned build these three callbacks account for almost all
    // calls to Rc. Its array is reset and grown on every text query.
    // Match its 8-byte alignment for the leading double, then two ints.
    id: 'canvas-measure-dispatch',
    before: 'function Sc(a,b,c){b=Rc(b,c);return Tc[a].apply(null,b)}',
    after: `function Sc(a,b,c){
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
    id: 'canvas-text-metrics',
    before:
      'function Ac(a,b){$a.font="700 "+(2048*b|0)/2048+"px Game, Microsoft YaHei, sans-serif";return $a.measureText(a)}',
    after: `const worldCanvasCache=(${embed(createCanvasCache)})(document,${JSON.stringify(petalNames)},true);function Ac(a,b){return worldCanvasCache.measure($a,a,b)}`,
    purpose: 'Reuse measurements from the native text context until fonts change.',
  },
  {
    id: 'canvas-text-width',
    before: '4614462:(a,b,c)=>Ac($b(b,c),a).width',
    after: '4614462:(a,b,c)=>worldCanvasCache.width($a,a,P,b,c,$b)',
    purpose: 'Reuse measured widths only after comparing the current UTF-8 data.',
  },
  {
    id: 'canvas-batch-start',
    before: 'function Hd(a,b){',
    after: `const worldSprites=(${embed(createSpriteBatch)})(document,${embed(createSpriteGpu)},new URL(location.href).searchParams.get('renderer'));window.__worldRender=worldSprites.stats;const worldGrid=(${embed(createRetainedGrid)})(document,worldSprites.stats);const worldItems=(${embed(createItemPages)})(document,worldSprites);function Hd(a,b){worldSprites.begin();worldPlay(a,b,0,0);worldCanvasCache.flush();worldSprites.finish()}function worldPlay(a,b,ox,oy,bytes=P,decode=$b){worldDecode(a,b,ox,oy,bytes,decode)}function worldDecode(a,b,ox,oy,P,$b){`,
    purpose: 'Prepare bounded item caches and expose local renderer diagnostics.',
  },
  {
    id: 'canvas-mob-cache',
    before: 'function Hd(a,b){worldSprites.begin();',
    after: `const worldMobs=(${embed(createMobCache)})(document,worldSprites.stats);const worldTerrain=(${embed(createTerrainCache)})(document,worldSprites.stats,(r,g,b)=>worldCanvasCache.color(r,g,b));function Hd(a,b){const tick=document.timeline?.currentTime,late=tick!=null&&performance.now()-tick>3;worldMobs.begin(late);worldTerrain.begin(P,a,b,late);worldSprites.begin();`,
    purpose: 'Bound native pose raster work per submitted command buffer.',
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
      'let F=c();if(P[a]|P[a+1]){const id=P[a]|P[a+1]<<8;if(id===4&&F!==42)worldCanvasCache.flush();if(F<=1||F===7||F>=8&&F<=11||F>=17&&F<=20||F>=34&&F<=41||F===51||F===53||F===74||F===76){worldItems.invalidate(id);worldSprites.invalidate(id);worldGrid.invalidate(id)}if(F>1&&F<=53&&x[id] instanceof worldItems.Item)x[id].materialize()}switch(F){case 0:let G=d()',
    purpose: 'Discard cached image handles when the native source is painted or recycled.',
  },
  {
    id: 'canvas-mob-paths',
    before: 'let F=c();if(P[a]|P[a+1])',
    after:
      'let F=c();if(F>=61&&F<=70){const path=v.getUint32(a-q,true);worldMobs.invalidate(path);worldTerrain.invalidate(path)}if(P[a]|P[a+1])',
    purpose: 'Invalidate poses if a referenced native Path2D changes.',
  },
  {
    id: 'canvas-item-pages',
    before: 'case 0:let G=d(),I=d(),S=d()',
    after:
      'case 0:if(worldSprites.enabled&&P[a+114]===30){const used=worldItems.capture(v,a-q-1,x,worldPlay,(id,restored)=>{worldSprites.invalidate(id);worldGrid.invalidate(id);Ya();restored?cc(id):bc(id)});if(used){a+=used-1;break}}let G=d(),I=d(),S=d()',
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
    id: 'canvas-item-crop',
    before: 'x[Ef].drawImage(x[Ff].canvas,Gf,Hf,If,Jf,Kf,Lf,Mf,Nf);',
    after:
      'if(x[Ff] instanceof worldItems.Item&&Gf>=0&&Hf>=0&&If>0&&Jf>0&&Gf+If<=x[Ff].width&&Hf+Jf<=x[Ff].height)x[Ff].blit(x[Ef],Gf,Hf,If,Jf,Kf,Lf,Mf,Nf);else x[Ef].drawImage(x[Ff].canvas,Gf,Hf,If,Jf,Kf,Lf,Mf,Nf);',
    purpose: 'Read the logical item crop from its page on the native Canvas path.',
  },
  {
    id: 'canvas-small-surface',
    before: 'S=d(),B=c(),M;B&4?',
    after: 'S=d(),B=c(),M,W=worldSprites.acquire(I,S,B);if(W)M=W.canvas;else{B&4?',
    purpose: 'Use inexpensive backing stores for tiny discardable native textures.',
  },
  {
    id: 'canvas-small-surface-fallback',
    before:
      'const W=M.getContext("2d",{storage:B&1?"discardable":"persistent",\r\nalpha:!!(B&2),willReadFrequently:!1});x[G]=W;',
    after:
      'W=M.getContext("2d",{storage:B&1?"discardable":"persistent",alpha:!!(B&2),willReadFrequently:!1})}x[G]=W;',
    purpose: 'Keep native creation and loss handling on all other surfaces.',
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
      'case 3:if(worldSprites.enabled&&P[a]===0&&P[a+4]!==14){const used=P[a+4]===3&&P[a+9]===21?worldMobs.pairs(v,a-q-1,x[0],ma,worldCanvasCache.color):P[a+4]===25&&P[a+13]===6?worldMobs.shadows(v,a-q-1,x):worldMobs.draw(v,a-q-1,x,worldPlay);if(used){a+=used-1;break}}if(worldSprites.enabled&&P[a+4]===14',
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
    id: 'canvas-full-health',
    before: 'case 33:let sf=',
    after:
      'case 33:if(worldSprites.enabled&&P[a]===0&&P[a+8]===14&&P[a+13]===6){const run=worldCanvasCache.plateRun(v,a-q-1,x,worldSprites.stats);if(run){a+=run-1;break}const used=worldCanvasCache.plate(v,a-q-1,P,x,$b);if(used){worldSprites.stats.plates++;a+=used-1;break}}let sf=',
    purpose: 'Reuse the unchanged strokes and labels of distant full-health mobs.',
  },
  {
    id: 'canvas-label-replay',
    before: 'x[pg].font="700 "+(2048*qg|0)/2048+"px Game, Microsoft YaHei, sans-serif";',
    after:
      'worldCanvasCache.setFont(x,pg,qg);if(worldSprites.enabled&&pg===4&&P[a]===3&&P[a+1]===2&&P[a+5]===42&&qg>=8){const run=worldCanvasCache.hudRun(v,a-q,P,x,qg,$b,worldSprites.small);if(run){a+=run;break}}if(P[a]===3&&P[a+5]===42&&(qg===13||qg===14||qg===16||worldSprites.enabled&&P[a+1]===2&&qg>=10&&qg<=45))a+=worldCanvasCache.label(v,a-q,P,x,pg,qg,$b,null,worldSprites.small);',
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

export function adaptClient({ source = readFileSync(snapshot) } = {}) {
  const bytes = Buffer.isBuffer(source) ? source : Buffer.from(source);
  if (bytes.length !== originalBytes || sha256(bytes) !== originalSha256) {
    throw new Error(`Unsupported client build; expected ${buildHash} (${originalSha256})`);
  }
  let derived = bytes.toString('utf8');
  const changes = [];
  for (const edit of edits) {
    const offset = derived.indexOf(edit.before);
    if (offset < 0 || derived.indexOf(edit.before, offset + edit.before.length) !== -1) {
      throw new Error(`Expected exactly one bridge match: ${edit.id}`);
    }
    const sourceOffset = bytes.indexOf(edit.before);
    changes.push({ ...edit, expectedMatches: 1, matches: 1, sourceUtf8Offset: sourceOffset });
    derived = derived.slice(0, offset) + edit.after + derived.slice(offset + edit.before.length);
  }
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
