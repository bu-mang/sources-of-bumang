// 글 — 주소를 열어 본문만 뽑는다. 이름을 밝히고(user-agent), 막으면 돌아선다.
import { lookup } from "node:dns/promises";
import { BlockList, isIP, isIPv4 } from "node:net";
import { Readability } from "@mozilla/readability";
import { parseHTML } from "linkedom";
import { CannotDo, TryLater } from "./errors.js";
import { emptySource, type Source } from "./source.js";

const USER_AGENT = "Mozilla/5.0 (compatible; sob-digester/1.0)";
const MAX_BYTES = 8 * 1024 * 1024;
const MAX_REDIRECTS = 5;
/** 이보다 짧으면 본문을 못 뽑은 것으로 본다(로그인 벽 · 자바스크립트로만 그리는 화면) */
const MIN_TEXT = 400;

// 집 안 주소 — 남의 글이 이 맥이나 공유기로 돌려보내도(리다이렉트) 열지 않는다.
const inside = new BlockList();
for (const [net, bits] of [["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.168.0.0", 16], ["224.0.0.0", 3]] as const) {
  inside.addSubnet(net, bits, "ipv4");
}
for (const [net, bits] of [["::", 127], ["fc00::", 7], ["fe80::", 10], ["ff00::", 8], ["64:ff9b::", 96]] as const) inside.addSubnet(net, bits, "ipv6");

export function isInside(ip: string): boolean {
  const v4 = ip.toLowerCase().startsWith("::ffff:") ? ip.slice(7) : ip;
  if (isIPv4(v4)) return inside.check(v4, "ipv4");
  return ip.toLowerCase().startsWith("::ffff:") || inside.check(ip, "ipv6");
}

type Deps = { fetch?: typeof fetch; resolve?: (host: string) => Promise<string[]> };
const resolveAll = async (host: string) => (await lookup(host, { all: true })).map((a) => a.address);

async function assertOutside(url: URL, resolve: (host: string) => Promise<string[]>): Promise<void> {
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new CannotDo("http(s) 주소가 아님");
  const host = url.hostname.replace(/^\[|\]$/g, "");
  let ips: string[];
  try {
    ips = isIP(host) ? [host] : await resolve(host);
  } catch {
    throw new TryLater(`주소를 찾지 못함 — ${host}`);
  }
  if (ips.length === 0 || ips.some(isInside)) throw new CannotDo("집 안 주소라 열지 않음");
}

async function open(start: string, { fetch: get = fetch, resolve = resolveAll }: Deps): Promise<{ res: Response; url: URL }> {
  let url = new URL(start);
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    await assertOutside(url, resolve);
    let res: Response;
    try {
      res = await get(url, {
        redirect: "manual",
        headers: { "user-agent": USER_AGENT, accept: "text/html,application/xhtml+xml,text/plain;q=0.8", "accept-language": "ko,en;q=0.8" },
        signal: AbortSignal.timeout(30_000),
      });
    } catch {
      throw new TryLater(`글을 열지 못함 — ${url.hostname}`);
    }
    const to = res.status >= 300 && res.status < 400 ? res.headers.get("location") : null;
    if (!to) return { res, url };
    await res.body?.cancel();
    url = new URL(to, url);
  }
  throw new CannotDo("주소가 계속 다른 곳으로 넘어감");
}

async function readLimited(res: Response): Promise<Buffer> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for await (const chunk of res.body ?? []) {
      size += chunk.length;
      if (size > MAX_BYTES) throw new CannotDo("글이 너무 큼(8MB 넘음)");
      chunks.push(chunk);
    }
  } catch (error) {
    if (error instanceof CannotDo) throw error;
    throw new TryLater("글을 받다가 끊김");
  }
  return Buffer.concat(chunks);
}

/** 한국 옛 사이트의 EUC-KR까지 — 머리말, 없으면 문서 안의 charset을 본다. */
export function decode(bytes: Buffer, contentType: string): string {
  const named = /charset=["']?([\w-]+)/i.exec(contentType)?.[1] ?? /<meta[^>]+charset=["']?([\w-]+)/i.exec(bytes.subarray(0, 4096).toString("latin1"))?.[1];
  try {
    return new TextDecoder(named ?? "utf-8").decode(bytes);
  } catch {
    return new TextDecoder("utf-8").decode(bytes);
  }
}

const BLOCKS = "p,div,section,article,h1,h2,h3,h4,h5,h6,li,blockquote,pre,tr,br,figcaption";
const tidy = (s: string) => s.replace(/[^\S\n]+/g, " ").replace(/ ?\n ?/g, "\n").replace(/\n{2,}/g, "\n\n").trim();

export function extract(html: string): Pick<Source, "title" | "author" | "description" | "text"> {
  const { document } = parseHTML(html);
  const meta = (...names: string[]) => {
    for (const name of names) {
      const value = document.querySelector(`meta[property="${name}"],meta[name="${name}"]`)?.getAttribute("content")?.trim();
      if (value) return value;
    }
    return null;
  };
  const title = meta("og:title", "twitter:title") ?? (document.querySelector("title")?.textContent?.trim() || null);
  const description = meta("og:description", "description", "twitter:description");
  const site = meta("og:site_name");

  let text = "";
  try {
    const article = new Readability(document as unknown as ConstructorParameters<typeof Readability>[0]).parse();
    if (article?.content) {
      const { document: body } = parseHTML(`<!doctype html><html><body>${article.content}</body></html>`);
      for (const block of body.querySelectorAll(BLOCKS)) block.append("\n");
      text = tidy(body.body.textContent ?? "");
    }
  } catch {
    // 본문을 못 뽑으면 제목 · 설명만
  }
  return { title, author: site, description, text: text.length >= MIN_TEXT ? { method: "article", text: text.slice(0, 1_000_000) } : null };
}

export async function fetchArticle(url: string, deps: Deps = {}): Promise<Source> {
  const { res } = await open(url, deps);
  if (res.status === 404 || res.status === 410) throw new CannotDo(`없는 글(${res.status})`);
  if (res.status === 408 || res.status === 429 || res.status >= 500) throw new TryLater(`사이트가 ${res.status}로 답함`);
  // 막는 사이트는 억지로 뚫지 않는다 — 제목도 모르면 부르는 쪽이 멈춘다.
  if (!res.ok) return { ...emptySource(), why_shallow: `사이트가 막음(${res.status})` };

  const type = res.headers.get("content-type") ?? "text/html";
  if (/text\/plain|text\/markdown/i.test(type)) {
    const text = tidy(decode(await readLimited(res), type)).slice(0, 1_000_000);
    return { ...emptySource(), text: text ? { method: "article", text } : null, why_shallow: text ? null : "글이 비어 있음" };
  }
  if (!/html/i.test(type)) {
    await res.body?.cancel();
    throw new CannotDo(`아직 못 읽는 형식 — ${type.split(";")[0]}`);
  }
  const found = extract(decode(await readLimited(res), type));
  return { ...emptySource(), ...found, why_shallow: found.text ? null : "본문을 뽑지 못함" };
}
