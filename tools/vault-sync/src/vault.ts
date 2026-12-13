// 보관소(sob-vault)의 md 파일들을 규약의 기록으로 바꾼다. 여기서는 읽기만 한다.
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { isoNow } from "@sob/client";
import { Entry, KINDS, Timestamp, newUlid, parseWith, type EntryInput, type Kind } from "@sob/contract";
import { addToHeader, readDoc, splitTitle } from "./header.js";

/** 폴더로 종류를 정한다. 머리말에 kind가 있으면 그게 이긴다. insight는 근거(sources)도 머리말에 있어야 한다. */
const FOLDER_KIND: Record<string, Kind> = {
  sessions: "conversation",
  career: "doc",
  chess: "doc",
  diary: "diary",
  notes: "note",
  insights: "insight",
};
const FILE_KIND: Record<string, Kind> = { "goals.md": "doc" };

/** 기록이 아니라 레포를 다루는 안내문 */
const NOT_RECORDS = new Set(["CLAUDE.md", "AGENTS.md", "README.md"]);

export type Planned = {
  path: string;
  entry: EntryInput;
  /** 머리말에 새로 적을 것이 있을 때만 — 파일의 새 내용 */
  newText?: string;
  oldText: string;
};
export type Problem = { path: string; reason: string };
export type Plan = { files: Planned[]; problems: Problem[] };

/** 보관소의 md 경로들(점으로 시작하는 폴더 · 심볼릭 링크 · 안내문은 뺀다). 이름순. */
export function listFiles(root: string, dir = ""): string[] {
  const out: string[] = [];
  for (const e of readdirSync(join(root, dir), { withFileTypes: true })) {
    if (e.name.startsWith(".") || e.name === "node_modules") continue;
    const path = dir ? `${dir}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...listFiles(root, path));
    else if (e.isFile() && e.name.endsWith(".md") && !NOT_RECORDS.has(e.name)) out.push(path);
  }
  return out.sort();
}

export function kindFor(path: string): Kind | undefined {
  return FILE_KIND[path] ?? (path.includes("/") ? FOLDER_KIND[path.split("/")[0]!] : undefined);
}

/** git에 처음 들어간 시각. 아직 커밋 안 했거나 git이 아니면 null */
function firstCommitAt(root: string, path: string): string | null {
  try {
    const out = execFileSync("git", ["-C", root, "log", "--follow", "--diff-filter=A", "--format=%aI", "--", path], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    return out.trim().split("\n").at(-1) || null;
  } catch {
    return null;
  }
}

/**
 * 생긴 시각 — 파일 이름의 날짜가 먼저다(상담 뒤 며칠 있다 커밋하는 일이 있다).
 * 그날 커밋했으면 커밋 시각을 쓰고, 아니면 그날 0시(시각은 모른다는 뜻).
 */
export function createdAt(root: string, path: string): string {
  const committed = firstCommitAt(root, path) ?? isoNow(statSync(join(root, path)).birthtime);
  const day = /(?:^|\/)(\d{4})-(\d{2})-(\d{2})[^/]*$/.exec(path);
  if (!day) return committed;
  const [, y, m, d] = day;
  if (committed.startsWith(`${y}-${m}-${d}`)) return committed;
  const midnight = new Date(Number(y), Number(m) - 1, Number(d));
  // 2026-13-40 같은 이름이면 날짜로 치지 않는다
  return midnight.getMonth() === Number(m) - 1 && midnight.getDate() === Number(d) ? isoNow(midnight) : committed;
}

function planFile(root: string, path: string): Planned {
  const oldText = readFileSync(join(root, path), "utf8");
  const { header, body: rawBody } = readDoc(oldText);

  const added: Record<string, string> = {};
  const kind = header.kind ?? kindFor(path);
  if (kind === undefined) throw new Error("종류를 모름 — 정해 둔 폴더가 아니면 머리말에 kind를 적어 주세요");
  if (!(KINDS as readonly unknown[]).includes(kind)) throw new Error(`kind는 ${KINDS.join(" · ")} 중 하나`);
  const created_at = header.created_at ?? createdAt(root, path);
  if (!Timestamp.safeParse(created_at).success) throw new Error("created_at이 시간대가 붙은 ISO 시각이 아님");
  const id = header.id ?? newUlid(Date.parse(created_at as string));
  if (header.id === undefined) added.id = id as string;
  if (header.kind === undefined) added.kind = kind as string;
  if (header.created_at === undefined) added.created_at = created_at as string;

  // 공개는 내가 따로 정한다 — 파일 한 줄로 블로그에 나가지 않게 한다(12-07 MCP 결정과 같은 선).
  if (header.visibility !== undefined && header.visibility !== "private") {
    throw new Error("vault-sync는 공개(blog)로 보내지 않음 — 머리말의 visibility를 빼 주세요");
  }

  const fromBody = header.title === undefined ? splitTitle(rawBody) : { body: rawBody.trim() };
  const body = fromBody.body || undefined;
  const title = header.title ?? fromBody.title ?? path.split("/").at(-1)!.replace(/\.md$/, "");
  const parsed = parseWith(Entry, {
    ...header,
    id,
    kind,
    created_at,
    title,
    ...(body === undefined ? {} : { body }),
    source: `sob-vault:${path}`,
  });
  if (!parsed.ok) throw new Error(`규약에 맞지 않음 — ${parsed.reason}`);

  const newText = addToHeader(oldText, added);
  return { path, entry: parsed.value, oldText, ...(newText === oldText ? {} : { newText }) };
}

export function planVault(root: string): Plan {
  const files: Planned[] = [];
  const problems: Problem[] = [];
  for (const path of listFiles(root)) {
    try {
      files.push(planFile(root, path));
    } catch (error) {
      problems.push({ path, reason: error instanceof Error ? error.message : String(error) });
    }
  }
  // 파일을 베껴 쓰면 id도 따라온다. 그대로 보내면 서로를 새 판으로 덮으니 둘 다 세운다.
  const sameId = (f: Planned) => files.filter((o) => o !== f && o.entry.id === f.entry.id);
  const clash = new Set(files.filter((f) => sameId(f).length > 0));
  for (const f of clash) {
    const others = sameId(f).map((o) => o.path);
    problems.push({ path: f.path, reason: `id가 ${others.join(", ")}와 같음 — 베껴 온 파일이면 머리말의 id를 지워 주세요` });
  }
  return { files: files.filter((f) => !clash.has(f)), problems };
}
