// Build-time wire contract. These are the archived reader names: c byte,
// d word, e signed word, f float, h NUL terminated UTF-8, n sized bytes.
// "pixels" follows d,d,d,e,e and has 4 * width * height bytes.
// Each row names the destination or the resource whose state is changed.
const groups = {
  surface:
    '0 create dddc|1 release d|7 resize ddd|51 pixels dddee+pixels|53 element dhc|54 pattern ddd|55 discardPattern d',
  state:
    '2 direction dc|3 save d|4 restore d|5 identity d|6 transform dffffff|21 fillColor dccc|22 strokeColor dccc|23 fillGradient dd|24 strokeGradient dd|25 opacity df|33 lineWidth df|42 font df|43 textAlign dc|44 lineCap dc|45 lineJoin dc|46 miter df|47 dash dff|48 resetDash d|49 dashOffset df|50 blend dc|52 smoothing dc',
  shape:
    '8 fill d|9 stroke d|10 fillPath ddc|11 strokePath dd|12 clip d|13 clipPath dd|14 begin d|15 close d|16 rect dffff|17 clear d|18 clearRect dffff|19 fillRect dffff|20 strokeRect dffff|26 move dff|27 line dff|28 quadratic dffff|29 cubic dffffff|30 roundRect dffffffff|31 arc dfffffc|32 ellipse dfffffffc',
  image:
    '34 surface ddff|35 scaleSurface ddffff|36 cropSurface ddffffffff|37 draw ddff|38 scale ddffff|39 crop ddffffffff',
  text: '40 fillText dffh|41 strokeText dffh',
  gradient: '56 linear ddffff|57 radial ddffffff|58 conic ddfff|59 stop dfcccc|60 release d',
  path: '61 create d|62 release d|63 move dff|64 line dff|65 rect dffff|66 arc dfffffc|67 ellipse dfffffffc|68 quadratic dffff|69 cubic dffffff|70 close d',
  external: '71 load dhdn|72 release d',
  layer: '73 begin d|74 end d|75 push deedd|76 pop d',
  instance: '253 pose d|254 plate 15bytes',
};
export const renderCommands = new Map();
for (const [family, group] of Object.entries(groups)) {
  for (const row of group.split('|')) {
    const [code, name, layout] = row.split(' ');
    const id = Number(code);
    if (renderCommands.has(id)) throw Error('Duplicate drawing command ' + id);
    const bytes =
      layout === '15bytes'
        ? 16
        : /[hn+]/.test(layout)
          ? null
          : 1 + layout.length * 4 - (layout.match(/c/g)?.length ?? 0) * 3;
    renderCommands.set(id, { family, name, layout, bytes });
  }
}

// Check BOTH the original reader order and the final top-level switch.
// The four nested enumeration switches only consume a single byte.
export function checkRenderCommands(text, adapted = false) {
  if (!adapted) {
    const start = text.indexOf('switch(F){case 0:', text.indexOf('function Hd(a,b){'));
    const end = text.indexOf('default:throw Error("Bad cmd', start);
    if (start < 0 || end < start) throw Error('Missing archived drawing decoder');
    text = text.slice(start, end);
  }
  const cases = text.replace(/switch\(c\(\)\)\{[^{}]*\}/g, 'c()').split(/\bcase (\d+):/);
  const seen = new Set();
  for (let j = 1; j < cases.length; j += 2) {
    const id = Number(cases[j]),
      spec = renderCommands.get(id);
    if (!spec || seen.has(id) || (!adapted && id > 76))
      throw Error('Unexpected drawing command ' + id);
    seen.add(id);
    if (!adapted) {
      const body = cases[j + 1];
      const layout =
        Array.from(body.matchAll(/\b([cdefhn])\(/g), (m) => m[1]).join('') +
        (body.includes('nc=4*lc*mc;a+=nc') ? '+pixels' : '');
      if (layout !== spec.layout)
        throw Error('Changed drawing layout ' + id + ' ' + spec.name + ' ' + layout);
    }
  }
  if (seen.size !== (adapted ? 79 : 77))
    throw Error('Incomplete drawing command coverage ' + seen.size);
}
