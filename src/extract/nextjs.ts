import fs from 'node:fs';
import path from 'node:path';
import { readText, stripComments, lineOf, wholeLiteral } from '../files.ts';
import { joinPath } from '../openapi.ts';
import type { AppNote, AppSettings, ExtractOptions, HttpMethod, Route } from '../types.ts';

/** The methods a route handler of the App Router may export; anything else it exports is not a method. */
const APP_METHODS = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'] as const;
/** What a Pages Router API route answers: any method, as Express's `app.all`. */
const ALL: readonly HttpMethod[] = ['get', 'post', 'put', 'patch', 'delete', 'head', 'options'];
const EXTS = ['.ts', '.tsx', '.js', '.jsx'];
const ROUTE_FILE = /^route\.(?:ts|tsx|js|jsx)$/;
const CONFIGS = ['next.config.js', 'next.config.mjs', 'next.config.cjs', 'next.config.ts', 'next.config.mts'];

export interface NextExtract {
  routes: Route[];
  /** The prefix the routes are under: the one given, or the `basePath` of `next.config`. */
  prefix: string;
  /** The `basePath` read from `next.config`, and notes: catch-all segments, what could not be read. */
  app?: AppSettings;
}

/** A URL path as segments, and the catch-all segment in it if any. */
interface Url {
  segments: string[];
  catchAll?: { name: string; optional: boolean; folder: string };
}

/**
 * The routes of a Next.js project: the route handlers of the App Router (`app/**\/route.ts`, the methods it
 * exports) and the API routes of the Pages Router (`pages/api/**`, a default export that answers any method).
 * The URL is the folder path: `[id]` is `{id}`, `[...slug]` and `[[...slug]]` are `{slug}` (a note says it is a
 * catch-all; the optional one is also served without it), route groups `(group)` are left out of the path, and
 * private folders `_x`, parallel route slots `@slot` and intercepting routes `(.)x` are not read. `app` and
 * `pages` are read at the root, else under `src`, as Next.js does.
 *
 * Next.js answers HEAD for a GET and OPTIONS for every route handler that does not export them: those routes are
 * `implicit`. Without a `prefix`, the `basePath` of `next.config` is applied when it is written as text.
 */
export function extractNext(dir: string, { prefix = '' }: ExtractOptions = {}): NextExtract {
  const root = path.resolve(dir);
  const given = prefix.trim() !== '';
  const notes: AppNote[] = [];
  const base = given ? undefined : readBasePath(root, notes);
  const applied = given ? prefix : (base?.value ?? '');
  const { app, pages } = routerDirs(root);
  const out: Route[] = [];
  const implicit: Route[] = [];
  const say = (file: string, url: Url): void => {
    const c = url.catchAll;
    if (!c) return;
    const kind = c.optional ? 'an optional catch-all' : 'a catch-all';
    const also = c.optional ? `; the route is also served without it` : '';
    notes.push({ file, line: 1, message: `${c.folder} is ${kind}: {${c.name}} stands for one or more path segments${also}` });
  };

  if (app) {
    for (const file of walk(app, true).filter((f) => ROUTE_FILE.test(path.basename(f)))) {
      const url = urlOf(path.relative(app, path.dirname(file)), true);
      if (!url) continue;
      const src = stripComments(readText(file));
      const exported = appMethods(src, file, notes);
      if (!exported.size) continue;
      say(file, url);
      for (const p of paths(url, applied)) {
        for (const [method, line] of exported) out.push({ method: method.toLowerCase(), path: p, file, line });
        const get = exported.get('GET');
        if (get !== undefined && !exported.has('HEAD')) implicit.push({ method: 'head', path: p, file, line: get, implicit: true });
        const first = Math.min(...exported.values());
        if (!exported.has('OPTIONS')) implicit.push({ method: 'options', path: p, file, line: first, implicit: true });
      }
    }
  }
  if (pages) {
    const api = path.join(pages, 'api');
    for (const file of walk(api, false).filter((f) => !/\.(spec|test|d)\.[cm]?[jt]sx?$/.test(path.basename(f)))) {
      const rel = path.relative(api, file).replace(/\.[^.\\/]+$/, '');
      const url = urlOf(
        rel
          .split(/[\\/]/)
          .filter((s, i, all) => !(i === all.length - 1 && s === 'index'))
          .join('/'),
        false
      );
      if (!url) continue;
      const src = stripComments(readText(file));
      const m = /\bexport\s+default\b|\bexport\s*\{[^}]*\bas\s+default\b|\bmodule\.exports\s*=|\bexports\.default\s*=/.exec(src);
      if (!m) continue;
      say(file, url);
      for (const p of paths({ ...url, segments: ['api', ...url.segments] }, applied)) {
        for (const method of ALL) out.push({ method, path: p, file, line: lineOf(src, m.index) });
      }
    }
  }

  const routes = [...out, ...implicit];
  if (given) return { routes, prefix, ...(notes.length ? { app: { notes } } : {}) };
  const settings: AppSettings = { ...(base ? { prefix: { ...base, exclude: [] } } : {}), notes };
  return { routes, prefix: applied === '' ? '' : joinPath(applied), app: settings };
}

export function extractNextRoutes(dir: string, options: ExtractOptions = {}): Route[] {
  return extractNext(dir, options).routes;
}

/** Whether a tree is a Next.js project with routes: `next` in its package.json, and a route handler or an API route. */
export function isNextProject(dir: string): boolean {
  const root = path.resolve(dir);
  const pkg = nearestPackage(root);
  if (!pkg) return false;
  let data: { dependencies?: Record<string, unknown>; devDependencies?: Record<string, unknown> } | undefined;
  try {
    data = JSON.parse(readText(pkg)) as typeof data;
  } catch {
    return false;
  }
  if (!data?.dependencies?.next && !data?.devDependencies?.next) return false;
  const { app, pages } = routerDirs(root);
  return (
    (app !== undefined && walk(app, true).some((f) => ROUTE_FILE.test(path.basename(f)))) ||
    (pages !== undefined && walk(path.join(pages, 'api'), false).length > 0)
  );
}

/** `app` and `pages` at the root of the tree; under `src` when neither is at the root. */
function routerDirs(root: string): { app?: string; pages?: string } {
  const isDir = (p: string): boolean => {
    try {
      return fs.statSync(p).isDirectory();
    } catch {
      return false;
    }
  };
  const at = isDir(path.join(root, 'app')) || isDir(path.join(root, 'pages')) ? root : path.join(root, 'src');
  const app = path.join(at, 'app');
  const pages = path.join(at, 'pages');
  return { ...(isDir(app) ? { app } : {}), ...(isDir(pages) ? { pages } : {}) };
}

/**
 * The source files under a router folder, depth-first and sorted. Unlike other source trees, folders such as
 * `build` or `out` are path segments here and are read; `node_modules` and dot folders are not. In `app`, the
 * folders the URL never reaches (`_private`, `@slot`, `(.)intercepted`) are not entered.
 */
function walk(dir: string, app: boolean): string[] {
  const out: string[] = [];
  const visit = (d: string): void => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(d, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    } catch {
      return;
    }
    for (const e of entries) {
      const file = path.join(d, e.name);
      if (e.isDirectory()) {
        if (e.name === 'node_modules' || e.name.startsWith('.')) continue;
        if (app && segment(e.name, true) === 'skip') continue;
        visit(file);
      } else if (EXTS.some((x) => e.name.endsWith(x))) out.push(path.normalize(file));
    }
  };
  visit(dir);
  return out;
}

type Segment = 'skip' | 'drop' | { text: string; catchAll?: { name: string; optional: boolean } };

/** What a folder (or a file of `pages`) is in the URL. */
function segment(name: string, app: boolean): Segment {
  if (app) {
    if (name.startsWith('_') || name.startsWith('@') || /^\(\.{1,3}\)/.test(name)) return 'skip';
    if (/^\(.*\)$/.test(name)) return 'drop';
  }
  let m = /^\[\[\.\.\.([^\]]+)\]\]$/.exec(name);
  if (m) return { text: `{${m[1]}}`, catchAll: { name: m[1] as string, optional: true } };
  m = /^\[\.\.\.([^\]]+)\]$/.exec(name);
  if (m) return { text: `{${m[1]}}`, catchAll: { name: m[1] as string, optional: false } };
  m = /^\[([^\]]+)\]$/.exec(name);
  if (m) return { text: `{${m[1]}}` };
  // `%5F` is how a path segment starts with an underscore without the folder being private
  return { text: app ? name.replace(/%5F/gi, '_') : name };
}

/** The URL of a folder path relative to the router folder; undefined when the URL never reaches it. */
function urlOf(rel: string, app: boolean): Url | undefined {
  const url: Url = { segments: [] };
  for (const name of rel.split(/[\\/]/).filter(Boolean)) {
    const s = segment(name, app);
    if (s === 'skip') return undefined;
    if (s === 'drop') continue;
    url.segments.push(s.text);
    if (s.catchAll) url.catchAll = { ...s.catchAll, folder: name };
  }
  return url;
}

/** The paths of a URL under the prefix: an optional catch-all is served with and without its segment. */
function paths(url: Url, prefix: string): string[] {
  const full = joinPath(prefix, ...url.segments);
  if (!url.catchAll?.optional) return [full];
  return [joinPath(prefix, ...url.segments.slice(0, -1)), full];
}

/** The HTTP methods a route handler file exports, each with the line of its export. */
function appMethods(src: string, file: string, notes: AppNote[]): Map<string, number> {
  const found = new Map<string, number>();
  const add = (name: string, at: number): void => {
    if ((APP_METHODS as readonly string[]).includes(name) && !found.has(name)) found.set(name, lineOf(src, at));
  };
  const methods = APP_METHODS.join('|');
  // export async function GET(...), export function POST(...)
  for (const m of src.matchAll(new RegExp(`\\bexport\\s+(?:async\\s+)?function\\s*\\*?\\s*(${methods})\\b`, 'g')))
    add(m[1] as string, m.index);
  // export const GET = ..., export const POST: Handler = ...
  for (const m of src.matchAll(new RegExp(`\\bexport\\s+(?:const|let|var)\\s+(${methods})\\s*[:=]`, 'g'))) add(m[1] as string, m.index);
  // export const { GET, POST } = handlers
  for (const m of src.matchAll(/\bexport\s+(?:const|let|var)\s*\{([^}]*)\}\s*=/g)) {
    for (const item of (m[1] as string).split(',')) {
      const name = item.split('=')[0]?.split(':').pop()?.trim();
      if (name) add(name, m.index);
    }
  }
  // export { handler as GET }, export { GET, POST } from './handlers'
  for (const m of src.matchAll(/\bexport\s*\{([^}]*)\}/g)) {
    for (const item of (m[1] as string).split(',')) {
      const name = item
        .trim()
        .replace(/^type\s+/, '')
        .split(/\s+as\s+/)
        .pop()
        ?.trim();
      if (name) add(name, m.index);
    }
  }
  for (const m of src.matchAll(/\bexport\s*\*\s*from\s*(['"])([^'"]+)\1/g)) {
    notes.push({
      file,
      line: lineOf(src, m.index),
      message: `export * from '${m[2]}': the methods it exports are not read; export them by name`,
    });
  }
  return found;
}

/** The nearest package.json from the tree up, not past the root of its git repository. */
function nearestPackage(root: string): string | undefined {
  for (let d = root; ; d = path.dirname(d)) {
    const pkg = path.join(d, 'package.json');
    if (fs.existsSync(pkg)) return pkg;
    if (fs.existsSync(path.join(d, '.git')) || path.dirname(d) === d) return undefined;
  }
}

interface Found {
  value: string;
  file: string;
  line: number;
}

/** `basePath` of `next.config`, in the tree or beside its nearest package.json; a value that is not text is a note. */
function readBasePath(root: string, notes: AppNote[]): Found | undefined {
  const pkg = nearestPackage(root);
  const dirs = [...new Set([root, ...(pkg ? [path.dirname(pkg)] : [])])];
  for (const d of dirs) {
    for (const name of CONFIGS) {
      const file = path.join(d, name);
      if (!fs.existsSync(file)) continue;
      const src = stripComments(readText(file));
      // `basePath: '/docs'`, or `{ basePath }` with its value elsewhere
      const m = /\bbasePath\s*:\s*([^,\n}]+)/.exec(src) ?? /[{,]\s*(basePath)\s*[,}]/.exec(src);
      if (!m) return undefined;
      const line = lineOf(src, m.index + m[0].indexOf('basePath'));
      const value = m[1] === 'basePath' ? undefined : wholeLiteral(m[1] as string);
      if (value === undefined) {
        notes.push({ file, line, message: 'basePath is not written as text, so it is not applied; pass --prefix' });
        return undefined;
      }
      return value.trim() === '' ? undefined : { value, file, line };
    }
  }
  return undefined;
}
