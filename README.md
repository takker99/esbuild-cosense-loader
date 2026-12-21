# esbuild-cosense-loader

[![JSR](https://jsr.io/badges/@takker/esbuild-cosense-loader)](https://jsr.io/@takker/esbuild-cosense-loader)
[![npm](https://img.shields.io/npm/v/@takker/esbuild-cosense-loader)](https://www.npmjs.com/package/@takker/esbuild-cosense-loader)
[![test](https://github.com/takker99/esbuild-cosense-loader/workflows/ci/badge.svg)](https://github.com/takker99/esbuild-cosense-loader/actions?query=workflow%3Aci)

An esbuild plugin / builder that takes Cosense (Scrapbox) page text as input and
replaces its code blocks with built output.

- Treat each code block in a page as a separate virtual file
- Entry points are page text URLs
  (`https://scrapbox.io/api/pages/<project>/<page>/text`) or code block URLs
  (`https://scrapbox.io/api/code/<project>/<page>/<block>`)
- Relative imports (`./b.ts`, `../<page>/b.ts`, `/api/code/...`) resolve to code
  block URLs in the same format
- `jsr:` / `npm:` specifiers are bridged to esm.sh, and other `https://` URLs
  are also loaded as remote modules
- Pass `importMap` (a Deno import map: `{ imports: {...} }`) to rewrite
  specifiers (a string/URL fetches the map; CLI: `--importmap <url|file>`)
- Built results are written back into the page text (the core library only
  returns text; writing to Cosense or converting to json data is left to the
  caller)

## Example

Input page text (a page written in Cosense notation):

```text
Greeting example

This page mixes TypeScript, TSX, and CSS.

code:main.ts
 import { greet } from "./greet.ts";
 console.log(greet("Cosense"));

code:greet.ts
 export function greet(name: string): string {
   return `Hello, ${name}!`;
 }

code:style.css
 .greeting {
   color: rebeccapurple;
   font-weight: bold;
 }

code:card.tsx
 const h = (tag: string, props: Record<string, string>, ...children: string[]) =>
   `<${tag} class="${props.className}">${children.join("")}</${tag}>`;
 export const Card = ({ name }: { name: string }) => (
   <div className="greeting">Hello, {name}!</div>
 );
```

Build it:

```ts ignore
const { pages } = await buildCosense({
  entryPoints: ["https://scrapbox.io/api/pages/example/greeting/text"],
  esbuildOptions: { minify: true, jsxFactory: "h" },
});
console.log(pages[0].text);
```

Output page text:

```text
Greeting example

This page mixes TypeScript, TSX, and CSS.

code:main.ts
 function e(o){return`Hello, ${o}!`}console.log(e("Cosense"));

code:greet.ts
 function t(r){return`Hello, ${r}!`}export{t as greet};

code:style.css
 .greeting{color:#639;font-weight:700}

code:card.tsx
 var r=(s,n,...i)=>`<${s} class="${n.className}">${i.join("")}</${s}>`,e=({name:s})=>r("div",{className:"greeting"},"Hello, ",s,"!");export{e as Card};
```

## Specification

- Every code block with a supported extension (`.ts`, `.mts`, `.cts`, `.tsx`,
  `.js`, `.mjs`, `.cjs`, `.jsx`, `.css`) is a build target. There is no rule to
  mark entry points
- Untitled blocks, blocks without an extension, and other languages are excluded
  from the build and **left untouched in the text**
- Code blocks with the same title (split blocks) are merged into one file. The
  built output is written to the first block; the remaining blocks are emptied
- Entry output names (stems) use the block title without its extension.
  TS-family entries output `.js`, and CSS outputs `.css`
- Outputs other than entries (code-splitting chunks, CSS imported by JS, source
  maps, etc.) are appended to the end of the page as new `code:<name>` blocks
- `sourcemap` uses linked maps only. Maps such as `.js.map` are emitted as new
  code blocks, and `sourceMappingURL` in outputs is rewritten to the
  `/api/code/...` URL of that block. Map `sources` point to the original block
  URLs
- Remote fetches retry 5xx / 429 / network errors up to 5 times via
  `@std/async/retry` (4xx fails immediately without retry)
- References between outputs (such as code-splitting chunks) are rewritten to
  relative paths based on the referencing code block URL (e.g. `./chunk.js`)
- The return value is the transformed page texts (`pages[].text`) and `warnings`
  / `metafile`

## Usage (Deno)

```ts ignore
import { buildCosense } from "@takker/esbuild-cosense-loader";

const { pages } = await buildCosense({
  entryPoints: ["https://scrapbox.io/api/pages/takker/some-page/text"],
  esbuildOptions: {
    minify: false,
    sourcemap: true,
    splitting: true,
    format: "esm",
  },
  // fetch, headers (for private projects)
});
console.log(pages[0].text);
```

To use only the esbuild plugin:

```ts ignore
import { build } from "npm:esbuild";
import { cosenseLoader } from "@takker/esbuild-cosense-loader";

await build({
  entryPoints: ["https://scrapbox.io/api/code/takker/page/a.ts"],
  bundle: true,
  write: false,
  plugins: [cosenseLoader()],
});
```

## CLI (local check script in this repository)

```
deno run -A cli.ts https://scrapbox.io/takker/<page> [--minify] [--sourcemap] [--splitting] [--format esm] [--out result.txt]
```

For private projects, add `--sid` (prompts for `connect.sid` with masked input)
or `--pat`. The prompt is written to stderr, so `... | tee out.txt` saves only
the result.

## Development

```
deno task check
deno task npm:build
```
