# esbuild-cosense-loader

[![JSR](https://jsr.io/badges/@takker/esbuild-cosense-loader)](https://jsr.io/@takker/esbuild-cosense-loader)
[![npm](https://img.shields.io/npm/v/@takker/esbuild-cosense-loader)](https://www.npmjs.com/package/@takker/esbuild-cosense-loader)
[![test](https://github.com/takker99/esbuild-cosense-loader/workflows/ci/badge.svg)](https://github.com/takker99/esbuild-cosense-loader/actions?query=workflow%3Aci)

Cosense（Scrapbox）のページテキストを esbuild
の入力にして、コードブロックをビルド結果に置き換える esbuild plugin / builder。

- 1 ページの複数コードブロックをそれぞれ別の仮想ファイルとみなす
- entrypoint はページテキスト URL
  (`https://scrapbox.io/api/pages/<project>/<page>/text`) かコードブロック URL
  (`https://scrapbox.io/api/code/<project>/<page>/<block>`)
- 相対 import (`./b.ts`, `../<page>/b.ts`, `/api/code/...`)
  は同じ形式のコードブロック URL に解決する
- `jsr:` / `npm:` は esm.sh に橋渡しし、その他の `https://`
  もリモートモジュールとして読み込む
- `importMap`（Deno の import map: `{ imports: {...} }`）を渡すと specifier
  を書き換えられる（文字列/URL を渡すと取得する。CLI は
  `--importmap <url|file>`）
- ビルド結果はページテキストに書き戻す（core はテキストを返すだけ。Cosense
  への書き込みや json data 化は利用側）

## 仕様

- ビルド対象は拡張子つきの TS/TSX/JS/JSX/CSS ブロック（`.ts`, `.mts`, `.cts`,
  `.tsx`, `.js`, `.mjs`, `.cjs`, `.jsx`, `.css`）すべて。entrypoint
  を明示する規約はない
- 無名ブロック・拡張子のないブロック・その他の言語はビルドから除外し、**テキストにはそのまま残す**
- 同じタイトルのコードブロック（分割ブロック）は 1
  ファイルに結合してビルドし、出力は最初のブロックに書き、2 番目以降は空欄にする
- entry の出力名（ステム）はブロックタイトルから拡張子を除いたもの。TS 系は
  `.js`、CSS は `.css` になる
- entry 以外の出力（code splitting の chunk、JS が import した CSS、source map
  など）は、ページ末尾に新しい `code:<名前>` ブロックとして足す
- `sourcemap` 有効時は linked のみ対応。`.js.map`
  などを新規コードブロックとして書き出し、出力側の `sourceMappingURL`
  をそのブロックの `/api/code/...` URL に差し替える。map の `sources`
  は元ブロックの URL
- リモート fetch は 5xx / 429 とネットワークエラーを `@std/async/retry`
  で最大5回リトライする（4xx はリトライせずそのまま失敗）
- 出力間の参照（code splitting の chunk など）は、コードブロック URL
  を基準にした相対パス（`./chunk.js`）に書き換える
- 返すのは変換後のページテキストの配列（`pages[].text`）と `warnings` /
  `metafile`

## Usage (Deno)

```ts ignore
import { buildCosense, cosenseLoader } from "@takker/esbuild-cosense-loader";

const { pages } = await buildCosense({
  entryPoints: ["https://scrapbox.io/api/pages/takker/some-page/text"],
  esbuildOptions: {
    minify: false,
    sourcemap: true,
    splitting: true,
    format: "esm",
  },
  // fetch, headers（認証が必要なプロジェクト向け）
});
console.log(pages[0].text);
```

esbuild の plugin だけを使いたい場合:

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

## CLI（動作確認用・リポジトリ内スクリプト）

```
deno run -A cli.ts https://scrapbox.io/takker/<page> [--minify] [--sourcemap] [--splitting] [--format esm] [--out result.txt]
```

非公開プロジェクトは `--sid`（`connect.sid` を端末でマスク入力）か `--pat`
を付ける。プロンプトは stderr に出るので、`... | tee out.txt`
で結果だけファイルに保存できる。

## Development

```
deno task check
deno task npm:build
```
