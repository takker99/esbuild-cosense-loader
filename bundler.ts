import {
  basename,
  dirname,
  relative,
  resolve as resolvePath,
  sep,
} from "node:path";
import process from "node:process";
import { build as esbuild } from "esbuild";
import type { BuildOptions, Message, Metafile } from "esbuild";
import {
  cosenseLoader,
  createSession,
  type FetchLike,
  type ImportMap,
  isBuildableTitle,
} from "./plugin.ts";
import {
  codeBlockUrl,
  pageTextUrl,
  parseCodeUrl,
  parsePageTextUrl,
} from "./urls.ts";
import { applyBuildResult, type NewBlock } from "./parse.ts";

const OUT_ROOT = "/__cosense_out__";

type OutputMeta = Metafile["outputs"][string];

const stripNamespace = (p: string | undefined): string | undefined =>
  typeof p === "string" && p.startsWith("cosense:")
    ? p.slice("cosense:".length)
    : p;

/** from の URL から to の URL を指す相対パス（同じ origin 前提） */
function relativeUrlPath(from: string, to: string): string {
  const f = new URL(from);
  const t = new URL(to);
  if (f.origin !== t.origin) return t.href;
  const dir = f.pathname.split("/").filter(Boolean).slice(0, -1);
  const target = t.pathname.split("/").filter(Boolean);
  let i = 0;
  while (i < dir.length && i < target.length - 1 && dir[i] === target[i]) i++;
  const rel = [...Array(dir.length - i).fill(".."), ...target.slice(i)].join(
    "/",
  );
  return rel.startsWith(".") ? rel : `./${rel}`;
}

export interface BuildCosenseOptions {
  /** ページテキスト URL (`/api/pages/<project>/<page>/text`) または code ブロック URL (`/api/code/<project>/<page>/<block>`) */
  entryPoints: string[];
  esbuildOptions?: BuildOptions;
  fetch?: FetchLike;
  headers?: Record<string, string>;
  /** Deno の import map（`{imports: {...}}`）。URL を渡すと取得して使う */
  importMap?: ImportMap | string | URL;
}

export interface BuiltPage {
  project: string;
  title: string;
  url: string;
  text: string;
}

export interface BuildCosenseResult {
  pages: BuiltPage[];
  warnings: Message[];
  metafile?: Metafile;
}

interface PageEntry {
  key: string;
  project: string;
  page: string;
  text: string;
  parsed: ReturnType<typeof import("./parse.ts").parsePageText>;
}

interface BuildEntry {
  url: string;
  project: string;
  page: string;
  block: string;
}

interface ResolvedOutput {
  meta: OutputMeta;
  text: string | undefined;
  isMap: boolean;
}

interface PagePlan {
  blockOutputs: Map<string, string>;
  newBlocks: NewBlock[];
  usedTitles: Set<string>;
}

/**
 * Cosense のページテキストを入口として esbuild を回し、ビルド結果を書き戻したページテキストを返す。
 */
export async function buildCosense(
  options: BuildCosenseOptions,
): Promise<BuildCosenseResult> {
  const { entryPoints, esbuildOptions = {}, fetch, headers } = options;
  if (!Array.isArray(entryPoints) || entryPoints.length === 0) {
    throw new Error("buildCosense: entryPoints must be a non-empty array");
  }

  const session = createSession({ fetch, headers });

  let importMap: ImportMap | undefined;
  let importMapBaseUrl: string | undefined;
  if (
    typeof options.importMap === "string" || options.importMap instanceof URL
  ) {
    const url = options.importMap instanceof URL
      ? options.importMap.href
      : options.importMap;
    importMap = JSON.parse(await session.fetchText(url)) as ImportMap;
    importMapBaseUrl = new URL(url).href;
  } else if (options.importMap) {
    importMap = options.importMap;
  }

  /** 出力対象ページ（entryPoints で指定されたページ）。key = project\0page */
  const pages = new Map<string, PageEntry>();
  const addPage = async (project: string, page: string): Promise<PageEntry> => {
    const key = `${project}\u0000${page}`;
    let entry = pages.get(key);
    if (!entry) {
      const loaded = await session.loadPage(project, page);
      entry = { key, project, page, text: loaded.text, parsed: loaded.parsed };
      pages.set(key, entry);
    }
    return entry;
  };

  const entries: BuildEntry[] = [];
  const seenEntry = new Set<string>();
  const addEntry = (project: string, page: string, block: string): void => {
    const url = codeBlockUrl(project, page, block);
    if (seenEntry.has(url)) return;
    seenEntry.add(url);
    entries.push({ url, project, page, block });
  };

  for (const ep of entryPoints) {
    const pu = parsePageTextUrl(ep);
    if (pu) {
      const p = await addPage(pu.project, pu.page);
      const seen = new Set<string>();
      for (const b of p.parsed.blocks) {
        if (seen.has(b.title)) continue;
        seen.add(b.title);
        if (isBuildableTitle(b.title)) addEntry(pu.project, pu.page, b.title);
      }
      continue;
    }
    const cu = parseCodeUrl(ep);
    if (cu) {
      await addPage(cu.project, cu.page);
      addEntry(cu.project, cu.page, cu.block);
      continue;
    }
    throw new Error(`buildCosense: unsupported entrypoint URL: ${ep}`);
  }

  if (entries.length === 0) {
    return {
      pages: [...pages.values()].map((p) => ({
        project: p.project,
        title: p.page,
        url: pageTextUrl(p.project, p.page),
        text: p.text,
      })),
      warnings: [],
    };
  }

  // entry の出力名。out には entry ごとの添字ディレクトリを付けるので、stem が同じでも衝突しない
  const entryObjs = entries.map((e, i) => {
    const title = e.block;
    const ext = title.slice(title.lastIndexOf("."));
    const stem =
      title.slice(0, title.length - ext.length).replace(/[\\/]/g, "_") ||
      "block";
    return { in: e.url, out: `e${i}/${stem}` };
  });
  const entryByUrl = new Map(entries.map((e) => [e.url, e]));

  const {
    write: _w,
    metafile: _m,
    outdir: _o,
    entryPoints: _e,
    ...restEsbuild
  } = esbuildOptions;
  const sourcemap = esbuildOptions.sourcemap;
  const result = await esbuild({
    ...restEsbuild,
    entryPoints: entryObjs,
    outdir: OUT_ROOT,
    write: false,
    metafile: true,
    bundle: esbuildOptions.bundle ?? true,
    format: esbuildOptions.format ?? "esm",
    ...(sourcemap ? { sourcemap: "linked" as const } : {}),
    plugins: [
      ...(esbuildOptions.plugins ?? []),
      cosenseLoader({ session, importMap, importMapBaseUrl }),
    ],
  });

  const base = esbuildOptions.absWorkingDir ?? process.cwd();
  const outputText = new Map<string, string>(
    (result.outputFiles ?? []).map((f) => [f.path, f.text]),
  );
  const metaOutputs = result.metafile?.outputs ?? {};

  const resolved = new Map<string, ResolvedOutput>();
  for (const [outPath, meta] of Object.entries(metaOutputs)) {
    const abs = resolvePath(base, outPath);
    resolved.set(abs, {
      meta,
      text: outputText.get(abs),
      isMap: abs.endsWith(".map"),
    });
  }

  /** entry URL -> esbuild が entry として出した出力ファイル abs */
  const entryPrimary = new Map<string, string>();
  /** entry URL -> JS entry の cssBundle の abs 一覧 */
  const cssBundles = new Map<string, string[]>();

  for (const [abs, info] of resolved) {
    const ep = stripNamespace(info.meta.entryPoint);
    if (ep && entryByUrl.has(ep)) entryPrimary.set(ep, abs);
    const cssBundle = info.meta.cssBundle;
    if (cssBundle) {
      const owner = entryByUrl.get(ep ?? "")?.url ?? ep;
      if (owner) {
        const list = cssBundles.get(owner) ?? [];
        list.push(resolvePath(base, cssBundle));
        cssBundles.set(owner, list);
      }
    }
  }

  // 各出力の所有ページ（entry ページから import 関係をたどって伝播）
  const ownerOf = new Map<string, string>();
  for (const e of entries) {
    const abs = entryPrimary.get(e.url);
    const pageKey = `${e.project}\u0000${e.page}`;
    if (abs) ownerOf.set(abs, pageKey);
    for (const cssAbs of cssBundles.get(e.url) ?? []) {
      ownerOf.set(cssAbs, pageKey);
    }
  }
  let changed = true;
  while (changed) {
    changed = false;
    for (const [abs, info] of resolved) {
      if (info.isMap || ownerOf.has(abs)) continue;
      for (const imp of info.meta.imports ?? []) {
        const target = resolvePath(base, imp.path);
        const owner = ownerOf.get(target);
        if (owner) {
          ownerOf.set(abs, owner);
          changed = true;
          break;
        }
      }
    }
  }
  const firstPageKey = [...pages.keys()][0]!;
  for (const [abs, info] of resolved) {
    if (info.isMap) continue;
    if (!ownerOf.has(abs)) ownerOf.set(abs, firstPageKey);
  }

  // ページごとの変更計画
  const plans = new Map<string, PagePlan>(
    [...pages.values()].map((p) => [
      p.key,
      {
        blockOutputs: new Map<string, string>(),
        newBlocks: [],
        usedTitles: new Set(p.parsed.blocks.map((b) => b.title)),
      },
    ]),
  );

  const uniqueTitle = (plan: PagePlan, name: string): string => {
    let title = name;
    let n = 2;
    while (plan.usedTitles.has(title)) {
      const dot = name.lastIndexOf(".");
      title = dot > 0
        ? `${name.slice(0, dot)}-${n}${name.slice(dot)}`
        : `${name}-${n}`;
      n++;
    }
    plan.usedTitles.add(title);
    return title;
  };

  // 1) entry 出力 -> ブロック本文の置換
  for (const e of entries) {
    const abs = entryPrimary.get(e.url);
    if (!abs) continue;
    const plan = plans.get(`${e.project}\u0000${e.page}`);
    const text = resolved.get(abs)?.text;
    if (!plan || text === undefined) continue;
    plan.blockOutputs.set(e.block, text);
  }

  // 2) map でない extra 出力（cssBundle / chunk / asset）-> 新規ブロック
  const extraRefs = new Map<string, { pageKey: string; ref: NewBlock }>();
  for (const [abs, info] of resolved) {
    if (info.isMap) continue;
    if (entryPrimary.get(stripNamespace(info.meta.entryPoint) ?? "") === abs) {
      continue; // entry の主出力
    }
    const pageKey = ownerOf.get(abs) ?? firstPageKey;
    const plan = plans.get(pageKey);
    if (!plan) continue;
    const title = uniqueTitle(plan, basename(abs));
    const ref: NewBlock = { title, code: info.text ?? "" };
    plan.newBlocks.push(ref);
    extraRefs.set(abs, { pageKey, ref });
  }

  // 3) source map 出力 -> 新規ブロック、対応する出力に sourceMappingURL をリンク
  for (const [abs, info] of resolved) {
    if (!info.isMap) continue;
    const target = abs.slice(0, -4);
    const targetInfo = resolved.get(target);
    if (!targetInfo) continue;
    const pageKey = ownerOf.get(target) ?? firstPageKey;
    const plan = plans.get(pageKey);
    const page = pages.get(pageKey!);
    if (!plan || !page) continue;
    const title = uniqueTitle(plan, basename(abs));
    // esbuild が付ける namespace 接頭辞 (`cosense:` / `cosense-http:`) を sources から落とす
    let mapCode = info.text ?? "";
    try {
      const mapJson = JSON.parse(mapCode);
      if (Array.isArray(mapJson.sources)) {
        mapJson.sources = mapJson.sources.map((s: unknown) =>
          typeof s === "string" ? s.replace(/^cosense(?:-http)?:/, "") : s
        );
      }
      mapCode = JSON.stringify(mapJson, null, 2) + "\n";
    } catch {
      // JSON でなければそのまま
    }
    plan.newBlocks.push({ title, code: mapCode });
    // sourceMappingURL を Cosense のコードブロック URL に差し替える
    const url = codeBlockUrl(page.project, page.page, title);
    const text = targetInfo.text;
    if (typeof text === "string" && /sourceMappingURL=/.test(text)) {
      const updated = text.replace(
        /sourceMappingURL=[^\s*]+/g,
        (m) => m.replace(/sourceMappingURL=.*/, `sourceMappingURL=${url}`),
      );
      resolved.set(target, { ...targetInfo, text: updated });
    }
  }

  // 3.5) 出力間の相対 import/url をコードブロック URL 基準の相対パスに直す
  //      esbuild は outdir 基準の相対パス (`../chunk.js` など) を書くので、
  //      実際のコードブロック URL から解決できる相対パスに置き換える
  const outputRefs = new Map<string, { url: string }>();
  for (const e of entries) {
    const abs = entryPrimary.get(e.url);
    if (!abs) continue;
    const page = pages.get(`${e.project}\u0000${e.page}`);
    if (!page) continue;
    outputRefs.set(abs, {
      url: codeBlockUrl(page.project, page.page, e.block),
    });
  }
  for (const [abs, { pageKey, ref }] of extraRefs) {
    const page = pages.get(pageKey);
    if (!page) continue;
    outputRefs.set(abs, {
      url: codeBlockUrl(page.project, page.page, ref.title),
    });
  }
  for (const [abs, info] of resolved) {
    if (info.isMap) continue;
    const text = info.text;
    if (typeof text !== "string") continue;
    const importerUrl = outputRefs.get(abs)?.url;
    if (!importerUrl) continue;
    let updated = text;
    for (const [targetAbs, target] of outputRefs) {
      if (targetAbs === abs) continue;
      let oldRel = relative(dirname(abs), targetAbs).split(sep).join("/");
      if (!oldRel.startsWith(".")) oldRel = `./${oldRel}`;
      const newRel = relativeUrlPath(importerUrl, target.url);
      if (oldRel === newRel) continue;
      for (const q of ['"', "'"]) {
        updated = updated.split(`${q}${oldRel}${q}`).join(`${q}${newRel}${q}`);
      }
      updated = updated.split(`(${oldRel})`).join(`(${newRel})`);
    }
    if (updated !== text) resolved.set(abs, { ...info, text: updated });
  }

  // 4) 出力テキスト（差し替え後）をブロックへ再セット
  for (const e of entries) {
    const abs = entryPrimary.get(e.url);
    if (!abs) continue;
    const plan = plans.get(`${e.project}\u0000${e.page}`);
    const text = resolved.get(abs)?.text;
    if (plan && text !== undefined) plan.blockOutputs.set(e.block, text);
  }
  for (const [abs, { ref }] of extraRefs) {
    const text = resolved.get(abs)?.text;
    if (text !== undefined) ref.code = text;
  }

  // 5) ページテキストへ適用
  const outPages: BuiltPage[] = [...pages.values()].map((p) => {
    const plan = plans.get(p.key)!;
    const text = applyBuildResult(p.parsed, {
      blockOutputs: plan.blockOutputs,
      newBlocks: plan.newBlocks,
    });
    return {
      project: p.project,
      title: p.page,
      url: pageTextUrl(p.project, p.page),
      text,
    };
  });

  return {
    pages: outPages,
    warnings: result.warnings,
    metafile: result.metafile,
  };
}
