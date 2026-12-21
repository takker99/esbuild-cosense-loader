#!/usr/bin/env -S deno run --allow-net --allow-env --allow-run --allow-read --allow-write
import type { BuildOptions } from "esbuild";
import { buildCosense } from "./bundler.ts";
import type { ImportMap } from "./plugin.ts";
import { pageTextUrl, parseCodeUrl, parsePageTextUrl } from "./urls.ts";

const usage =
  `Usage: deno run -A cli.ts <page-url | page-text-url | code-block-url> [options]

Options:
  --minify            minify output
  --sourcemap         emit linked source maps as new code blocks
  --splitting         enable code splitting
  --no-tree-shaking   disable tree shaking (esbuildOptions.treeShaking = false)
  --format <fmt>      esbuild format (default: esm; e.g. iife)
  --target <target>   esbuild target (e.g. es2022)
  --importmap <url|file>  import map (URL or local JSON file)
  --sid              prompt for connect.sid on a terminal (masked) and use it as the Cookie header
  --pat              prompt for a PAT on a terminal (masked) and send it as Authorization: Bearer
  --out <file>        write result to file instead of stdout
  --esbuild-json <f>  JSON file with additional esbuild options
  -h, --help          show this help
`;

function toEntryPointUrl(arg: string): string {
  if (parsePageTextUrl(arg) || parseCodeUrl(arg)) return arg;
  const u = new URL(arg);
  if (u.origin !== "https://scrapbox.io") {
    throw new Error(`unsupported URL: ${arg}`);
  }
  const segs = u.pathname.split("/").filter(Boolean).map(decodeURIComponent);
  if (segs.length < 2) throw new Error(`unsupported URL: ${arg}`);
  return pageTextUrl(segs[0], segs.slice(1).join("/"));
}

/** Read a secret with echo replaced by `*` on a terminal. On piped stdin, read one line as-is */
async function promptSecret(label: string): Promise<string> {
  const encoder = new TextEncoder();
  if (!Deno.stdin.isTerminal()) {
    const decoder = new TextDecoder();
    const buf = new Uint8Array(1024);
    let raw = "";
    while (true) {
      const n = await Deno.stdin.read(buf);
      if (n === null) break;
      raw += decoder.decode(buf.subarray(0, n), { stream: true });
    }
    return raw.split(/\r?\n/)[0].trim();
  }

  await Deno.stderr.write(encoder.encode(label));
  Deno.stdin.setRaw(true);
  const buf = new Uint8Array(64);
  let value = "";
  try {
    outer: while (true) {
      const n = await Deno.stdin.read(buf);
      if (n === null) break;
      for (let i = 0; i < n; i++) {
        const b = buf[i];
        if (b === 0x0d || b === 0x0a) {
          await Deno.stderr.write(encoder.encode("\n"));
          break outer;
        }
        if (b === 0x03) { // Ctrl-C
          await Deno.stderr.write(encoder.encode("\n"));
          throw new Error("cancelled");
        }
        if (b === 0x7f || b === 0x08) { // Backspace
          if (value.length > 0) {
            value = value.slice(0, -1);
            await Deno.stderr.write(encoder.encode("\b \b"));
          }
          continue;
        }
        if (b < 0x20) continue; // ignore other control characters
        value += String.fromCharCode(b);
        await Deno.stderr.write(encoder.encode("*"));
      }
    }
  } finally {
    Deno.stdin.setRaw(false);
  }
  return value.trim();
}

async function main(args: string[]): Promise<void> {
  const entryPoints: string[] = [];
  const esbuildOptions: BuildOptions = {};
  let importMap: ImportMap | string | undefined;
  let authMode: "sid" | "pat" | null = null;
  let out: string | null = null;

  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "-h" || a === "--help") {
      console.log(usage);
      return;
    } else if (a === "--minify") esbuildOptions.minify = true;
    else if (a === "--sourcemap") esbuildOptions.sourcemap = true;
    else if (a === "--splitting") esbuildOptions.splitting = true;
    else if (a === "--no-tree-shaking") esbuildOptions.treeShaking = false;
    else if (a === "--format") {
      esbuildOptions.format = args[++i] as BuildOptions["format"];
    } else if (a === "--target") {
      esbuildOptions.target = args[++i] as BuildOptions["target"];
    } else if (a === "--out") out = args[++i];
    else if (a === "--importmap") {
      const f = args[++i];
      if (!f) throw new Error("--importmap requires a URL or file path");
      importMap = /^https?:\/\//.test(f)
        ? f
        : (JSON.parse(Deno.readTextFileSync(f)) as ImportMap);
    } else if (a === "--esbuild-json") {
      const f = args[++i];
      if (!f) throw new Error("--esbuild-json requires a file path");
      Object.assign(esbuildOptions, JSON.parse(Deno.readTextFileSync(f)));
    } else if (a === "--sid") authMode = "sid";
    else if (a === "--pat") authMode = "pat";
    else if (a.startsWith("-")) {
      throw new Error(`unknown option: ${a}\n${usage}`);
    } else {
      entryPoints.push(toEntryPointUrl(a));
    }
  }

  if (entryPoints.length === 0) {
    console.error(usage);
    Deno.exitCode = 1;
    return;
  }

  const headers: Record<string, string> = {};
  if (authMode === "sid") {
    const raw = await promptSecret("session cookie (connect.sid): ");
    let cookie = raw.replace(/^cookie:\s*/i, "").trim();
    if (!/^connect\.sid=/.test(cookie) && !cookie.includes(";")) {
      cookie = `connect.sid=${cookie}`;
    }
    headers["Cookie"] = cookie;
  } else if (authMode === "pat") {
    const pat = await promptSecret("PAT (pat_...): ");
    headers["Authorization"] = `Bearer ${pat}`;
  }

  const { pages } = await buildCosense({
    entryPoints,
    esbuildOptions,
    importMap,
    headers,
  });
  const result = pages.length === 1
    ? pages[0].text
    : JSON.stringify(pages, null, 2);
  if (out) Deno.writeTextFileSync(out, result);
  else await Deno.stdout.write(new TextEncoder().encode(result));
}

if (import.meta.main) {
  main(Deno.args).catch((e) => {
    console.error((e as Error)?.stack ?? String(e));
    Deno.exitCode = 1;
  });
}
