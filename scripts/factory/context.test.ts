// The context an agent starts from (context.ts).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { contextPack, impact, rankFiles, words } from './context.ts';
import type { Graph } from './graph.ts';

const node = (repo: string, file: string, label: string, line = 2) => ({ id: `${file}#${label}`, label, repo, source_file: `${repo}/${file}`, source_location: `L${line}` });
const graph: Graph = {
  nodes: [node('api', 'src/orders/orders.service.ts', '.cancelOrder()', 40), node('api', 'src/orders/orders.service.ts', '.listOrders()', 12), node('api', 'src/users/users.service.ts', '.findUser()'), node('api', 'src/orders/orders.controller.ts', '.cancel()'), node('web', 'src/order-page.tsx', 'OrderPage()'), node('web', 'src/theme.ts', 'theme')],
  links: [
    { source: 'src/orders/orders.controller.ts#.cancel()', target: 'src/orders/orders.service.ts#.cancelOrder()', relation: 'calls' },
    { source: 'src/order-page.tsx#OrderPage()', target: 'src/orders/orders.service.ts#.cancelOrder()', relation: 'calls', confidence: 'INFERRED', context: 'http POST /orders/:/cancel' },
  ],
};

test('words split names and fold plurals', () => {
  assert.deepEqual(words('createOrderItems for order_items'), ['create', 'order', 'item', 'order', 'item']);
});

test('the files a ticket talks about come first; unrelated ones are left out', () => {
  assert.equal(rankFiles(graph, 'Let customers cancel an order')[0].file, 'api/src/orders/orders.service.ts');
  assert.equal(rankFiles(graph, 'Fix src/users/users.service.ts for order cancel')[0].file, 'api/src/users/users.service.ts', 'a named path wins');
  const pack = contextPack(graph, 'Let customers cancel an order');
  assert.match(pack, /orders\.service\.ts` listOrders:12, cancelOrder:40/);
  assert.match(pack, /used by web\/src\/order-page\.tsx \(http POST \/orders\/:\/cancel\), api\/src\/orders\/orders\.controller\.ts/, 'calls from other repos first');
  assert.doesNotMatch(pack, /theme/);
});

test('the pack keeps its size limit and is empty when nothing matches', () => {
  const big: Graph = { nodes: Array.from({ length: 500 }, (_, i) => node('api', `src/order-${i}-${'x'.repeat(100)}.ts`, `order${i}()`)), links: [] };
  assert.ok(contextPack(big, 'order', 1000).length <= 1000);
  assert.equal(contextPack(graph, 'zebra'), '');
  assert.equal(contextPack({ nodes: [], links: [] }, 'order'), '');
});

test('impact lists who uses a changed file outside the diff', () => {
  const text = impact(graph, ['api/src/orders/orders.service.ts', 'api/src/orders/orders.controller.ts']);
  assert.match(text, /order-page/);
  assert.doesNotMatch(text, /used by .*controller/);
});
