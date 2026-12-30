// Finding both sides of a call between repos (contracts.ts).
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { clientCalls, contractLinks, matchHttp, rootFields, serverEndpoints } from './contracts.ts';

const names = (l: { name: string }[]): string[] => l.map((e) => e.name);

test('servers: NestJS controllers and resolvers, routers, SDL, Hasura tables', () => {
  assert.deepEqual(names(serverEndpoints('api', 'api/a.ts', "@Controller('orders')\nclass A {\n@Get()\nall() {}\n@Post(':id/cancel')\ncancel() {}\n}\n@Controller({ path: 'users' })\nclass B {\n@Delete(':id')\nx() {}\n}")), ['GET /orders', 'POST /orders/:/cancel', 'DELETE /users/:']);
  assert.deepEqual(names(serverEndpoints('api', 'api/r.ts', "app.get('/health', h);\nmap.get('/x');")), ['GET /health']);
  assert.deepEqual(names(serverEndpoints('api', 'api/r.ts', "@Query(() => [Order])\n  async orders() {}\n@Mutation(() => Order, { name: 'placeOrder' })\n  place() {}")), ['orders', 'placeOrder']);
  assert.deepEqual(names(serverEndpoints('api', 'api/s.graphql', 'type Query {\n  me: User\n  order(id: ID!): Order\n}\ntype User { id: ID }')), ['me', 'order']);
  const table = names(serverEndpoints('api', 'api/hasura/metadata/databases/default/tables/public_notes.yaml', 'table:\n  name: notes\n  schema: public\n'));
  assert.ok(table.includes('notes_by_pk') && table.includes('insert_notes_one'));
});

test('clients: fetch, http clients, GraphQL documents; lookups on maps are not calls', () => {
  assert.deepEqual(names(clientCalls('web', 'web/a.ts', "fetch(`${API}/orders/${id}?x=1`);\nfetch('/orders', { method: 'POST' });\napi.get<Order[]>('/orders');\ncache.get('orders');\n")), ['GET /orders/:', 'POST /orders', 'GET /orders']);
  assert.deepEqual(names(clientCalls('web', 'web/a.ts', 'const q = gql`query Q($id: ID!) { mine: order(id: $id) { id lines { sku } } ...F }`')), ['order']);
  assert.deepEqual(rootFields('mutation { a(x: {b: 1}) { c } d @include(if: true) }'), ['a', 'd']);
});

test('a path matches with an extra prefix, the most specific route wins, and wild guesses do not match', () => {
  const s = (name: string) => ({ repo: 'api', file: 'f', line: 1, kind: 'http' as const, name });
  const servers = [s('GET /orders/:'), s('GET /orders/mine'), s('GET /:')];
  assert.equal(matchHttp('GET /api/v1/orders/mine', servers)?.name, 'GET /orders/mine');
  assert.equal(matchHttp('GET /orders/:', servers)?.name, 'GET /orders/:');
  assert.equal(matchHttp('POST /orders/mine', servers), undefined);
  assert.equal(matchHttp('GET /anything', servers), undefined);
});

test('links join the calling symbol to the handler, only between repos', () => {
  const node = (repo: string, label: string, file: string, line: number) => ({ id: `${repo}.${label}`, label, repo, source_file: file, source_location: `L${line}` });
  const graph = { nodes: [node('api', 'OrdersController', 'api/o.ts', 2), node('api', '.find()', 'api/o.ts', 5), node('web', 'other()', 'web/p.ts', 1), node('web', 'loadOrder()', 'web/p.ts', 3)], links: [] };
  const server = { repo: 'api', file: 'api/o.ts', line: 4, kind: 'http' as const, name: 'GET /orders/:' };
  const call = { repo: 'web', file: 'web/p.ts', line: 6, kind: 'http' as const, name: 'GET /orders/:' };
  assert.deepEqual(contractLinks(graph, [server], [call]).map((l) => [l.source, l.target]), [['web.loadOrder()', 'api..find()']]);
  assert.deepEqual(contractLinks(graph, [server], [{ ...call, repo: 'api', file: 'api/o.ts' }]), []);
});
