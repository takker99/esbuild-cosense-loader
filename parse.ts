/**
 * Cosense (scrapbox) 記法のページテキストを、コードブロック単位で扱う。
 *
 * code:title
 *  body line
 *   indented body line
 *
 * - ヘッダ行は `^<indent>code:<title>$`
 * - 本文はヘッダより深いインデントを持つ連続行で、完全な空行 (`""`) で終わる
 * - 本文1行の先頭からは「ヘッダのインデント深さ+1文字」を剥がす
 *   （コード自身の字下げは残る。タブ・全角スペースも1文字として数える）
 */

export interface CodeBlock {
  title: string;
  indent: string;
  headerIndex: number;
  bodyStart: number;
  bodyEnd: number;
  body: string[];
}

export interface ParsedPage {
  lines: string[];
  blocks: CodeBlock[];
}

export interface NewBlock {
  title: string;
  code: string;
}

export interface BuildResultChanges {
  /** タイトル -> ビルド結果コード（同じタイトルの最初のブロックに書き、以降の分割ブロックは空にする） */
  blockOutputs?: Map<string, string>;
  /** ページ末尾に `code:<title>` として足すブロック */
  newBlocks?: NewBlock[];
}

const CODE_HEADER = /^([ \t\u3000]*)code:(.*)$/;

/** 行頭の空白（半角space・タブ・全角space）の文字数 = インデントの深さ */
export function indentDepth(line: string): number {
  let n = 0;
  for (const ch of line) {
    if (ch === " " || ch === "\t" || ch === "\u3000") n++;
    else break;
  }
  return n;
}

export function parsePageText(text: string): ParsedPage {
  const lines = text.split("\n");
  const blocks: CodeBlock[] = [];
  let i = 0;
  while (i < lines.length) {
    const m = CODE_HEADER.exec(lines[i]);
    if (!m) {
      i++;
      continue;
    }
    const indent = m[1];
    const depth = indent.length;
    const title = m[2].trim();
    const body: string[] = [];
    let j = i + 1;
    while (
      j < lines.length && lines[j] !== "" && indentDepth(lines[j]) > depth
    ) {
      body.push(lines[j].slice(depth + 1));
      j++;
    }
    blocks.push({
      title,
      indent,
      headerIndex: i,
      bodyStart: i + 1,
      bodyEnd: j,
      body,
    });
    i = j;
  }
  return { lines, blocks };
}

/** 同じタイトルの分割ブロックを順に結合したソース */
export function mergedBody(
  blocks: readonly CodeBlock[],
  title: string,
): string {
  return blocks
    .filter((b) => b.title === title)
    .flatMap((b) => b.body)
    .join("\n");
}

export function splitLines(s: string): string[] {
  const t = s.endsWith("\n") ? s.slice(0, -1) : s;
  return t === "" ? [] : t.split("\n");
}

/**
 * ブロック本文の置換 + 新規コードブロックの追記。
 *
 * 置換対象でないブロック（ビルド対象外・entry でない）は元の本文をそのまま残す。
 */
export function applyBuildResult(
  parsed: ParsedPage,
  changes: BuildResultChanges = {},
): string {
  const { lines, blocks } = parsed;
  const blockOutputs = changes.blockOutputs ?? new Map<string, string>();
  const newBlocks = changes.newBlocks ?? [];

  const firstOfTitle = new Set<CodeBlock>();
  const seen = new Set<string>();
  for (const b of blocks) {
    if (!seen.has(b.title)) {
      seen.add(b.title);
      firstOfTitle.add(b);
    }
  }

  const hadTrailingNewline = lines.length > 0 && lines.at(-1) === "";
  const src = hadTrailingNewline ? lines.slice(0, -1) : lines.slice();

  const out: string[] = [];
  let bi = 0;
  let i = 0;
  while (i < src.length) {
    const block = blocks[bi];
    if (block && block.headerIndex === i) {
      out.push(src[i]);
      if (firstOfTitle.has(block) && blockOutputs.has(block.title)) {
        for (const l of splitLines(blockOutputs.get(block.title)!)) {
          out.push(block.indent + " " + l);
        }
      } else if (!blockOutputs.has(block.title)) {
        // ビルド対象でないブロックはそのまま残す
        for (let k = block.bodyStart; k < block.bodyEnd; k++) out.push(src[k]);
      }
      i = block.bodyEnd;
      bi++;
      continue;
    }
    out.push(src[i]);
    i++;
  }

  if (newBlocks.length > 0) {
    if (out.length > 0 && out.at(-1) !== "") out.push("");
    newBlocks.forEach((nb, idx) => {
      out.push(`code:${nb.title}`);
      for (const l of splitLines(nb.code)) out.push(" " + l);
      if (idx < newBlocks.length - 1) out.push("");
    });
  }

  return out.join("\n") + (hadTrailingNewline ? "\n" : "");
}
