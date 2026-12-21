/**
 * Handle Cosense (Scrapbox) notation page text block by block.
 *
 * code:title
 *  body line
 *   indented body line
 *
 * - Header lines match `^<indent>code:<title>$`
 * - The body is a run of lines indented deeper than the header and ends at a completely empty line (`""`)
 * - Strip `header indent depth + 1` characters from the start of each body line
 *   (the code's own indentation remains; tabs and full-width spaces count as one character each)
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
  /** Title -> built code (written to the first block with the same title; later split blocks are emptied) */
  blockOutputs?: Map<string, string>;
  /** Blocks appended at the end of the page as `code:<title>` */
  newBlocks?: NewBlock[];
}

const CODE_HEADER = /^([ \t\u3000]*)code:(.*)$/;

/** Number of leading whitespace characters (space, tab, full-width space) = indentation depth */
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

/** Source formed by joining split blocks with the same title in order */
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
 * Replace block bodies and append new code blocks.
 *
 * Blocks that are not replaced (not build targets / not entries) keep their original bodies.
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
        // Keep blocks that are not build targets untouched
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
