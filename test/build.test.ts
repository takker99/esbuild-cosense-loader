import { assert, assertEquals, assertMatch } from "@std/assert";
import { buildCosense, resolveImportMapSpecifier } from "../mod.ts";
import { parsePageText } from "../parse.ts";
import { codeBlockUrl, pageTextUrl } from "../urls.ts";
import type { FetchLike } from "../plugin.ts";

const PAGE_A = `PageA
hello

code:a.ts
 import { b } from "./b.ts";
 console.log(b);

code:b.ts
 export const b = 42;

code:style.css
 body { color: red; }

code:split.ts
 export const s1 = 1;

code:split.ts
 export const s2 = 2;

code:ignore.py
 print("py")

code:
 const x = 1;
`;

const PAGE_TAB = `Tabs
code:t.ts
 const x = 1;
\tif (x) {
\t  console.log(x);
\t}

code:root.ts
 import { b } from "/api/code/proj/PageA/b.ts";
 console.log(b);

code:ext.ts
 import "https://example.com/lib.js";
 console.log("ext");
`;

const PAGE_B = `Other
code:x.ts
 import { b } from "../PageA/b.ts";
 console.log(b, "x");
`;

const PAGE_DYN = `Dynamic
code:main.ts
 const m = await import("./dyn.ts");
 console.log(m);

code:dyn.ts
 export const d = 1;
`;

/** Mock fetch that responds only to page texts (code URLs cause the loader to fetch page text) */
function mockFetch(
  pages: Record<string, string>,
  log: string[] = [],
): FetchLike {
  return (url: string): Promise<Response> => {
    log.push(url);
    const body = pages[url];
    if (body !== undefined) {
      return Promise.resolve(new Response(body, { status: 200 }));
    }
    return Promise.resolve(new Response("not found", { status: 404 }));
  };
}

function fixture(): Record<string, string> {
  const pages: Record<string, string> = {};
  pages[pageTextUrl("proj", "PageA")] = PAGE_A;
  pages[pageTextUrl("proj", "Other")] = PAGE_B;
  pages[pageTextUrl("proj", "Dynamic")] = PAGE_DYN;
  pages[pageTextUrl("proj", "Tabs")] = PAGE_TAB;
  return pages;
}

function blocksOf(text: string) {
  const parsed = parsePageText(text);
  const groups = new Map<string, ReturnType<typeof parsePageText>["blocks"]>();
  for (const b of parsed.blocks) {
    const list = groups.get(b.title) ?? [];
    list.push(b);
    groups.set(b.title, list);
  }
  return { parsed, groups };
}

Deno.test("page text entrypoint replaces buildable code blocks", async () => {
  const pages = fixture();
  const res = await buildCosense({
    entryPoints: [pageTextUrl("proj", "PageA")],
    fetch: mockFetch(pages),
    esbuildOptions: { minify: false },
  });
  assertEquals(res.pages.length, 1);
  const text = res.pages[0].text;
  const { groups } = blocksOf(text);

  // a.ts: ./b.ts is inlined and the import disappears
  const a = groups.get("a.ts")![0].body.join("\n");
  assert(!a.includes("import"), `a.ts still has import:\n${a}`);
  assert(a.includes("42"), `a.ts does not contain 42:\n${a}`);

  // b.ts: built JS
  const b = groups.get("b.ts")![0].body.join("\n");
  assert(
    b.includes("42") && !b.includes("export const"),
    `b.ts not built:\n${b}`,
  );

  // css
  const css = groups.get("style.css")![0].body.join("\n");
  assert(css.includes("color: red"), `style.css not built:\n${css}`);

  // Unsupported languages and untitled blocks are left untouched
  assertEquals(groups.get("ignore.py")![0].body.join("\n"), `print("py")`);
  assertEquals(groups.get("")![0].body.join("\n"), `const x = 1;`);

  // split.ts: two blocks are merged into one file -> written to the first; the second becomes empty
  const [s1, s2] = groups.get("split.ts")!;
  const joined = s1.body.join("\n");
  assert(
    joined.includes("s1") && joined.includes("s2"),
    `split.ts output:\n${joined}`,
  );
  assertEquals(s2.body, [], "second split block should be empty");
});

Deno.test("sourcemap creates a new code block and links to it", async () => {
  const pages = fixture();
  const res = await buildCosense({
    entryPoints: [pageTextUrl("proj", "PageA")],
    fetch: mockFetch(pages),
    esbuildOptions: { minify: false, sourcemap: true },
  });
  const text = res.pages[0].text;
  const { groups } = blocksOf(text);

  const a = groups.get("a.ts")![0].body.join("\n");
  assertMatch(
    a,
    /sourceMappingURL=https:\/\/scrapbox\.io\/api\/code\/proj\/PageA\/a\.js\.map/,
    `a.ts sourceMappingURL:\n${a}`,
  );

  const mapBlock = groups.get("a.js.map");
  assert(mapBlock, "a.js.map block should exist");
  const map = JSON.parse(mapBlock![0].body.join("\n"));
  assertEquals(map.version, 3);
  assert(Array.isArray(map.sources));
  assert(
    map.sources.every((s: string) => !s.startsWith("cosense")),
    `map sources still have namespace prefix: ${JSON.stringify(map.sources)}`,
  );
});

Deno.test("cross-page relative import resolves to a code block of another page", async () => {
  const pages = fixture();
  const res = await buildCosense({
    entryPoints: [pageTextUrl("proj", "Other")],
    fetch: mockFetch(pages),
    esbuildOptions: { minify: false },
  });
  const { groups } = blocksOf(res.pages[0].text);
  const x = groups.get("x.ts")![0].body.join("\n");
  assert(x.includes("42"), `x.ts did not inline ../PageA/b.ts:\n${x}`);
});

Deno.test("tab-prefixed body lines, root-relative imports and external URLs", async () => {
  const pages = fixture();
  const parsed = parsePageText(pages[pageTextUrl("proj", "Tabs")]);
  const tBlock = parsed.blocks.find((b) => b.title === "t.ts")!;
  assertEquals(tBlock.body, [
    "const x = 1;",
    "if (x) {",
    "  console.log(x);",
    "}",
  ]);

  const res = await buildCosense({
    entryPoints: [pageTextUrl("proj", "Tabs")],
    fetch: mockFetch(pages),
    esbuildOptions: { minify: false, external: ["https://example.com/*"] },
  });
  const { groups } = blocksOf(res.pages[0].text);
  const root = groups.get("root.ts")![0].body.join("\n");
  assert(
    root.includes("42"),
    `root.ts did not resolve /api/code/... :\n${root}`,
  );
  const ext = groups.get("ext.ts")![0].body.join("\n");
  assert(
    ext.includes("https://example.com/lib.js"),
    `ext import should stay external:\n${ext}`,
  );
});

Deno.test("import map rewrites exact and prefixed specifiers", async () => {
  const map = {
    imports: {
      "jsr:foo@1": "https://example.com/mapped.js",
      "jsr:bar/": "https://example.com/bar/",
    },
  };
  assertEquals(
    resolveImportMapSpecifier("jsr:foo@1", map),
    "https://example.com/mapped.js",
  );
  assertEquals(
    resolveImportMapSpecifier("jsr:bar/mod.js", map),
    "https://example.com/bar/mod.js",
  );
  assertEquals(resolveImportMapSpecifier("jsr:other", map), null);

  const pages = fixture();
  pages["https://example.com/mapped.js"] = "export const v = 7;";
  pages[pageTextUrl("proj", "Mapped")] = `Mapped
code:m.ts
 import { v } from "jsr:foo@1";
 console.log(v);

code:w.ts
 import { w } from "./wrapped.ts";
 console.log(w);

code:mapped.ts
 export const w = 9;

code:wrapped.ts
 throw new Error("this block must not be loaded");
`;
  const mapWithUrlKey = {
    imports: {
      ...map.imports,
      [codeBlockUrl("proj", "Mapped", "wrapped.ts")]: codeBlockUrl(
        "proj",
        "Mapped",
        "mapped.ts",
      ),
    },
  };
  const res = await buildCosense({
    entryPoints: [pageTextUrl("proj", "Mapped")],
    fetch: mockFetch(pages),
    importMap: mapWithUrlKey,
    esbuildOptions: { minify: false },
  });
  const { groups } = blocksOf(res.pages[0].text);
  const m = groups.get("m.ts")![0].body.join("\n");
  assert(m.includes("7"), `import map mapping not applied:\n${m}`);
  const w = groups.get("w.ts")![0].body.join("\n");
  assert(w.includes("9"), `URL-key import map mapping not applied:\n${w}`);
});

Deno.test("retries 5xx responses but not 4xx", async () => {
  const pages = fixture();
  let calls = 0;
  const flaky: FetchLike = (url) => {
    calls++;
    if (calls === 1) {
      return Promise.resolve(new Response("err", { status: 503 }));
    }
    return mockFetch(pages)(url);
  };
  const res = await buildCosense({
    entryPoints: [pageTextUrl("proj", "PageA")],
    fetch: flaky,
    esbuildOptions: { minify: false },
  });
  assertEquals(res.pages.length, 1);
  assertEquals(calls, 2);

  let notFoundCalls = 0;
  const missing: FetchLike = () => {
    notFoundCalls++;
    return Promise.resolve(new Response("not found", { status: 404 }));
  };
  let threw = false;
  try {
    await buildCosense({
      entryPoints: [pageTextUrl("proj", "Missing")],
      fetch: missing,
    });
  } catch {
    threw = true;
  }
  assert(threw);
  assertEquals(notFoundCalls, 1);
});

Deno.test("CSS imported by a JS entry is emitted as a new code block", async () => {
  const pages = fixture();
  pages[pageTextUrl("proj", "WithCss")] = `WithCss
code:app.ts
 import "./s.css";
 console.log("app");

code:s.css
 body { color: blue; }
`;
  const res = await buildCosense({
    entryPoints: [codeBlockUrl("proj", "WithCss", "app.ts")],
    fetch: mockFetch(pages),
    esbuildOptions: { minify: false },
  });
  const { parsed, groups } = blocksOf(res.pages[0].text);
  const app = groups.get("app.ts")![0].body.join("\n");
  assert(!app.includes("./s.css"), `css import should be removed:\n${app}`);
  const cssBlock = parsed.blocks.find((b) =>
    b.title.endsWith(".css") && b.title !== "s.css"
  );
  assert(
    cssBlock,
    `no css block emitted; blocks=${parsed.blocks.map((b) => b.title)}`,
  );
  assert(
    cssBlock!.body.join("\n").includes("color"),
    "emitted css block should contain css",
  );
});

Deno.test("multiple page entrypoints produce transformed pages in order", async () => {
  const pages = fixture();
  pages[pageTextUrl("proj", "PageC")] = `PageC
code:c.ts
 export const c = 1;
`;
  const res = await buildCosense({
    entryPoints: [pageTextUrl("proj", "PageA"), pageTextUrl("proj", "PageC")],
    fetch: mockFetch(pages),
    esbuildOptions: { minify: false },
  });
  assertEquals(res.pages.map((p) => p.title), ["PageA", "PageC"]);
  const pageC = blocksOf(res.pages[1].text).groups.get("c.ts")![0].body.join(
    "\n",
  );
  assert(
    pageC.includes("1") && !pageC.includes("export const"),
    `PageC not built:\n${pageC}`,
  );
});

Deno.test("code block URL entry with code splitting emits chunk as new code block", async () => {
  const pages = fixture();
  const res = await buildCosense({
    entryPoints: [codeBlockUrl("proj", "Dynamic", "main.ts")],
    fetch: mockFetch(pages),
    esbuildOptions: {
      minify: false,
      splitting: true,
      format: "esm",
      sourcemap: false,
    },
  });
  const { parsed, groups } = blocksOf(res.pages[0].text);
  const main = groups.get("main.ts")![0].body.join("\n");
  assert(main.includes("import("), `main.ts dynamic import:\n${main}`);
  // New blocks (other than main.ts and dyn.ts) include the chunk
  const extra = parsed.blocks.map((b) => b.title).filter((t) =>
    !["main.ts", "dyn.ts"].includes(t)
  );
  assert(
    extra.length >= 1,
    `no chunk block emitted; blocks=${parsed.blocks.map((b) => b.title)}`,
  );
  assert(extra.some((t) => t.endsWith(".js")), `chunk titles: ${extra}`);
  const chunk = extra.find((t) => t.endsWith(".js"))!;
  // The dynamic import pointing to the chunk is rewritten to a relative path based on the code block URL
  assert(
    main.includes(`import("./${chunk}")`),
    `chunk import was not rewritten; main=\n${main}\nchunk=${chunk}`,
  );
});
