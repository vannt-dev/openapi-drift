import { basePath, operations, normalizePath, pathParams, joinPath } from './openapi.ts';
import { parseIgnore } from './filter.ts';
import type {
  Coverage,
  DriftResult,
  FailOn,
  MissingInCode,
  MissingInSpec,
  OpenApiDocument,
  ParamMismatch,
  QueryMismatch,
  Route,
  StatusMismatch,
} from './types.ts';

/**
 * The drift between an OpenAPI document and the routes found in the code:
 *
 *   missingInSpec   routes the code serves that the document does not describe
 *   missingInCode   operations the document describes that no route serves
 *   paramMismatch   same operation, but the path parameters are named differently
 *   queryMismatch   same operation, but the query parameters the handler reads are not the ones described
 *   statusMismatch  same operation, but the code answers with a status the document does not describe
 *
 * The last two compare only what the source shows of a handler; where it shows nothing, nothing is said.
 *
 * The document's paths are read under its base path (`servers[0].url` with the defaults of its variables, or `basePath` in
 * Swagger 2.0), the code's routes under `prefix`; paths are compared with parameter names and case ignored.
 */
export function compare(doc: OpenApiDocument, routes: Route[], { prefix = '' }: { prefix?: string } = {}): DriftResult {
  const { base, specOps, specByKey, written, writtenByKey, codeByKey } = match(doc, routes);

  const missingInSpec: MissingInSpec[] = [];
  const seen = new Set<string>();
  for (const r of written) {
    if (specByKey.has(r.key) || seen.has(r.key)) continue;
    seen.add(r.key);
    missingInSpec.push({ method: r.method, path: r.path, file: r.file, line: r.line, hint: otherMethods(specByKey, r.key) });
  }

  const missingInCode: MissingInCode[] = [];
  for (const op of specOps) {
    if (codeByKey.has(op.key)) continue;
    const entry: MissingInCode = { method: op.method, path: op.full, specPath: op.path, hint: otherMethods(writtenByKey, op.key) };
    if (op.operationId !== undefined) entry.operationId = op.operationId;
    missingInCode.push(entry);
  }

  const paramMismatch: ParamMismatch[] = [];
  for (const op of specOps) {
    const r = codeByKey.get(op.key);
    if (!r) continue;
    const a = pathParams(op.full);
    const b = pathParams(r.path);
    if (a.length === b.length && a.some((n, i) => n !== b[i])) {
      paramMismatch.push({ method: op.method, path: op.full, specParams: a, codeParams: b, file: r.file, line: r.line });
    }
  }

  const queryMismatch: QueryMismatch[] = [];
  const statusMismatch: StatusMismatch[] = [];
  for (const op of specOps) {
    const r = codeByKey.get(op.key);
    if (!r) continue;
    const at = { method: op.method, path: op.full, file: r.file, line: r.line };
    if (r.query) {
      const read = r.query.names;
      const codeOnly = op.queryOpen ? [] : read.filter((n) => !op.query.includes(n));
      const specOnly = r.query.complete ? op.query.filter((n) => !read.includes(n)) : [];
      if (codeOnly.length || specOnly.length)
        queryMismatch.push({ method: at.method, path: at.path, codeOnly, specOnly, file: at.file, line: at.line });
    }
    if (r.statuses?.length && op.responses.length) {
      const codeStatuses = r.statuses.filter((s) => !describes(op.responses, s));
      if (codeStatuses.length) {
        statusMismatch.push({ method: at.method, path: at.path, codeStatuses, specResponses: op.responses, file: at.file, line: at.line });
      }
    }
  }

  // a stable order for reports and diffs: by path, then method
  const byPath = (a: { path: string; method: string }, b: { path: string; method: string }): number =>
    normalizePath(a.path).localeCompare(normalizePath(b.path)) || a.method.localeCompare(b.method);
  missingInSpec.sort(byPath);
  missingInCode.sort(byPath);
  paramMismatch.sort(byPath);
  queryMismatch.sort(byPath);
  statusMismatch.sort(byPath);
  return {
    base,
    prefix,
    counts: { spec: specOps.length, code: writtenByKey.size },
    missingInSpec,
    missingInCode,
    paramMismatch,
    queryMismatch,
    statusMismatch,
  };
}

/** The operations of the document and the routes of the code, keyed alike (`get /api/users/{}`). */
function match(doc: OpenApiDocument, routes: Route[]) {
  const base = basePath(doc);
  const specOps = operations(doc).map((op) => {
    const full = joinPath(base, op.path);
    return { ...op, full, key: `${op.method} ${normalizePath(full)}` };
  });
  const codeRoutes = routes.map((r) => ({ ...r, key: `${r.method} ${normalizePath(r.path)}` }));

  const specByKey = new Map(specOps.map((op) => [op.key, op]));
  // What is written comes first, so that it is the one compared. What the framework serves by itself can only
  // match an operation of the document; it is never drift, and it is not counted.
  const written = codeRoutes.filter((r) => !r.implicit);
  const writtenByKey = new Map<string, (typeof codeRoutes)[number]>();
  for (const r of written) if (!writtenByKey.has(r.key)) writtenByKey.set(r.key, r);
  const codeByKey = new Map(writtenByKey);
  for (const r of codeRoutes) if (!codeByKey.has(r.key)) codeByKey.set(r.key, r);
  return { base, specOps, specByKey, written, writtenByKey, codeByKey };
}

/** A share as a percentage, rounded down to one decimal, so that what is shown never passes a threshold it misses. */
const percent = (part: number, whole: number): number => (whole ? Math.floor((part * 1000) / whole) / 10 : 100);

/**
 * How much of the document the code serves: the share of its operations that have a handler and, where handlers
 * show the statuses they answer with, the share of the documented status codes they answer. Operations the ignore
 * `patterns` name are left out of both. `default` is not a status of its own and is not counted; `2XX` is answered
 * by any status of that range.
 *
 * And the other way round, in `routes`: the share of the routes written in the code that the document describes,
 * those the ignore patterns name left out.
 *
 * A document with no operation (or no status to count), or code with no route, is wholly covered.
 */
export function coverage(doc: OpenApiDocument, routes: Route[], { ignore = [] }: { ignore?: string[] } = {}): Coverage {
  const { specOps, specByKey, writtenByKey, codeByKey } = match(doc, routes);
  const rules = ignore.map(parseIgnore);
  const named = (method: string, path: string): boolean => rules.some((rule) => rule(method, path));
  const kept = specOps.filter((op) => !named(op.method, op.full));
  const found = [...writtenByKey.values()].filter((r) => !named(r.method, r.path));
  const described = found.filter((r) => specByKey.has(r.key)).length;
  let handled = 0;
  const statuses = { documented: 0, answered: 0, operations: 0 };
  for (const op of kept) {
    const r = codeByKey.get(op.key);
    if (!r) continue;
    handled++;
    const documented = op.responses.filter((k) => k.toLowerCase() !== 'default');
    if (!r.statuses?.length || !documented.length) continue;
    statuses.operations++;
    statuses.documented += documented.length;
    statuses.answered += documented.filter((k) => r.statuses?.some((s) => describes([k], s))).length;
  }
  return {
    operations: { documented: kept.length, handled, percent: percent(handled, kept.length) },
    ...(statuses.operations ? { statuses: { ...statuses, percent: percent(statuses.answered, statuses.documented) } } : {}),
    ...(kept.length < specOps.length ? { ignored: specOps.length - kept.length } : {}),
    routes: {
      found: found.length,
      documented: described,
      percent: percent(described, found.length),
      ...(found.length < writtenByKey.size ? { ignored: writtenByKey.size - found.length } : {}),
    },
  };
}

/** Whether the share of operations with a handler is below `min` percent, compared exactly, not as rounded. */
export function belowCoverage(c: Coverage, min: number): boolean {
  return c.operations.handled * 100 < min * c.operations.documented;
}

/** Whether the share of the code's routes the document describes is below `min` percent, compared exactly. */
export function belowDocumented(c: Coverage, min: number): boolean {
  return c.routes.documented * 100 < min * c.routes.found;
}

/** Whether a document's responses describe a status: by its number, by its range (`2XX`) or by `default`. */
function describes(responses: string[], status: number): boolean {
  const range = `${Math.floor(status / 100)}xx`;
  return responses.some((key) => {
    const k = key.toLowerCase();
    return k === String(status) || k === range || k === 'default';
  });
}

/** 'the path exists with GET, POST' when the other side knows the same path with other methods. */
function otherMethods(map: Map<string, unknown>, key: string): string {
  const p = key.slice(key.indexOf(' ') + 1);
  const methods = [...map.keys()].filter((k) => k.slice(k.indexOf(' ') + 1) === p).map((k) => k.slice(0, k.indexOf(' ')).toUpperCase());
  return methods.length ? `the path exists with ${methods.join(', ')}` : '';
}

/**
 * Whether a result fails the run under a `--fail-on` policy. Under `strict`, differences in query parameters
 * and status codes fail it too, whatever the policy but `none`.
 */
export function hasDrift(result: DriftResult, failOn: FailOn = 'any', { strict = false }: { strict?: boolean } = {}): boolean {
  if (failOn !== 'none' && strict && (result.queryMismatch.length > 0 || result.statusMismatch.length > 0)) return true;
  switch (failOn) {
    case 'none':
      return false;
    case 'spec':
      return result.missingInSpec.length > 0;
    case 'code':
      return result.missingInCode.length > 0;
    default:
      return result.missingInSpec.length > 0 || result.missingInCode.length > 0;
  }
}
