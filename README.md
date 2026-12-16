# openapi-drift

[![npm](https://img.shields.io/npm/v/openapi-drift)](https://www.npmjs.com/package/openapi-drift)
[![CI](https://github.com/vannt-dev/openapi-drift/actions/workflows/ci.yml/badge.svg)](https://github.com/vannt-dev/openapi-drift/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Official vannt-dev build](https://vannt-dev.github.io/badges/official.svg)](https://vannt-dev.github.io/official.html)

Tiếng Việt: [README.vi.md](README.vi.md)

Checks an OpenAPI document against your source code, without running the API. `openapi-drift` reads the routes your **NestJS**, **Express**, **Fastify**, **Hono**, **Next.js** or **Spring** code declares straight from the source files, compares them with the document, and reports the drift in both directions:

- routes the code serves that the document does not describe,
- operations the document describes that no route serves,
- and, as notes, path parameters named differently (`{id}` in the document, `:orderId` in the code), query parameters a handler reads that the document does not describe (or the other way round), and statuses the code answers with that the document does not describe.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="https://raw.githubusercontent.com/vannt-dev/openapi-drift/main/docs/diagrams/overview-dark.svg">
  <img alt="openapi-drift reads the operations of the OpenAPI document and the routes of the NestJS, Express, Fastify, Hono, Next.js or Spring source, compares them both ways, applies the ignore patterns and baseline, and writes a report, a SARIF log, GitHub annotations and an exit code that fails CI on drift." src="https://raw.githubusercontent.com/vannt-dev/openapi-drift/main/docs/diagrams/overview-light.svg">
</picture>

Everything built on the document (generated tests, client SDKs, mocks, reviewers) is only as good as the document. Run this in CI, or as a GitHub Action on the pull request, and a pull request can no longer change the API without changing the document.

Not to be confused with SmartBear's Drift (Swagger Contract Testing), which sends requests to an API and validates the responses against the document: `openapi-drift` never calls the API, it reads the routes from the code.

```
$ openapi-drift check --spec openapi.yaml --source src --prefix /api
openapi.yaml: 9 operations under /api
src: 12 routes under /api

In the code, not in the document (5):
  GET     /api/health (src/health.controller.ts:5)
  HEAD    /api/health (src/health.controller.ts:10)
  GET     /api/legacy/ping (src/health.controller.ts:18)
  DELETE  /api/users/{id} (src/users/users.controller.ts:27) — the path exists with GET, PATCH
  GET     /api/v0/ping (src/health.controller.ts:18)

In the document, not in the code (2):
  POST    /api/orders (createOrder) — the path exists with GET
  GET     /api/users/{id}/avatar (getAvatar)

Path parameters named differently (1, not a failure):
  GET     /api/orders/{id}/items: document {id}, code {orderId} (src/orders/orders.controller.ts:10)

7 drifts.
```

No AI, no network, no build of your project: the routes are read from the source text, so it runs in a second on any CI runner.

## Install

```bash
npm install -g openapi-drift      # or: npx openapi-drift check ...
```

Node.js 22.18 or newer.

## Use

```bash
openapi-drift check --spec openapi.yaml --source src            # exit 1 on drift
openapi-drift check --spec openapi.yaml --source src --prefix /api --fail-on spec --format markdown --output drift.md
openapi-drift routes --source src                                # just list what the code declares
openapi-drift lint --spec openapi.yaml                           # problems of the document itself
openapi-drift check --spec openapi.yaml --source src --ignore /health --ignore 'GET /internal/**'
openapi-drift check --spec openapi.yaml --source src --baseline openapi-drift.json   # fail on new drift only
openapi-drift check --spec openapi.yaml --source src --format sarif --output drift.sarif   # for code scanning
openapi-drift check --spec openapi.yaml --source src --min-coverage 90   # fail below 90% of operations served
openapi-drift check --spec openapi.yaml --source src --min-documented 95   # fail below 95% of routes documented
```

| Option                   | Meaning                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| ------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--spec <file>`          | The OpenAPI 3.x or Swagger 2.0 document, YAML or JSON. A document split into files (`$ref: ./paths/users.yaml`) is read through them; a reference may also be an absolute path (`C:\specs\users.yaml` on Windows) or a `file:` URL (`file:///C:/specs/users.yaml`), while other URLs are not fetched.                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `--source <dir>`         | The backend source tree (default `.`). `node_modules`, `dist`, `build`, tests and `.d.ts` files are skipped.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `--framework`            | `nestjs`, `express`, `fastify`, `hono`, `spring`, `nextjs` or `auto` (default): NestJS when a `.ts` file declares `@Controller`, Fastify, Hono or Express when a source file imports it (in that order), Next.js when `package.json` depends on `next` and the project has a route handler or an API route, Spring when a Java or Kotlin file has a controller.                                                                                                                                                                                                                                                                                                                                                        |
| `--prefix <path>`        | A prefix the code adds to every route and the source does not show: an Express mount built dynamically, a NestJS prefix that comes from the configuration. NestJS does not need it otherwise (see below). Given, it replaces what the code says; `/` means no prefix at all. The document's own base path (`servers[0].url`, or `basePath` in Swagger 2.0; `host` and `schemes` are not part of a route) is read by itself, with each server variable replaced by its `default`: `https://api.example.com/{version}` with `version: {default: v1}` is `/v1`. A variable with no default (OpenAPI requires one) is named on stderr and kept as written, so it matches only a route with a path parameter in that place. |
| `--format`               | `text` (default), `markdown`, `json`, `sarif` (a SARIF 2.1.0 log for code scanning) or `github` (workflow commands that annotate the lines on GitHub); see [SARIF and annotations](#sarif-and-annotations).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `--output <file>`        | Also write the report to a file.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `--fail-on`              | `any` (default): drift in either direction fails; `spec`: only routes the document lacks; `code`: only operations the code lacks; `none`: report only.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `--ignore <pattern>`     | Leave out the drift on a path: `/health`, `'GET /internal/**'`. May be given more than once.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `--ignore-file <file>`   | Ignore patterns from a file, one a line; `#` starts a comment.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `--baseline <file>`      | Drift that is known and accepted: it is reported and does not fail the run.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `--update-baseline`      | Write the drift of this run to the `--baseline` file and exit `0`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `--strict`               | Query parameters and status codes that differ are always reported; with this they fail the run as well.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `--coverage`             | Report how much of the document the code serves: the share of its operations that have a handler, and of the status codes they describe that the handlers answer; and the other way round, the share of the code's routes that the document describes (see [Coverage](#coverage)).                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `--min-coverage <pct>`   | Exit `1` when less than this percent of the document's operations have a handler (`80` or `80%`), whatever `--fail-on` says. Implies `--coverage`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `--min-documented <pct>` | Exit `1` when less than this percent of the code's routes are in the document (`80` or `80%`), whatever `--fail-on` says. Implies `--coverage`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |

Exit codes: `0` no drift, `1` drift (or coverage below `--min-coverage` or `--min-documented`), `2` bad usage or a document with problems (`lint` lists them first).

### Routes left out on purpose, and drift you already have

Two things keep a first run in CI from being all red.

**Ignore patterns** are for what is not meant to be in the document: health probes, metrics, internal routes. A pattern is a path, optionally after a method; `*` stands for one segment (or a part of one), `**` for any number of segments. It is matched against the path as the report prints it, prefix included, with parameter names and case ignored, and it leaves out drift in both directions.

```
# .openapi-drift-ignore, passed with --ignore-file
/api/health            # every method
GET /api/internal/**   # GET only, at any depth
/api/v*/ping
```

**A baseline** is for drift that exists today and will be fixed later. Record it once and commit the file:

```bash
openapi-drift check --spec openapi.yaml --source src --baseline openapi-drift.json --update-baseline
```

Later runs with `--baseline openapi-drift.json` list that drift under "Accepted by the baseline" and fail only on drift that is not in the file. When an entry no longer drifts, the report names it under "No longer drifting", so the file can lose it (run `--update-baseline` again). Ignore patterns are applied before a baseline is written, so the file holds only drift that is meant to be fixed.

### What is read

**NestJS**: `@Controller('users')`, `@Controller({ path: 'users' })`, `@Controller(['a', 'b'])`, with `@Get`, `@Post`, `@Put`, `@Patch`, `@Delete`, `@Head`, `@Options`, `@All`, the other methods (`@QueryMethod` for QUERY, `@Search`, `@Copy`, `@Move` and the other WebDAV ones, when imported from `@nestjs/common`: other packages have a `@Lock` or a `@Copy` too) and their path arguments, in `.ts` and `.js` files. `:id` becomes `{id}`.

What a NestJS application sets for all of its routes is read from the code too, and the report says where it was found:

- the global prefix, `app.setGlobalPrefix('api')`, also from a constant of the same file (`const globalPrefix = 'api'`), with the routes it leaves out (`{ exclude: ['health', { path: 'metrics', method: RequestMethod.GET }] }`);
- URI versioning, `app.enableVersioning({ type: VersioningType.URI })` with its `prefix` and `defaultVersion`, and the versions of `@Controller({ version: '1' })` and `@Version('2')`, lists and `VERSION_NEUTRAL` included. A version in a header or a media type is not in the path and changes nothing.

```
$ openapi-drift check --spec openapi.yaml --source src
openapi.yaml: 12 operations
src: 12 routes under /api
  read from the code: global prefix /api (src/main.ts:9, 2 routes left out of it); versions in the path as v<version>, 1 by default (src/main.ts:12)
```

A value the source does not show as text (`app.setGlobalPrefix(config.get(...))`) is not guessed: a line on stderr names the place, and `--prefix` gives the value. The same when one source tree holds several applications with different settings. A `--prefix` that is given turns the reading off, so a command line written for an earlier version keeps its meaning. Paths added by `RouterModule` are not read.

**Express**: `app.get('/x', ...)` and the other verbs, `router.get(...)`, `app.route('/x').get(...).post(...)`, `app.all(...)`, the other methods Node.js serves (`app.query('/search', ...)`, `router.copy(...)`, `app.purge(...)`; on an app made by `express()` or a `Router()` only, so `pool.query('SELECT 1')` is not a route), with routers mounted by `app.use('/prefix', router)` in the same file or imported from another file (`import users from './users.js'`, `const users = require('./users')`). A route whose path is not a string literal is skipped; a router that is never mounted keeps its own paths. Comments are ignored.

**Fastify**: `fastify.get('/x', ...)` and the other verbs, and `fastify.route({ method, url })` with any method (`QUERY`, or one added with `addHttpMethod`), each under the prefixes of the plugins it sits in. A plugin is what `register` is given: a function written in the call, a function of the same file, or an import (`register(usersRoutes, { prefix: '/users' })`, `register(require('./users'), ...)`, `register(import('./users.js'), ...)`). A plugin registered inside a plugin carries both prefixes, and one nobody registers keeps its own paths. Fastify answers `HEAD` wherever there is a `GET`: a document that describes those operations is right, and one that does not is right too. Routes that `@fastify/autoload` makes from the names of folders are not read.

**Hono**: `app.get('/x', ...)` and the other verbs, `app.all(...)`, `app.on('GET', '/x', ...)` and `app.on(['PUT', 'DELETE'], ['/a', '/b'], ...)` with any method (`app.on('QUERY', ...)`), chains (`app.get('/x', a).post(b)`, `new Hono().get(...).post(...)`), under the base paths of `basePath('/api')` (on `new Hono()` or on another app) and the prefixes of `app.route('/users', users)`, the other app in the same file or imported from another (`import users from './users'`, `import { users } from './users'`, `require`). An app grouped inside a grouped app carries both prefixes, and one nobody groups keeps its own paths. `:id{[0-9]+}` and `:id?` are `{id}`, `*` is `{wildcard}`. Middleware (`app.use`) is not a route. Only files that import `hono` are read, so the Express routes of a project moving to Hono are not taken for its own. Hono answers `HEAD` wherever there is a `GET`, as Fastify does. A path kept in a constant and `app.mount()` of another framework's app are not guessed: a line on stderr names the place.

**Next.js**: the route handlers of the App Router (`app/**/route.ts`, `.js`, `.tsx` or `.jsx`) and the API routes of the Pages Router (`pages/api/**`), in `app` and `pages` at the root of the project or under `src`. The URL is the folder path: `[id]` is `{id}`, `[...slug]` (catch-all) and `[[...slug]]` (optional catch-all, also served without the segment) are `{slug}`, and a line on stderr says each catch-all is one, since `{slug}` stands for one or more segments there. Route groups `(group)` are left out of the path; private folders `_x`, parallel route slots `@slot` and intercepting routes `(.)x` are not read, and `%5F` is an underscore. A route handler serves the methods it exports, as `export async function GET`, `export const POST = ...`, `export { handler as GET }`, `export { GET } from './x'` or `export const { GET, POST } = handlers` (Auth.js); Next.js answers `HEAD` for a `GET` and `OPTIONS` by itself, as Fastify does for `HEAD`. A Pages Router API route is a default export that may answer any method, so it stands for the seven usual methods as `app.all` does: a handler the document describes with `GET` only shows the six others as undocumented. The `basePath` of `next.config.js` (`.mjs`, `.ts`) is applied when it is written as text and the report says where; one that is not (`process.env.BASE_PATH`) is said on stderr, and `--prefix` gives the value. `export * from` in a route handler is not followed: a line on stderr names the place.

**Spring** (Java and Kotlin): `@GetMapping("/x")`, `@PostMapping`, `@PutMapping`, `@PatchMapping`, `@DeleteMapping` and `@RequestMapping(path, method)` on the methods of a `@RestController` or `@Controller`, under the class's own `@RequestMapping`; several paths yield each route once per path, and `{id:\\d+}` is `{id}`. The context path is read from `application.properties` or `application.yml` (`server.servlet.context-path`) and the report says where; the settings of a profile and of the tests are not the application's. Test sources (`src/test`) are not read, and an interface with the same annotations (a Feign client, a generated API interface) is not a controller. A path kept in a constant is not guessed: the route is left out and a line on stderr names the place.

**OpenAPI 3.2 methods**: the `query` operation of a path item and those under `additionalOperations` (`COPY`, `PURGE`, ...) are operations like the others, compared with the routes of the same method and reported with it (`QUERY /search`). A route with such a method that the document does not describe is drift, as for any other method, and ignore patterns and baselines name these methods too (`PURGE /cache`). `lint` names an `additionalOperations` key that is not a method name, or that names a method with a field of its own (`POST`, `QUERY`). `app.all()` and `@All()` stand for the seven usual methods, not for `QUERY` or the others: an operation of those on the same path is reported until a route names its method. An `in: querystring` parameter, which describes the whole query string as one value, gives the query parameters of the operation: the fields of its `application/x-www-form-urlencoded` schema (`$ref` and `allOf` followed). When the names cannot all be listed (another media type, a schema without fields, `additionalProperties`), any name the code reads counts as described, so `--strict` does not fail on it.

Paths are compared with parameter names and case ignored, so `/users/{id}` and `/Users/:userId` are the same path; the different names are reported as a note, not a failure.

### Beyond the path

For an operation both sides know, two more things are compared, from what the source shows of its handler:

```
Query parameters that differ (1, not a failure):
  GET     /users: in the code only: sort; in the document only: limit (src/users.controller.ts:3)

Status codes that differ (1, not a failure):
  POST    /users: the code answers 201; the document describes 200, 400 (src/users.controller.ts:6)
```

- **NestJS, query parameters**: the names of `@Query('page')` in the handler's signature. When every `@Query` has a name the list is whole, so a parameter the document describes and the handler does not read is reported too. `@Query() dto` and `@Req()` say nothing by name, and nothing is compared.
- **NestJS, status**: `@HttpCode(204)` or `@HttpCode(HttpStatus.NO_CONTENT)`, otherwise what NestJS answers by itself: 201 to a `@Post`, 200 to the rest. A handler that takes the response (`@Res()` without `passthrough`) or redirects is left alone.
- **Express**: what a handler written in place is seen to do, `req.query.page`, `req.query['page']`, `const { page } = req.query`, `res.status(201)`, `res.sendStatus(204)`. This is only what was seen where it was written as text: a handler may read more through a helper, so only parameters and statuses the document lacks are reported, never the other way round. A handler that lives elsewhere (`app.get('/x', listUsers)`) says nothing.
- **Fastify**: the same, with `request.query.page` and `reply.code(201)`.
- **Hono**: the same, with `c.req.query('page')`, `c.req.queries('tag')`, `const { page } = c.req.query()`, `c.status(201)` and a status given to the answer (`c.json(body, 201)`, `c.body(null, 204)`).
- **Spring, query parameters**: `@RequestParam`, by `name`, `value` or the name of the parameter. The list is whole when every parameter of the handler says where it comes from (`@PathVariable`, `@RequestBody`, ...); an object the query is bound to, a `Pageable` or the request itself leaves it unknown.
- **Spring, status**: `@ResponseStatus(HttpStatus.CREATED)`, otherwise 200. A handler that returns a `ResponseEntity` builds its own: the statuses its body is seen to build (`ResponseEntity.status(HttpStatus.CREATED)`, `.ok()`, `.notFound()`, `.noContent()`) are compared, and only what the document lacks is reported.
- **Next.js**: nothing yet; route handlers and API routes are compared by method and path only.

A status is described when the document has it by number, by range (`2XX`) or under `default`. These differences are notes: the exit code stays `0` unless `--strict` is given. Ignore patterns leave them out like the rest; a baseline does not hold them. `openapi-drift routes` shows what was read of each handler (`?page&sort -> 200`).

### Coverage

`--coverage` adds two lines to the report: how much of the document the code serves, and how much of the code the document describes:

```
$ openapi-drift check --spec openapi.yaml --source src --coverage
openapi.yaml: 10 operations under /api
src: 9 routes under /api
  read from the code: global prefix /api (src/main.ts:6)
Coverage: 7 of 10 operations have a handler (70%); status codes: 7 of 7 described are answered (100%) by the 7 handlers that show their statuses
Documented: 7 of 9 routes in the code are in the document (77.7%)
```

- **Operations**: the operations of the document that a route of the code serves, over all of them. Operations the ignore patterns name are left out of both counts; drift a baseline accepts still counts as not served.
- **Status codes**: over the handlers that show the statuses they answer with (see [Beyond the path](#beyond-the-path)), the response codes the document describes for those operations that a handler is seen to answer. `2XX` is answered by any status of that range; `default` is not a status of its own and is not counted. What a handler is seen to answer is often only part of it (NestJS shows the status of a successful answer), so read this share as a lower bound. It is left out when no handler shows a status.
- **Documented**: the routes written in the code that the document describes, over all of them, matched as the drift is: each method and path counts once, and what the framework serves by itself (a `HEAD` for a `GET`) is not counted. Routes the ignore patterns name are left out of both counts.

Each share is rounded down to one decimal. `--min-coverage 80` fails the run (exit `1`) when less than 80% of the operations have a handler, and `--min-documented 80` when less than 80% of the code's routes are in the document, each with a last line that says so, even under `--fail-on none`; the status-code share is reported and never fails the run. The JSON report has the numbers under `coverage` (with `min` and `met` when `--min-coverage` is given) and the routes under `coverage.routes` (`found`, `documented`, `percent`, with `min` and `met` when `--min-documented` is given); the Markdown report, the Action's job summary, has both lines under its heading.

## GitHub Action

```yaml
# .github/workflows/openapi-drift.yml
name: OpenAPI drift
on: [pull_request]
jobs:
  drift:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: vannt-dev/openapi-drift@v0
        with:
          spec: openapi.yaml
          source: src
          prefix: /api # optional; a NestJS global prefix is read from the code
          fail-on: any # or spec, code, none
          ignore: | # optional, one pattern a line
            /api/health
            GET /api/internal/**
          baseline: openapi-drift.json # optional
          strict: 'true' # optional: query and status differences fail the job
```

The Markdown report goes to the job summary and to `openapi-drift.md` (the `report` input), and the `drifts` output carries the count, so a later step can post it as a pull request comment. Each drift is also an annotation on its line: the route in the code, or the operation in the document.

| Input            | Default            | Meaning                                                                                                  |
| ---------------- | ------------------ | -------------------------------------------------------------------------------------------------------- |
| `spec`           | (required)         | The OpenAPI 3.x or Swagger 2.0 document, YAML or JSON.                                                   |
| `source`         | `.`                | The backend source tree.                                                                                 |
| `framework`      | `auto`             | `nestjs`, `express`, `fastify`, `hono`, `spring`, `nextjs` or `auto`.                                    |
| `prefix`         | `''`               | As `--prefix`.                                                                                           |
| `fail-on`        | `any`              | `any`, `spec`, `code` or `none`, as `--fail-on`.                                                         |
| `ignore`         | `''`               | Ignore patterns, one a line.                                                                             |
| `ignore-file`    | `''`               | A file of ignore patterns.                                                                               |
| `baseline`       | `''`               | A baseline file; the drift it lists is reported and does not fail the job.                               |
| `strict`         | `'false'`          | `'true'`: query parameters and status codes that differ fail the job.                                    |
| `coverage`       | `'false'`          | `'true'`: the report says how much of the document the code serves, as `--coverage`.                     |
| `min-coverage`   | `''`               | A percentage: the job fails when fewer of the document's operations have a handler, as `--min-coverage`. |
| `min-documented` | `''`               | A percentage: the job fails when fewer of the code's routes are in the document, as `--min-documented`.  |
| `report`         | `openapi-drift.md` | Where to write the Markdown report; it is also added to the job summary.                                 |
| `annotations`    | `'true'`           | Each drift as an error, warning or notice on its line of the pull request. `'false'` leaves them out.    |
| `sarif`          | `''`               | Where to write a SARIF 2.1.0 log, for `github/codeql-action/upload-sarif`. Empty writes none.            |

Outputs: `drifts` (the count), `coverage` (the percentage of operations with a handler, when `coverage` or `min-coverage` asks for it), `documented` (the percentage of the code's routes in the document, when `coverage` or a threshold asks for it), `report` (the Markdown file) and `sarif` (the SARIF file, when asked for).

To see the drift under the repository's **Security → Code scanning** as well, with alerts that stay open until the drift is fixed, write a SARIF log and upload it. Code scanning needs the `security-events: write` permission and is free for public repositories; private ones need GitHub Code Security.

```yaml
jobs:
  drift:
    runs-on: ubuntu-latest
    permissions:
      contents: read
      security-events: write
    steps:
      - uses: actions/checkout@v4
      - uses: vannt-dev/openapi-drift@v0
        id: drift
        with:
          spec: openapi.yaml
          source: src
          sarif: openapi-drift.sarif
      - uses: github/codeql-action/upload-sarif@v4
        if: always() && steps.drift.outputs.sarif != ''
        with:
          sarif_file: ${{ steps.drift.outputs.sarif }}
          category: openapi-drift
```

`if: always()` uploads the log when the drift fails the job, which is when it matters.

### SARIF and annotations

`--format sarif` writes one result per finding, and `--format github` one workflow command (`::error file=src/users.ts,line=12::...`) per finding, which GitHub turns into an annotation when a workflow step prints it. A finding in the code points at the route's file and line; an operation the code lacks points at the document, at the line of its `get:`/`post:` key.

| Rule                  | Finding                                                                 |
| --------------------- | ----------------------------------------------------------------------- |
| `missing-in-spec`     | A route of the code that the document does not describe.                |
| `missing-in-code`     | An operation of the document that no route serves.                      |
| `path-param-mismatch` | Path parameters named differently.                                      |
| `query-mismatch`      | Query parameters that differ (see [Beyond the path](#beyond-the-path)). |
| `status-mismatch`     | A status the code answers and the document does not describe.           |

The level follows the exit code: `error` for what fails the run under `--fail-on` and `--strict`, `warning` for route drift that `--fail-on` lets pass, `note` for the rest. Drift a baseline accepts is in the SARIF log as a suppressed note and is not annotated; ignored drift is in neither. GitHub shows at most 10 error and 10 warning annotations a step and 50 a job; the SARIF log and the job summary hold all of it.

## As a library

```ts
import { loadSpec, extractRoutes, compare, markdownReport } from 'openapi-drift';

const doc = loadSpec('openapi.yaml');
// `prefix` is the one given, or the one read from a NestJS application; `app` says where it was read
const { routes, prefix, app } = extractRoutes('src', { framework: 'auto' });
const result = compare(doc, routes, { prefix });
console.log(markdownReport(result, { spec: 'openapi.yaml', source: 'src', root: process.cwd(), app }));
```

Types are included.

## Related

- [openapi-postman-test-generator](https://github.com/vannt-dev/openapi-postman-test-generator) generates Postman collections and API tests from the document that `openapi-drift` keeps honest.
- [AIWS](https://github.com/vannt-dev/aiws-factory) runs the same comparison in the review phase of its requirement workflow.

## Roadmap

Comparing the document with a running server (status codes, response fields); `--fix` to propose the document changes as a patch.

## Development

```bash
npm ci
npm run check   # ESLint + type check + Prettier + tests (Node 22 type stripping runs the TypeScript tests directly)
```

## License

[MIT](LICENSE) © Van Nguyen
