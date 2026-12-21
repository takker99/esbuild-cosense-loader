/// <reference lib="deno.ns" />
import { build, emptyDir } from "@deno/dnt";

await emptyDir("./npm");

await build({
  entryPoints: [
    {
      name: ".",
      path: "./mod.ts",
    },
  ],
  outDir: "./npm",
  shims: { deno: "dev" },
  package: {
    // package.json properties
    name: "@takker/esbuild-cosense-loader",
    version: Deno.env.get("VERSION") ?? "0.0.0",
    description:
      "esbuild plugin / builder that treats Cosense (Scrapbox) code blocks as virtual source files",
    author: "takker99",
    license: "MIT",
    repository: {
      type: "git",
      url: "git+https://github.com/takker99/esbuild-cosense-loader.git",
    },
    homepage: "https://github.com/takker99/esbuild-cosense-loader#readme",
    bugs: {
      url: "https://github.com/takker99/esbuild-cosense-loader/issues",
    },
    keywords: [
      "scrapbox",
      "cosense",
      "esbuild",
      "bundler",
      "deno",
      "typescript",
    ],
    engines: {
      node: ">=18.0.0",
    },
  },
  // Don't run type checking during build to avoid Node.js compatibility issues
  typeCheck: false,
  declaration: "inline",
  compilerOptions: {
    lib: ["ESNext", "DOM", "DOM.Iterable"],
    target: "ES2023",
  },
  postBuild: async () => {
    await Deno.copyFile("LICENSE", "npm/LICENSE");
    await Deno.copyFile("README.md", "npm/README.md");
  },
});
