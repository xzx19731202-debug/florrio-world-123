import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { checkRenderCommands, renderCommands } from '../tools/client/render-commands.mjs';

test('drawing contract covers the archived wire and both local instance operations', () => {
  const text = readFileSync(new URL('../reference/52618cae/client.js', import.meta.url), 'utf8');
  checkRenderCommands(text);
  assert.equal(renderCommands.size, 79);
  for (let i = 0; i <= 76; i++) assert.ok(renderCommands.has(i));
  assert.deepEqual(
    [6, 35, 40, 51, 63, 67, 71, 253, 254].map((k) => renderCommands.get(k).bytes),
    [29, 25, null, null, 13, 34, null, 5, 16],
  );
  assert.throws(
    () => checkRenderCommands(text.replace('case 8:x[d()].fill();', 'case 8:x[c()].fill();')),
    /layout/,
  );
  assert.throws(
    () => checkRenderCommands(text.replace('case 8:x[d()].fill();', 'case 77:x[d()].fill();')),
    /Unexpected drawing command/,
  );
});
