import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import { extractNext } from '../src/extract/nextjs.ts';
import { detectFramework, extractRoutes } from '../src/extract/index.ts';
import { compare, coverage } from '../src/compare.ts';
import type { OpenApiDocument, Route } from '../src/types.ts';
import { cli, fixture, tempDir } from './helpers.ts';

const keys = (routes: { method: string; path: string }[]): string[] => routes.map((r) => `${r.method.toUpperCase()} ${r.path}`).sort();
const written = (routes: Route[]): string[] => keys(routes.filter((r) => !r.implicit));
const implicit = (routes: Route[]): string[] => keys(routes.filter((r) => r.implicit));
const ANY = ['DELETE', 'GET', 'HEAD', 'OPTIONS', 'PATCH', 'POST', 'PUT'];

function tree(files: Record<string, string>): string {
  const dir = tempDir();
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), text);
  }
  return dir;
}

const NEXT_PACKAGE = JSON.stringify({ private: true, dependencies: { next: '*' } });
const GET = 'export async function GET() {\n  return Response.json({});\n}\n';

test('Next.js: App Router route handlers and Pages Router API routes, under basePath', () => {
  const found = extractNext(fixture('nextjs'));
  assert.deepEqual(
    written(found.routes),
    [
      'DELETE /shop/api/users/{id}',
      'GET /shop/api/auth/{nextauth}',
      'GET /shop/api/docs/{slug}',
      'GET /shop/api/files',
      'GET /shop/api/files/{path}',
      'GET /shop/api/health',
      'GET /shop/api/stats',
      'GET /shop/api/users',
      'GET /shop/api/users/{id}',
      'HEAD /shop/api/health',
      'POST /shop/api/auth/{nextauth}',
      'POST /shop/api/build',
      'POST /shop/api/users',
      // a Pages Router handler answers any method
      ...ANY.map((m) => `${m} /shop/api/legacy`),
      ...ANY.map((m) => `${m} /shop/api/orders/{orderId}`),
    ].sort()
  );

  // where each method is exported
  const post = found.routes.find((r) => r.method === 'post' && r.path === '/shop/api/users');
  assert.ok(post?.file.endsWith(path.join('api', 'users', 'route.ts')));
  assert.equal(post?.line, 9);
  const remove = found.routes.find((r) => r.method === 'delete' && r.path === '/shop/api/users/{id}');
  assert.equal(remove?.line, 14);
  const legacy = found.routes.find((r) => r.method === 'get' && r.path === '/shop/api/legacy');
  assert.equal(legacy?.line, 3);

  // Next.js answers HEAD for a GET and OPTIONS for every route handler by itself
  const served = implicit(found.routes);
  assert.ok(served.includes('HEAD /shop/api/users'));
  assert.ok(served.includes('OPTIONS /shop/api/users'));
  assert.ok(served.includes('OPTIONS /shop/api/build'));
  assert.ok(!served.includes('HEAD /shop/api/build'));
  assert.ok(!served.includes('HEAD /shop/api/health'));
  assert.ok(!served.some((k) => k.includes('legacy') || k.includes('orders')));

  // private folders, parallel route slots and intercepting routes are not API routes; a page is not a route
  const all = keys(found.routes).join('\n');
  assert.doesNotMatch(all, /_lib|lib\/db|@modal|peek|photos|\(admin\)/);
  assert.ok(!found.routes.some((r) => r.path === '/shop'));

  // basePath from next.config.mjs
  assert.equal(found.prefix, '/shop');
  assert.equal(found.app?.prefix?.value, '/shop');
  assert.ok(found.app?.prefix?.file.endsWith('next.config.mjs'));
  assert.equal(found.app?.prefix?.line, 4);

  // catch-all segments are said, with the place
  const notes = found.app?.notes ?? [];
  assert.equal(notes.length, 3);
  const docs = notes.find((n) => n.message.includes('[...slug]'));
  assert.ok(docs?.file.endsWith(path.join('[...slug]', 'route.ts')));
  assert.match(docs?.message ?? '', /catch-all.*\{slug\}/);
  const files = notes.find((n) => n.message.includes('[[...path]]'));
  assert.match(files?.message ?? '', /optional catch-all/);
});

test('Next.js: a given prefix replaces basePath', () => {
  const given = extractNext(fixture('nextjs'), { prefix: '/gw' });
  assert.equal(given.prefix, '/gw');
  assert.equal(given.app?.prefix, undefined);
  assert.ok(keys(given.routes).includes('GET /gw/api/users'));
  assert.ok(keys(extractNext(fixture('nextjs'), { prefix: '/' }).routes).includes('GET /api/users'));
});

test('Next.js: segments, groups and folders the URL does not have', () => {
  const dir = tree({
    'package.json': NEXT_PACKAGE,
    'src/app/route.ts': GET,
    'src/app/(shop)/(v1)/items/[itemId]/reviews/[reviewId]/route.ts': 'export const PATCH = async () => new Response();\n',
    'src/app/api/out/route.ts': GET,
    'src/app/api/%5Finternal/route.ts': GET,
    'src/app/api/_hidden/x/route.ts': GET,
    'src/app/@team/route.ts': GET,
    'src/app/feed/(..)photo/route.ts': GET,
    'src/app/feed/(...)photo/route.ts': GET,
    'src/app/feed/(..)(..)photo/route.ts': GET,
    'src/app/api/odd/route.tsx': 'export const revalidate = 60;\nexport { GET, POST } from "./handlers";\nexport const dynamic = "auto";\n',
    'src/app/api/typed/route.jsx':
      'export let PUT = function () {};\nexport const OPTIONS: Handler = () => {};\nexport function TRACE() {}\n',
    'src/pages/api/named.js': 'function h() {}\nexport { h as default };\n',
    'src/pages/api/index.ts': 'export default async function handler() {}\n',
    'src/pages/api/v2/[[...all]].ts': 'const h = () => {};\nexport default h;\n',
  });
  const found = extractNext(dir);
  assert.deepEqual(
    written(found.routes),
    [
      'GET /',
      'GET /api/_internal',
      'GET /api/odd',
      'GET /api/out',
      'OPTIONS /api/typed',
      'PATCH /items/{itemId}/reviews/{reviewId}',
      'POST /api/odd',
      'PUT /api/typed',
      ...ANY.map((m) => `${m} /api`),
      ...ANY.map((m) => `${m} /api/named`),
      ...ANY.map((m) => `${m} /api/v2`),
      ...ANY.map((m) => `${m} /api/v2/{all}`),
    ].sort()
  );
  // OPTIONS exported: not served by Next.js on its own
  assert.ok(!implicit(found.routes).includes('OPTIONS /api/typed'));
  assert.equal(found.prefix, '');
});

test('Next.js: App Router folders win over src, a basePath not written as text is said', () => {
  const dir = tree({
    'package.json': NEXT_PACKAGE,
    'next.config.js': 'module.exports = {\n  basePath: process.env.BASE_PATH,\n};\n',
    'app/api/a/route.ts': GET,
    'src/app/api/b/route.ts': GET,
  });
  const found = extractNext(dir);
  assert.deepEqual(written(found.routes), ['GET /api/a']);
  assert.equal(found.app?.prefix, undefined);
  assert.equal(found.app?.notes.length, 1);
  assert.ok(found.app?.notes[0]?.file.endsWith('next.config.js'));
  assert.equal(found.app?.notes[0]?.line, 2);
  assert.match(found.app?.notes[0]?.message ?? '', /basePath.*not written as text.*--prefix/);

  // a basePath given by name, its value elsewhere
  const named = tree({
    'package.json': NEXT_PACKAGE,
    'next.config.js': "const basePath = '/x';\n\nmodule.exports = {\n  basePath,\n};\n",
    'app/api/a/route.ts': GET,
  });
  const byName = extractNext(named);
  assert.deepEqual(written(byName.routes), ['GET /api/a']);
  assert.equal(byName.app?.notes[0]?.line, 4);
  assert.match(byName.app?.notes[0]?.message ?? '', /basePath.*--prefix/);

  // a TypeScript config, and --source pointed at src
  const ts = tree({
    'package.json': NEXT_PACKAGE,
    'next.config.ts':
      'import type { NextConfig } from \'next\';\n\nconst config: NextConfig = { basePath: "/docs" };\nexport default config;\n',
    'src/app/api/b/route.ts': GET,
  });
  assert.deepEqual(written(extractNext(ts).routes), ['GET /docs/api/b']);
  assert.equal(detectFramework(path.join(ts, 'src')), 'nextjs');
  assert.deepEqual(written(extractNext(path.join(ts, 'src')).routes), ['GET /docs/api/b']);
});

test('Next.js: detected from package.json when route files are there, without changing what other trees detect as', () => {
  assert.equal(detectFramework(fixture('nextjs')), 'nextjs');
  assert.equal(extractRoutes(fixture('nextjs')).framework, 'nextjs');
  assert.equal(
    detectFramework(
      tree({ 'package.json': JSON.stringify({ devDependencies: { next: '^16.0.0' } }), 'pages/api/x.js': 'export default () => {};\n' })
    ),
    'nextjs'
  );
  // next without a route file: as before
  assert.equal(detectFramework(tree({ 'package.json': NEXT_PACKAGE, 'app/page.tsx': 'export default () => null;\n' })), 'express');
  // route files without next in package.json: as before
  assert.equal(detectFramework(tree({ 'app/api/x/route.ts': GET })), 'express');
  // a Next.js app beside an API of another framework: the API, as before
  const mixed = { 'package.json': NEXT_PACKAGE, 'app/api/x/route.ts': GET };
  assert.equal(detectFramework(tree({ ...mixed, 'server/app.js': "const express = require('express');\n" })), 'express');
  assert.equal(detectFramework(tree({ ...mixed, 'api/[[...route]]/route.ts': "import { Hono } from 'hono';\n" })), 'hono');
  assert.equal(detectFramework(tree({ ...mixed, 'api/cats.controller.ts': "@Controller('cats')\nexport class C {}\n" })), 'nestjs');

  // forced, whatever package.json says
  const plain = tree({ 'app/api/x/route.ts': GET });
  const forced = extractRoutes(plain, { framework: 'nextjs' });
  assert.equal(forced.framework, 'nextjs');
  assert.deepEqual(written(forced.routes), ['GET /api/x']);
});

test('Next.js: compared with a document, documented, undocumented and missing routes', () => {
  const doc = YAML.parse(fs.readFileSync(fixture('nextjs', 'openapi.yaml'), 'utf8')) as OpenApiDocument;
  const found = extractNext(fixture('nextjs'));
  const result = compare(doc, found.routes, { prefix: found.prefix });
  assert.deepEqual(keys(result.missingInCode), ['GET /shop/api/users/{id}/avatar']);
  assert.deepEqual(
    keys(result.missingInSpec),
    [
      'GET /shop/api/auth/{nextauth}',
      'GET /shop/api/files',
      'GET /shop/api/files/{path}',
      'POST /shop/api/auth/{nextauth}',
      'POST /shop/api/build',
      ...ANY.map((m) => `${m} /shop/api/legacy`),
      ...ANY.map((m) => `${m} /shop/api/orders/{orderId}`),
    ].sort()
  );
  assert.deepEqual(result.paramMismatch, []);
  // documented: GET and POST /api/users, GET and DELETE /api/users/{id}, the catch-all, the group, GET and HEAD health
  const c = coverage(doc, found.routes);
  assert.deepEqual(c.routes, { found: 27, documented: 8, percent: 29.6 });
  assert.deepEqual(c.operations, { documented: 9, handled: 8, percent: 88.8 });
});

test('Next.js: the CLI reads the project and says what it read', () => {
  const cwd = fixture('nextjs');
  const r = cli(['check', '--spec', 'openapi.yaml', '--source', '.'], cwd);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /In the document, not in the code \(1\):\n {2}GET {5}\/shop\/api\/users\/\{id\}\/avatar \(getAvatar\)/);
  assert.match(r.stdout, /POST {4}\/shop\/api\/build \(app\/api\/build\/route\.ts:1\)/);
  assert.match(r.stderr, /openapi-drift: app\/api\/docs\/\[\.\.\.slug\]\/route\.ts:1: .*catch-all/);

  const listed = cli(['routes', '--source', '.'], cwd);
  assert.equal(listed.status, 0, listed.stderr);
  assert.match(listed.stdout, /\.: 27 routes \(nextjs\)/);
  assert.match(listed.stdout, /read from the code: global prefix \/shop \(next\.config\.mjs:4\)/);
  assert.match(listed.stdout, /GET {5}\/shop\/api\/stats {2}app\/\(admin\)\/api\/stats\/route\.ts:1/);

  const forced = cli(['routes', '--source', '.', '--framework', 'nextjs'], cwd);
  assert.match(forced.stdout, /\(nextjs\)/);
});
