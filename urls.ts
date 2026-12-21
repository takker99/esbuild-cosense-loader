export const ORIGIN = "https://scrapbox.io";

export interface PageRef {
  project: string;
  page: string;
}

export interface CodeRef extends PageRef {
  block: string;
}

const dec = (s: string): string => {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
};

const enc = encodeURIComponent;

export function pageTextUrl(project: string, page: string): string {
  return `${ORIGIN}/api/pages/${enc(project)}/${enc(page)}/text`;
}

export function codeBlockUrl(
  project: string,
  page: string,
  block: string,
): string {
  return `${ORIGIN}/api/code/${enc(project)}/${enc(page)}/${enc(block)}`;
}

/** https://scrapbox.io/api/pages/<project>/<page>/text -> {project, page} */
export function parsePageTextUrl(url: string): PageRef | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  if (u.origin !== ORIGIN) return null;
  const segs = u.pathname.split("/").filter(Boolean).map(dec);
  if (segs[0] !== "api" || segs[1] !== "pages" || segs.at(-1) !== "text") {
    return null;
  }
  if (segs.length < 5) return null;
  return { project: segs[2], page: segs.slice(3, -1).join("/") };
}

/** https://scrapbox.io/api/code/<project>/<page>/<block> -> {project, page, block} */
export function parseCodeUrl(url: string): CodeRef | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  if (u.origin !== ORIGIN) return null;
  const segs = u.pathname.split("/").filter(Boolean).map(dec);
  if (segs[0] !== "api" || segs[1] !== "code" || segs.length < 5) return null;
  return {
    project: segs[2],
    page: segs.slice(3, -1).join("/"),
    block: segs.at(-1)!,
  };
}
