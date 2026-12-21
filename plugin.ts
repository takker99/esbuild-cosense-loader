import type { Loader, OnResolveResult, Plugin } from "esbuild";
import { retry } from "@std/async/retry";
import { mergedBody, type ParsedPage, parsePageText } from "./parse.ts";
import {
  codeBlockUrl,
  pageTextUrl,
  parseCodeUrl,
  parsePageTextUrl,
} from "./urls.ts";

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

export const LOADER_BY_EXT: Record<string, Loader> = {
  ".ts": "ts",
  ".mts": "ts",
  ".cts": "ts",
  ".tsx": "tsx",
  ".js": "js",
  ".mjs": "js",
  ".cjs": "js",
  ".jsx": "jsx",
  ".css": "css",
  ".json": "json",
};

/** code ブロック（ファイル）としてビルド対象にできるタイトルか */
export function isBuildableTitle(title: string): boolean {
  if (!title) return false; // 無名ブロック
  const ext = extname(title);
  if (!ext) return false;
  return ext in LOADER_BY_EXT && ext !== ".json";
}

export function extname(title: string): string {
  const base = title.slice(title.lastIndexOf("/") + 1);
  const i = base.lastIndexOf(".");
  return i <= 0 ? "" : base.slice(i).toLowerCase();
}

export function loaderForTitle(title: string): Loader {
  const ext = extname(title);
  const loader = LOADER_BY_EXT[ext];
  if (!loader) {
    throw new Error(
      `cosense-loader: unsupported extension for code block "${title}"`,
    );
  }
  return loader;
}

export interface ImportMap {
  imports?: Record<string, string>;
  scopes?: Record<string, Record<string, string>>;
}

/**
 * import map の `imports` だけで specifier を解決する（exact match / 末尾が `/` の prefix match）。
 * 該当がなければ null。
 */
export function resolveImportMapSpecifier(
  spec: string,
  importMap?: ImportMap,
): string | null {
  const map = importMap?.imports;
  if (!map) return null;
  if (Object.hasOwn(map, spec)) return map[spec];
  let bestKey = "";
  let bestValue = "";
  for (const [k, v] of Object.entries(map)) {
    if (k.endsWith("/") && spec.startsWith(k) && k.length > bestKey.length) {
      bestKey = k;
      bestValue = v;
    }
  }
  if (bestKey) return bestValue + spec.slice(bestKey.length);
  return null;
}

export interface SessionOptions {
  fetch?: FetchLike;
  headers?: Record<string, string>;
  importMap?: ImportMap;
  importMapBaseUrl?: string;
}

export interface LoadedPage {
  project: string;
  page: string;
  text: string;
  parsed: ParsedPage;
}

export interface Resource {
  contents: string | Uint8Array;
  loader: Loader;
}

export interface Session {
  fetchImpl: FetchLike;
  headers: Record<string, string>;
  fetchResponse(url: string): Promise<Response>;
  fetchText(url: string): Promise<string>;
  fetchResource(url: string): Promise<Resource>;
  loadPage(project: string, page: string): Promise<LoadedPage>;
  loadBlock(
    project: string,
    page: string,
    block: string,
  ): Promise<{ contents: string; loader: Loader }>;
}

export function createSession(options: SessionOptions = {}): Session {
  const fetchImpl: FetchLike = options.fetch ?? globalThis.fetch;
  const headers = options.headers ?? {};
  const pageCache = new Map<string, Promise<LoadedPage>>();

  const fetchResponse = async (url: string): Promise<Response> => {
    // 5xx / 429 とネットワークエラーはリトライする。4xx はそのまま返して呼び出し側でエラーにする
    const res = await retry(
      async () => {
        const r = await fetchImpl(url, { headers });
        if (r.status >= 500 || r.status === 429) {
          throw new Error(`HTTP ${r.status}`);
        }
        return r;
      },
      { maxAttempts: 5, minTimeout: 300, maxTimeout: 3000 },
    );
    if (!res.ok) {
      throw new Error(
        `cosense-loader: failed to fetch ${url} (HTTP ${res.status})`,
      );
    }
    return res;
  };
  const fetchText = async (url: string): Promise<string> =>
    await (await fetchResponse(url)).text();

  /** content-type から loader と本文（必要ならバイト列）を決めて取得する */
  const fetchResource = async (url: string): Promise<Resource> => {
    const res = await fetchResponse(url);
    const ct = (res.headers?.get?.("content-type") ?? "").toLowerCase();
    if (ct.includes("text/css")) {
      return { contents: await res.text(), loader: "css" };
    }
    if (ct.includes("javascript") || ct.includes("ecmascript")) {
      return { contents: await res.text(), loader: "js" };
    }
    if (ct.includes("json")) {
      return { contents: await res.text(), loader: "json" };
    }
    if (/^(image|font|audio|video)\//.test(ct) || ct.includes("octet-stream")) {
      const buf = await res.arrayBuffer();
      return { contents: new Uint8Array(buf), loader: "dataurl" };
    }
    // content-type で決まらなければ拡張子で
    let pathname = "";
    try {
      pathname = new URL(url).pathname;
    } catch {
      // ignore
    }
    const ext = extname(pathname);
    return { contents: await res.text(), loader: LOADER_BY_EXT[ext] ?? "js" };
  };

  const loadPage = (project: string, page: string): Promise<LoadedPage> => {
    const key = `${project}\u0000${page}`;
    const cached = pageCache.get(key);
    if (cached) return cached;
    const p: Promise<LoadedPage> = (async () => {
      const text = await fetchText(pageTextUrl(project, page));
      return { project, page, text, parsed: parsePageText(text) };
    })();
    pageCache.set(key, p);
    // 失敗したページをキャッシュし続けない
    p.catch(() => pageCache.delete(key));
    return p;
  };

  const loadBlock = async (
    project: string,
    page: string,
    block: string,
  ): Promise<{ contents: string; loader: Loader }> => {
    const { parsed } = await loadPage(project, page);
    if (!parsed.blocks.some((b) => b.title === block)) {
      throw new Error(
        `cosense-loader: code block "${block}" not found on page "${page}" (${project})`,
      );
    }
    return {
      contents: mergedBody(parsed.blocks, block),
      loader: loaderForTitle(block),
    };
  };

  return {
    fetchImpl,
    headers,
    fetchResponse,
    fetchText,
    fetchResource,
    loadPage,
    loadBlock,
  };
}

function isRelativeSpecifier(spec: string): boolean {
  return spec === "." || spec === ".." || spec.startsWith("./") ||
    spec.startsWith("../");
}

/** esm.sh の URL に target=es2022 を補う（Deno の UA だと denonext 版が返るのを防ぐ） */
export function normalizeEsmShUrl(url: string): string {
  try {
    const u = new URL(url);
    if (u.hostname === "esm.sh" && !u.searchParams.has("target")) {
      u.searchParams.set("target", "es2022");
      return u.href;
    }
  } catch {
    // ignore
  }
  return url;
}

function safeVariants(s: string): string[] {
  const out = new Set([s]);
  try {
    const d = decodeURIComponent(s);
    out.add(d);
    out.add(encodeURI(d));
  } catch {
    // ignore
  }
  try {
    out.add(encodeURI(s));
  } catch {
    // ignore
  }
  return [...out];
}

/** esbuild の external パターン（`*` ワイルドカード）を eval する判定関数 */
export function externalMatcher(
  patterns: readonly string[] = [],
): (specifier: string, resolved?: string) => boolean {
  const regs = patterns.map((p) => {
    const esc = String(p)
      .replace(/[.+?^${}()|[\]\\]/g, "\\$&")
      .replace(/\*/g, ".*");
    return new RegExp(`^${esc}$`);
  });
  return (specifier: string, resolved?: string): boolean => {
    if (regs.length === 0) return false;
    const cands = new Set(safeVariants(specifier));
    if (resolved) { for (const v of safeVariants(resolved)) cands.add(v); }
    for (const re of regs) {
      for (const c of cands) if (re.test(c)) return true;
    }
    return false;
  };
}

export interface CosenseLoaderOptions extends SessionOptions {
  session?: Session;
}

/**
 * Cosense の code ブロックを仮想ファイルとして読む esbuild plugin。
 *
 * - entrypoint / import specifier に `https://scrapbox.io/api/code/<project>/<page>/<block>` を渡せる
 * - cosense ブロック内の相対 import (`./b.ts`, `../OtherPage/b.ts`, `/api/code/...`) は
 *   同じ形式の URL に解決する
 * - `jsr:` / `npm:` は esm.sh に橋渡しする
 * - その他の http(s) URL もリモートモジュールとして読み込む
 * - `esbuild` の external パターンは、生の specifier と解決後 URL の両方に一致するかで判定する
 */
export function cosenseLoader(options: CosenseLoaderOptions = {}): Plugin {
  const session = options.session ?? createSession(options);
  const ns = "cosense";
  const remoteNs = "cosense-http";
  const remoteCache = new Map<string, Promise<Resource>>();

  const canonicalCode = (
    ref: { project: string; page: string; block: string },
  ): string => codeBlockUrl(ref.project, ref.page, ref.block);

  const loadRemote = async (url: string): Promise<Resource> => {
    let p = remoteCache.get(url);
    if (!p) {
      p = session.fetchResource(url);
      p.catch(() => remoteCache.delete(url));
      remoteCache.set(url, p);
    }
    return await p;
  };

  return {
    name: "esbuild-cosense-loader",
    setup(build): void {
      const isExternal = externalMatcher(build.initialOptions?.external ?? []);
      const importMap = options.importMap;
      const importMapBaseUrl = options.importMapBaseUrl;

      const applyImportMap = (spec: string): string => {
        const mapped = resolveImportMapSpecifier(spec, importMap);
        if (!mapped) return spec;
        return /^\.{0,2}\//.test(mapped) && importMapBaseUrl
          ? new URL(mapped, importMapBaseUrl).href
          : mapped;
      };

      const resolveSpec = (
        rawSpec: string,
        importer: string | undefined,
        isEntry: boolean,
        depth = 0,
      ): OnResolveResult | undefined => {
        const spec = applyImportMap(rawSpec);

        // 相対 import・ルート相対 import は URL 解決する
        // — cosense importer: `/api/code/...` は code URL へ
        // — remote importer: 任意の相対パスをリモート URL へ
        if (
          (isRelativeSpecifier(spec) ||
            (spec.startsWith("/") && importer?.startsWith("https://"))) &&
          importer?.startsWith("https://")
        ) {
          try {
            const resolved = new URL(spec, importer).href;
            // URL 形式の import map キーは解決後の URL にも適用する
            const remapped = applyImportMap(resolved);
            if (remapped !== resolved && depth < 2) {
              return resolveSpec(remapped, importer, isEntry, depth + 1);
            }
            if (!isEntry && isExternal(spec, resolved)) {
              return { path: resolved, external: true };
            }
            const parsed = parseCodeUrl(resolved);
            if (parsed) {
              return { path: canonicalCode(parsed), namespace: ns };
            }
            return { path: normalizeEsmShUrl(resolved), namespace: remoteNs };
          } catch {
            return undefined;
          }
        }

        if (!isEntry && isExternal(spec)) {
          return { path: spec, external: true };
        }

        // entry point または絶対 cosense code URL
        const absCode = parseCodeUrl(spec);
        if (absCode) {
          const url = canonicalCode(absCode);
          if (!isEntry && isExternal(spec, url)) {
            return { path: url, external: true };
          }
          return { path: url, namespace: ns };
        }

        // Deno 形式のパッケージ指定は esm.sh に橋渡しする
        if (spec.startsWith("jsr:") || spec.startsWith("npm:")) {
          const baseUrl = spec.startsWith("jsr:")
            ? `https://esm.sh/jsr/${spec.slice("jsr:".length)}`
            : `https://esm.sh/${spec.slice("npm:".length)}`;
          const url = normalizeEsmShUrl(baseUrl);
          if (!isEntry && isExternal(spec, url)) {
            return { path: url, external: true };
          }
          return { path: url, namespace: remoteNs };
        }

        // その他の http(s) URL はリモートモジュールとして読む
        if (/^https?:\/\//.test(spec)) {
          if (parsePageTextUrl(spec)) return undefined; // page text URL は module ではない
          const url = normalizeEsmShUrl(spec);
          if (!isEntry && isExternal(spec, url)) {
            return { path: url, external: true };
          }
          return { path: url, namespace: remoteNs };
        }

        return undefined;
      };

      build.onResolve({ filter: /.*/ }, (args) => {
        const isEntry = args.kind === "entry-point" || !args.importer;
        if (!isEntry && isExternal(args.path)) {
          return { path: args.path, external: true };
        }
        return resolveSpec(args.path, args.importer, isEntry);
      });

      build.onLoad({ filter: /.*/, namespace: ns }, async (args) => {
        const parsed = parseCodeUrl(args.path);
        if (!parsed) {
          return {
            errors: [{ text: `cosense-loader: invalid code URL ${args.path}` }],
          };
        }
        try {
          const { contents, loader } = await session.loadBlock(
            parsed.project,
            parsed.page,
            parsed.block,
          );
          return { contents, loader };
        } catch (e) {
          return { errors: [{ text: String((e as Error)?.message ?? e) }] };
        }
      });

      build.onLoad({ filter: /.*/, namespace: remoteNs }, async (args) => {
        try {
          return await loadRemote(args.path);
        } catch (e) {
          return { errors: [{ text: String((e as Error)?.message ?? e) }] };
        }
      });
    },
  };
}
