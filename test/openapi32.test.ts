import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { compare } from '../src/compare.ts';
import { applyIgnore } from '../src/filter.ts';
import { lintOpenApi, loadSpec, operationLines, operations } from '../src/openapi.ts';
import { extractExpressRoutes } from '../src/extract/express.ts';
import { extractFastifyRoutes } from '../src/extract/fastify.ts';
import { extractHonoRoutes } from '../src/extract/hono.ts';
import { extractNestRoutes } from '../src/extract/nestjs.ts';
import type { OpenApiDocument } from '../src/types.ts';
import { cli, tempDir } from './helpers.ts';

const key = (r: { method: string; path: string }): string => `${r.method.toUpperCase()} ${r.path}`;

function tree(files: Record<string, string>): string {
  const dir = tempDir();
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), text);
  }
  return dir;
}

const SPEC = `openapi: 3.2.0
info: {title: t, version: '1'}
paths:
  /search:
    query:
      operationId: searchItems
      parameters:
        - {name: limit, in: query}
      responses: {'200': {description: ok}}
  /files/{id}:
    parameters:
      - {name: id, in: path, required: true}
    get:
      responses: {'200': {description: ok}}
    additionalOperations:
      COPY:
        operationId: copyFile
        responses: {'201': {description: copied}}
      LINK:
        responses: {'204': {description: linked}}
`;

test('OpenAPI 3.2: the query operation and additionalOperations are operations of the document', () => {
  const dir = tree({ 'openapi.yaml': SPEC });
  const doc = loadSpec(path.join(dir, 'openapi.yaml'));
  assert.deepEqual(lintOpenApi(doc), []);
  const ops = operations(doc);
  assert.deepEqual(ops.map(key), ['QUERY /search', 'GET /files/{id}', 'COPY /files/{id}', 'LINK /files/{id}']);
  assert.deepEqual(ops[0], {
    method: 'query',
    path: '/search',
    params: [],
    query: ['limit'],
    responses: ['200'],
    operationId: 'searchItems',
  });
  assert.deepEqual(ops[2]?.params, ['id']);
  assert.equal(ops[2]?.operationId, 'copyFile');
  const lines = operationLines(SPEC);
  assert.equal(lines.get('query /search'), 5);
  assert.equal(lines.get('copy /files/{id}'), 16);
  assert.equal(lines.get('link /files/{id}'), 19);
});

test('OpenAPI 3.2: an odd additionalOperations entry is named by lint and never crashes the reading', () => {
  const doc = {
    openapi: '3.2.0',
    paths: {
      '/a': { additionalOperations: { POST: { responses: { 200: {} } }, 'NOT A METHOD': { responses: { 200: {} } }, PURGE: 'nope' } },
      '/b': { additionalOperations: ['COPY'] },
      '/c': { additionalOperations: { PURGE: null }, get: { responses: { 200: {} } } },
      '/d': { additionalOperations: { MOVE: { responses: { 200: {} } } } },
    },
  } as unknown as OpenApiDocument;
  assert.deepEqual(lintOpenApi(doc), [
    'POST /a: a method with its own field goes there (post:), not under additionalOperations',
    "path '/a': additionalOperations key 'NOT A METHOD' is not an HTTP method name",
    'PURGE /a is not an object',
    "path '/b': additionalOperations must be a map of method names to operations",
    "path '/b' has no operation (get, post, put, ...)",
    'PURGE /c is not an object',
  ]);
  // what cannot be an operation is left out; what can is read
  assert.deepEqual(operations(doc).map(key), ['GET /c', 'MOVE /d']);
});

test('OpenAPI 3.2: QUERY and other methods of Fastify, Hono and NestJS code are compared like the rest', () => {
  const dir = tree({
    'openapi.yaml': SPEC,
    'src/server.js': `const fastify = require('fastify')();
fastify.addHttpMethod('COPY', { hasBody: true });
fastify.route({ method: 'QUERY', url: '/search', handler: async (req, reply) => reply.code(200).send([]) });
fastify.route({ method: ['GET', 'COPY'], url: '/files/:id', handler: async () => ({}) });
fastify.route({ method: 'PURGE', url: '/cache', handler: async () => ({}) });
fastify.route({ method: 'not a method', url: '/odd', handler: async () => ({}) });
`,
  });
  const routes = extractFastifyRoutes(path.join(dir, 'src'));
  assert.deepEqual(
    routes
      .filter((r) => !r.implicit)
      .map(key)
      .sort(),
    ['COPY /files/{id}', 'GET /files/{id}', 'PURGE /cache', 'QUERY /search']
  );
  const result = compare(loadSpec(path.join(dir, 'openapi.yaml')), routes);
  assert.deepEqual(result.missingInSpec.map(key), ['PURGE /cache']);
  assert.deepEqual(result.missingInCode.map(key), ['LINK /files/{id}']);
  assert.equal(result.missingInCode[0]?.hint, 'the path exists with GET, COPY');
  // an ignore pattern can name such a method
  assert.deepEqual(applyIgnore(result, ['PURGE /cache', 'link /files/*']).missingInSpec, []);
  assert.deepEqual(applyIgnore(result, ['PURGE /cache', 'link /files/*']).missingInCode, []);

  const hono = tree({
    'src/index.ts': `import { Hono } from 'hono';
const app = new Hono();
app.on('QUERY', '/search', (c) => c.json([]));
app.on(['COPY', 'LINK'], '/files/:id', (c) => c.body(null, 201));
export default app;
`,
  });
  assert.deepEqual(extractHonoRoutes(path.join(hono, 'src')).map(key).sort(), ['COPY /files/{id}', 'LINK /files/{id}', 'QUERY /search']);

  const nest = tree({
    'src/items.controller.ts': `import { Controller, Copy, QueryMethod, Search } from '@nestjs/common';
@Controller('items')
export class ItemsController {
  @QueryMethod('search')
  query() {}

  @Search()
  find() {}

  @Copy(':id')
  copy() {}
}
`,
  });
  assert.deepEqual(extractNestRoutes(path.join(nest, 'src')).map(key).sort(), ['COPY /items/{id}', 'QUERY /items/search', 'SEARCH /items']);

  // those names are common: a @Lock or @Copy of another package is not a route, and an alias of Nest's is
  const others = tree({
    'src/orders.controller.ts': `import { Controller, Get, Copy as CopyRoute } from '@nestjs/common';
import { Lock } from 'redis-lock';
import { Search } from './search';
@Controller('orders')
export class OrdersController {
  @Get(':id')
  @Lock('orders')
  get() {}

  @Search()
  @CopyRoute(':id')
  copy() {}
}
`,
  });
  assert.deepEqual(extractNestRoutes(path.join(others, 'src')).map(key).sort(), ['COPY /orders/{id}', 'GET /orders/{id}']);
});

test('OpenAPI 3.2: check reports the drift of QUERY and additionalOperations with their methods', () => {
  const dir = tree({
    'openapi.yaml': SPEC,
    'src/server.js': `const fastify = require('fastify')();
fastify.route({ method: 'QUERY', url: '/search', handler: async () => [] });
fastify.get('/files/:id', async () => ({}));
fastify.route({ method: 'COPY', url: '/files/:id', handler: async () => ({}) });
fastify.route({ method: 'PURGE', url: '/cache', handler: async () => ({}) });
`,
  });
  const r = cli(['check', '--spec', 'openapi.yaml', '--source', 'src'], dir);
  assert.equal(r.status, 1, r.stderr);
  assert.match(r.stdout, /PURGE\s+\/cache/);
  assert.match(r.stdout, /LINK\s+\/files\/\{id\}/);
  assert.doesNotMatch(r.stdout, /QUERY\s+\/search/);
  const lint = cli(['lint', '--spec', 'openapi.yaml'], dir);
  assert.equal(lint.status, 0, lint.stdout);
});

test('OpenAPI 3.2: Express routes of any method Node.js serves, on apps and routers only', () => {
  const dir = tree({
    'src/app.ts': `const express = require('express');
const app: Application = express();
const files: Router = express.Router();
app.query('/search', (req, res) => res.json([]));
files.copy('/:id', (req, res) => res.sendStatus(201));
app.route('/cache').get((req, res) => res.json({})).purge((req, res) => res.sendStatus(204));
app.use('/files', files);
// other objects with methods of these names are not routes
pool.query('SELECT 1');
db.query('/not-a-route');
text.search('/x');
fs.copy('/a', '/b');
`,
  });
  assert.deepEqual(extractExpressRoutes(path.join(dir, 'src')).map(key).sort(), [
    'COPY /files/{id}',
    'GET /cache',
    'PURGE /cache',
    'QUERY /search',
  ]);
});

test('OpenAPI 3.2: a NestJS prefix exclude names any method of RequestMethod', () => {
  const dir = tree({
    'src/main.ts': `async function bootstrap() {
  const app = await NestFactory.create(AppModule);
  app.setGlobalPrefix('api', { exclude: [{ path: 'files/:id', method: RequestMethod.COPY }] });
}
`,
    'src/files.controller.ts': `import { Controller, Copy, Get } from '@nestjs/common';
@Controller('files')
export class FilesController {
  @Get(':id')
  get() {}

  @Copy(':id')
  copy() {}
}
`,
  });
  assert.deepEqual(extractNestRoutes(path.join(dir, 'src')).map(key).sort(), ['COPY /files/{id}', 'GET /api/files/{id}']);
});

const QUERYSTRING = `openapi: 3.2.0
info: {title: t, version: '1'}
paths:
  /search:
    get:
      parameters:
        - name: filter
          in: querystring
          content:
            application/x-www-form-urlencoded:
              schema: {$ref: '#/components/schemas/Filter'}
      responses: {'200': {description: ok}}
  /logs:
    get:
      parameters:
        - name: selector
          in: querystring
          content:
            application/jsonpath:
              schema: {type: string}
      responses: {'200': {description: ok}}
  /open:
    get:
      parameters:
        - name: rest
          in: querystring
          content:
            application/x-www-form-urlencoded:
              schema:
                type: object
                properties: {page: {type: integer}}
                additionalProperties: {type: string}
      responses: {'200': {description: ok}}
components:
  schemas:
    Filter:
      allOf:
        - type: object
          properties: {q: {type: string}}
        - properties: {page: {type: integer}, size: {type: integer}}
`;

test('OpenAPI 3.2: the fields of an in: querystring form are the query parameters of the operation', () => {
  const dir = tree({ 'openapi.yaml': QUERYSTRING });
  const doc = loadSpec(path.join(dir, 'openapi.yaml'));
  assert.deepEqual(lintOpenApi(doc), []);
  const ops = operations(doc);
  assert.deepEqual(ops[0]?.query, ['q', 'page', 'size']);
  // a query string the document cannot list names for is open: any name the code reads is described
  assert.deepEqual([ops[1]?.query, ops[1]?.queryOpen], [[], true]);
  assert.deepEqual([ops[2]?.query, ops[2]?.queryOpen], [['page'], true]);
  assert.equal(ops[0]?.queryOpen, undefined);
});

test('OpenAPI 3.2: check --strict reports no query drift for names an in: querystring describes', () => {
  const dir = tree({
    'openapi.yaml': QUERYSTRING,
    'src/app.js': `const express = require('express');
const app = express();
app.get('/search', (req, res) => res.json([req.query.q, req.query.page, req.query.size]));
app.get('/logs', (req, res) => res.json(req.query.anything));
app.get('/open', (req, res) => res.json([req.query.page, req.query.extra]));
`,
  });
  const args = ['check', '--spec', 'openapi.yaml', '--source', 'src', '--strict'];
  const ok = cli(args, dir);
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  assert.doesNotMatch(ok.stdout, /Query parameters that differ/);

  // a name the form does not have is still drift
  fs.writeFileSync(
    path.join(dir, 'src/app.js'),
    "const app = require('express')();\napp.get('/search', (req, res) => res.json(req.query.sort));\n" +
      "app.get('/logs', (req, res) => res.json([]));\napp.get('/open', (req, res) => res.json([]));\n"
  );
  const drift = cli(args, dir);
  assert.equal(drift.status, 1, drift.stdout + drift.stderr);
  assert.match(drift.stdout, /GET {5}\/search: in the code only: sort/);
});
