import { test } from 'node:test';
import assert from 'node:assert/strict';
import { graphOrder, graphAncestors } from '../runtime/task-graph.mjs';
test('task graphs accept forward and diamond dependencies and reject cycles or foreign nodes', () => {
  const steps = [{ dependsOn: [1] }, { dependsOn: [] }, { dependsOn: [1] }, { dependsOn: [0, 2] }];
  assert.deepEqual(graphOrder(steps), [1, 0, 2, 3]); assert.deepEqual(graphAncestors(steps, 3), [1, 0, 2]);
  assert.deepEqual(graphOrder(Array.from({ length: 6 }, (_, index) => ({ dependsOn: index ? [index - 1] : [] }))), [0, 1, 2, 3, 4, 5]);
  assert.throws(() => graphOrder(Array.from({ length: 7 }, () => ({}))));
  for (const dependsOn of [null, false, 0, '']) assert.throws(() => graphOrder([{ dependsOn }, {}]));
  for (const value of [[{ dependsOn: [1] }, { dependsOn: [0] }], [{ dependsOn: [2] }, {}], [{ dependsOn: [0] }, {}], [{ dependsOn: [1,1] }, {}]]) assert.throws(() => graphOrder(value));
});
