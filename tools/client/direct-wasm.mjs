import { createHash } from 'node:crypto';

// Derived only from the archived 52618cae module. No new imports, exports,
// memory or data segments. See f1554 in the WAT for both insertion sites.
function addPlateHooks(bytes) {
  if (
    createHash('sha256').update(bytes).digest('hex') !==
    '049ab99c570f9209b7b4ebfdd3f772c05751bebf1ab0fb78618e40c376262f42'
  )
    throw new Error('Unsupported plate renderer build');
  // Extend the local declaration vector by one i32 (local 31). Call the
  // existing dispatcher with a negative context pointer for the optional
  // template lookup. On a hit, restore the stack just as f1554 does.
  // prettier-ignore
  const lookup = Buffer.from([
    0x41, 0, 0x20, 0, 0x6b,                // 0 - context
    0x20, 2, 0x20, 3, 0x10, 0, 0x22, 31,   // owner, descriptor, call 0, local.tee 31
    0x41, 1, 0x46, 0x04, 0x40,             // if result == 1
    0x20, 10, 0x41, 0x80, 1, 0x6a,         // frame + 128
    0x24, 0, 0x0f, 0x0b,                   // global.set 0, return, end
  ]);
  // A miss (-1) asks for a copy of the completed native program. Zero
  // leaves both normal and exceptional control flow untouched.
  const remember = Buffer.from([
    0x20, 31, 0x41, 0x7f, 0x46, 0x04, 0x40, 0x41, 0x7f, 0x20, 2, 0x20, 3, 0x10, 0, 0x1a, 0x0b,
  ]);
  const extra = lookup.length + remember.length + 2;
  const leb = (n) => (n < 128 ? [n] : [(n & 127) | 128, ...leb(n >>> 7)]);
  // Original code section payload length (5462415) and f1554 body length
  // (6359) each grow by the same amount. Neither LEB field changes width.
  // Keep all four existing local groups, then add one extra group.
  const header = Buffer.from([5, ...bytes.subarray(1239044, 1239052), 1, 0x7f]);
  const out = Buffer.concat([
    bytes.subarray(0, 48482),
    Buffer.from(leb(5462415 + extra)),
    bytes.subarray(48486, 1239041),
    Buffer.from(leb(6359 + extra)),
    header,
    bytes.subarray(1239052, 1239091),
    lookup,
    bytes.subarray(1239091, 1245387),
    remember,
    bytes.subarray(1245387),
  ]);
  return out;
}

// Offsets refer to the *derived* 52618cae module. The archive digest is
// verified by addPlateHooks. Keep the real constructors, attachment
// recursion, camera interpolation, clipping, animation clocks and hit logic.
// Only the paint portion of these regular renderers has an alternate return.
const sites = [
  // function, body-size offset, body length, cut after animation, kind,
  // stack frame size, saved transform, stack pointer local
  [7428, 5260631, 2890, 1457, 42, 80, 32, 4],
  [7473, 5289040, 3086, 351, 52, 528, 504, 4],
  [7475, 5292200, 3760, 1624, 53, 144, 120, 4],
  [7537, 5334684, 5058, 656, 21, 160, 128, 4],
  [7660, 5402041, 3352, 654, 80, 80, 32, 4],
  [7665, 5407690, 903, 355, 81, 32, 8, 14],
];
function leb(n) {
  const out = [];
  while (n >= 128) {
    out.push(128 | (n & 127));
    n >>>= 7;
  }
  out.push(n);
  return out;
}
function signed(n) {
  const a = leb(n);
  if (a[a.length - 1] & 64) {
    a[a.length - 1] |= 128;
    a.push(0);
  }
  return a;
}
function addPoseHooks(raw) {
  const b = addPlateHooks(raw);
  const chunks = [];
  let cursor = 48486;
  for (const [fn, addr, size, cut, type, frame, saved, sp] of sites) {
    const start = addr + 2,
      offset = start + cut;
    if (!b.subarray(addr, start).equals(Buffer.from(leb(size))))
      throw Error('Bad scene function size ' + fn);
    // These six signatures are (renderer, entity, context, elapsed). Preserve
    // entity in an additional local, as several functions reuse parameter 1.
    let h = start + 1,
      local = 4;
    for (let i = 0; i < b[start]; i++, h += 2) local += b[h];
    // prettier-ignore
    const gate=[
    0x41,...leb(16384-256-type), // -256-type (signed LEB128)
    0x20,2,0x20,local,0x10,0,0x04,0x40,
  ];
    // Spider also advances its secondary clock in the native paint section.
    // prettier-ignore
    if(type===21)gate.push(...[0x20,0,0x20,3,0xbb,0x44,0x33,0x33,0x33,0x33,0x33,0x33,0xd3,0x3f,0xa2,0x20,0,0x2b,3,16,0xa0,0x39,3,16]);
    if (type === 80) gate.push(0x20, 2, 0x20, 13, 0x36, 2, ...leb(216));
    for (const k of [0, 8, 16])
      gate.push(0x20, 2, 0x20, sp, 0x29, 3, ...leb(saved + k), 0x37, 3, k);
    gate.push(
      0x20,
      2,
      0x41,
      1,
      0x3a,
      0,
      48,
      0x20,
      sp,
      0x41,
      ...signed(frame),
      0x6a,
      0x24,
      0,
      0x0f,
      0x0b,
    );
    const added = gate.length + 6;
    chunks.push(
      b.subarray(cursor, addr),
      Buffer.from([...leb(size + added), b[start] + 1]),
      b.subarray(start + 1, h),
      Buffer.from([1, 0x7f, 0x20, 1, 0x21, local]),
      b.subarray(h, offset),
      Buffer.from(gate),
    );
    cursor = offset;
  }
  const end = 48486 + 5462462;
  chunks.push(b.subarray(cursor, end));
  const code = Buffer.concat(chunks);
  const out = Buffer.concat([
    b.subarray(0, 48482),
    Buffer.from(leb(code.length)),
    code,
    b.subarray(end),
  ]);
  return out;
}

// f462 rebuilds the 118-entry petal list after a sort-key invalidation.
// Its insertion sort normally runs both native localized string builders
// on every comparison. Keep its ordering (including ties), but retain the
// owned UTF-8 results for this one synchronous rebuild. All offsets refer
// to the verified scene module. The other callers of f782 are unchanged.
function petalSortKeys(bytes) {
  const get = (i) => [0x20, i],
    set = (i) => [0x21, i],
    tee = (i) => [0x22, i];
  const add = 0x6a,
    sub = 0x6b,
    lt = 0x49,
    select = 0x1b,
    loop = [3, 0x40],
    end = 0x0b;
  const load = (offset = 0) => [0x28, 2, offset];
  const one = [0x41, 1],
    eight = [0x41, 8],
    n = [0x41, 0xf6, 0],
    size = [0x41, 0xa0, 8]; // 112 + 118 * 8
  const f782 = bytes.subarray(541825 + 2, 541825 + 2 + 850);
  // Reuse the exact key resolver (f386), localization (f383) and UTF-8
  // conversion (f760), with the same local numbers and 112-byte scratch.
  // f760 writes its owned pointer to scratch+40. A negative length has
  // the same empty sort key as the original std::string fallback.
  if (
    f782.subarray(164, 167).toString('hex') !== '10ff02' ||
    f782.subarray(184, 187).toString('hex') !== '10f805'
  )
    throw Error('Unexpected petal name conversion');
  // Local 2 is the base of the temporary frame, 5 walks the table.
  // Only the resolver guard runs once. Drop the original block around
  // f760's result because the next instruction consumes the length here.
  // prettier-ignore
  const fill=[
    0x23,0,...size,sub,...tee(2),0x24,0,
    ...get(2),0x41,0xf0,0,add,...tee(6),...set(5),
    ...f782.subarray(15,125),
    ...one,...set(0),...loop,
      ...f782.subarray(125,167),...f782.subarray(169,187),...set(4),
      ...get(5),...get(2),...load(40),0x36,2,0,
      ...get(5),...get(4),0x41,0,...get(4),0x41,0,0x4a,select,0x36,2,4,
      ...get(5),...eight,add,...set(5),
      ...get(0),...one,add,...tee(0),...n,0x4d,0x0d,0,
    end,
  ];
  // The two ids are on the operand stack. Compare the common prefix
  // with f378. If equal, only the shorter byte sequence sorts first.
  const key = (slot, len) => [
    ...one,
    sub,
    0x41,
    3,
    0x74,
    ...get(6),
    add,
    ...tee(slot),
    ...load(4),
    ...set(len),
  ];
  // prettier-ignore
  const compare=[
    ...key(11,8),...key(10,7),
    ...get(7),...get(8),...get(7),...get(8),lt,select,...tee(5),
    4,0x7f,
      ...get(10),...load(),...get(11),...load(),...get(5),0x10,0xfa,2,...tee(5),
      0x41,31,0x76,...get(7),...get(8),lt,...get(5),select,
    5,...get(7),...get(8),lt,end
  ];
  // f462 uses locals 0..4 during the original sort. Local 6 still
  // points at the first key and the native stack pointer is unchanged.
  // prettier-ignore
  const release=[
    ...loop,
      ...get(6),...load(),0x10,0xea,2,
      ...get(6),...eight,add,...tee(6),0x23,0,...size,add,lt,0x0d,0,
    end,
    ...get(6),0x24,0
  ];
  return [
    135408,
    420,
    [
      // Scratch includes f782's i64 temporary (local 9) and two key pointers.
      [0, '01057f', [3, 9, 0x7f, 1, 0x7e, 2, 0x7f], 3],
      [315, '41eb97dd022101', fill],
      [351, '108e06', compare, 3],
      [418, '0b0b', release],
    ],
  ];
}

// Input offsets are relative to the module after the pose hooks, never a file on
// disk. No imports, resources or gameplay functions are replaced.
export function deriveDirectRenderer(raw) {
  const bytes = addPoseHooks(raw);
  const leb = (n) => (n < 128 ? [n] : [128 | (n & 127), ...leb(n >>> 7)]);
  // f1558, just after its own visibility checks, before canvas save and
  // transform setup. Only a confirmed leaf hit may take the early return.
  // Count all visits at the same boundary, including non-mob entities.
  // Pass the exact elapsed f32 bits used by the game's animation clocks.
  const leaf = [
    0x41, 124, 0x20, 2, 0x20, 3, 0xbc, 0x10, 0, 0x04, 0x40, 0x20, 13, 0x41, 0x90, 2, 0x6a, 0x24, 0,
    0x0f, 0x0b,
  ];
  // f2421, bracket the sorted layer traversal. The original palette,
  // terrain surface, world updates, effects, and HUD remain authoritative.
  const begin = [0x41, 126, 0x20, 13, 0x20, 7, 0x28, 2, 172, 3, 0x10, 0, 0x1a];
  // Send elapsed time once, then try to consume an entire same-layer run
  // after the native f2409 layer transition. Local 9 is dead at this site.
  // The common loop increment adds four bytes even on a batch hit.
  begin.push(0x41, 122, 0x20, 6, 0x2b, 3, 0, 0xb6, 0xbc, 0x41, 0, 0x10, 0, 0x1a);
  // prettier-ignore
  const batch=[
    // Only layers 2, 9, 10 and 12 have supported fast paths.
    0x41,...leb(0x1604),0x20,3,0x76,0x41,1,0x71,0x04,0x7f,
    0x41,123,0x20,10,0x20,8,0x10,0,0x05,0x41,0,0x0b,0x22,9,
    0x04,0x40,0x20,10,0x20,9,0x6a,0x41,4,0x6b,0x21,10,0x05
  ];
  // At f2409's health pass, local 2 is overwritten at the next tee.
  // Skip only the exact number consumed. The native loop adds one.
  // prettier-ignore
  const plates=[
    // A second bar still requires the full native pass. The JS gate
    // validates live HP, opacity and both animation tracks.
    0x20,6,0x2f,1,12,0x41,0xff,1,0x4d,0x04,0x40,
    0x41,121,0x20,0,0x20,5,0x10,0,0x22,2,0x04,0x40,
    0x20,5,0x20,2,0x6a,0x41,1,0x6b,0x21,5,0x0c,2,0x0b,0x0b
  ];
  // f2409/f2421 build two zero-extended four-byte temporaries to compare
  // component masks via memcmp. The only consumer is br_if(nonzero).
  // Match the entire sequence including both stores before folding it.
  const replace = (offset, signature, patch) => [offset, signature, patch, signature.length / 2];
  const mask = (offset, signature, entity, tmp, bits, block = false) => {
    const constant = bits < 64 ? [bits] : [128 | (bits & 127), bits >> 7];
    // prettier-ignore
    return replace(offset, signature, [
      0x20,entity,0x2d,0,57,0x21,tmp, ...(block ? [2,0x40] : []),
      0x20,tmp,0x41,...constant,0x71,0x41,...constant,0x47,
    ]);
  };
  // f2421's list loop has just rejected parented graphics owners. Cache
  // one successfully resolved map in a new function-local i32. Only
  // reuse it for transforms with that same checked owner and nonzero
  // map. A different owner, missing map or miss must still call f803.
  // Locals 0 and 3 are dead on both outgoing edges of this test.
  // prettier-ignore
  const camera = [
    0x20,0,0x28,2,84,0x22,0,0x28,2,0,0x20,3,0x46,
    0x04,0x7f,0x20,0,0x28,2,20,0x05,0x41,0,0x0b,0x22,3,
    0x20,50,0x47,0x20,3,0x45,0x72,0x04,0x40,
    0x20,0,0x10,0xa3,6,0x20,7,0x28,2,0xf0,4,0x47,0x0d,1,
    0x20,3,0x21,50,0x0b,
  ];
  const end = [0x41, 125, 0x41, 0, 0x41, 0, 0x10, 0, 0x1a];
  const code = [],
    header = 48486;
  let cursor = header;
  for (const [addr, size, edits] of [
    petalSortKeys(bytes),
    [1247936, 19283, [[360, '20012802e401109803', leaf]]],
    [
      2485260,
      11470,
      [
        mask(
          1155,
          '200441e0013602900120032d00392103200441003a007b200441003b00792004200341e001713a0078200441f8006a20044190016a410410fa02',
          3,
          3,
          224,
        ),
        [1843, '2004200028020028020022022903103703c801', plates],
        mask(
          2192,
          '200441c1003602b80120032d00392103200441003a009301200441003b0091012004200341c100713a00900120044190016a200441b8016a410410fa02',
          3,
          3,
          65,
        ),
      ],
    ],
    [
      2633274,
      54071,
      [
        replace(0, '04157f0e7d067c047e', [5, 21, 127, 14, 125, 6, 124, 4, 126, 1, 127]),
        // f2421 has just cleared the per-frame bounds flags. Local 5
        // owns the dense radius list and local 13 the attachment table.
        [
          17662,
          '034020052802b40120044102746a28020010e209',
          [0x41, 119, 0x20, 5, 0x20, 13, 0x10, 0, 0x1a],
        ],
        mask(
          24837,
          '200741e0003602a00720002d00392103200741003a00b303200741003b00b1032007200341e000713a00b0030240200741b0036a200741a0076a410410fa02',
          0,
          3,
          96,
          true,
        ),
        mask(
          30290,
          '200741e0003602a00720002d00392103200741003a00db06200741003b00d9062007200341e000713a00d8060240200741d8066a200741a0076a410410fa02',
          0,
          3,
          96,
          true,
        ),
        replace(30384, '200028025410a30620072802f004470d00', camera),
        mask(
          30748,
          '200741243602a00720032d00392105200741003a00db06200741003b00d906200720054124713a00d8060240200741d8066a200741a0076a410410fa02',
          3,
          5,
          36,
          true,
        ),
        // Start f1559 at the first unsorted entry. On a miss this is
        // exactly the original list pointer. Keep native tail comparisons.
        [31076, '20032008200741a0076a200541054f', [0x41, 120, 0x20, 13, 0x20, 3, 0x10, 0, 0x21, 3]],
        [34158, '4100210402402000', begin],
        [34282, '200d20072802ac03200020062b0300b610960c', batch],
        [34301, '200a41046a220a2008470d00', [0x0b]],
        [34369, '20072802ac032208', end],
      ],
    ],
  ]) {
    const start = addr + leb(size).length;
    if (!bytes.subarray(addr, start).equals(Buffer.from(leb(size))))
      throw Error('Unexpected world function size');
    code.push(
      bytes.subarray(cursor, addr),
      Buffer.from(leb(size + edits.reduce((sum, e) => sum + e[2].length - (e[3] || 0), 0))),
    );
    cursor = start;
    for (const [offset, signature, patch, remove = 0] of edits) {
      const at = start + offset;
      if (
        at < cursor ||
        bytes.subarray(at, at + signature.length / 2).toString('hex') !== signature
      )
        throw Error('Unexpected world instruction');
      code.push(bytes.subarray(cursor, at), Buffer.from(patch));
      cursor = at + remove;
    }
  }
  const tail = header + 5462885;
  code.push(bytes.subarray(cursor, tail));
  const payload = Buffer.concat(code);
  const out = Buffer.concat([
    bytes.subarray(0, 48482),
    Buffer.from(leb(payload.length)),
    payload,
    bytes.subarray(tail),
  ]);
  new WebAssembly.Module(out);
  return out;
}
