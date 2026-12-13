// 유튜브 — yt-dlp로 제목 · 설명 · 자막만 받는다. 영상과 소리는 받지 않는다.
// 봇 확인이나 한도에 걸리면 뚫지 않는다: 나중에 다시 하고, 마지막에는 유튜브 공식 oEmbed의 제목만으로 넘긴다.
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CannotDo, TryLater } from "./errors.js";
import { run as realRun, type Run } from "./run.js";
import { emptySource, type Source } from "./source.js";

const ID = /^[A-Za-z0-9_-]{11}$/;

export function youtubeId(raw: string): string | null {
  const u = new URL(raw);
  const host = u.hostname.toLowerCase().replace(/^(www|m|music)\./, "");
  const id =
    host === "youtu.be"
      ? u.pathname.split("/")[1]
      : host === "youtube.com"
        ? u.pathname === "/watch"
          ? u.searchParams.get("v")
          : u.pathname.match(/^\/(?:shorts|live|embed)\/([^/]+)/)?.[1]
        : null;
  return id && ID.test(id) ? id : null;
}

type Tracks = Record<string, unknown>;
export type Info = {
  title?: string;
  channel?: string;
  uploader?: string;
  description?: string;
  duration?: number;
  language?: string | null;
  chapters?: { start_time: number; title: string }[] | null;
  subtitles?: Tracks;
  automatic_captions?: Tracks;
};

/** 어떤 자막을 받을지 — 사람이 단 것(원래 말 → 한국어 → 영어 → 아무거나), 없으면 자동 자막의 원래 말 */
export function pickCaption(info: Info): { lang: string; auto: boolean } | null {
  const safe = (tracks?: Tracks) => Object.keys(tracks ?? {}).filter((l) => /^[A-Za-z0-9-]+$/.test(l) && l !== "live_chat" && l !== "live-chat");
  const match = (langs: string[], want?: string | null) =>
    want ? (langs.find((l) => l === want) ?? langs.find((l) => l.split("-")[0] === want.split("-")[0])) : undefined;

  const manual = safe(info.subtitles);
  const byHand = match(manual, info.language) ?? match(manual, "ko") ?? match(manual, "en") ?? manual[0];
  if (byHand) return { lang: byHand, auto: false };

  const auto = safe(info.automatic_captions);
  const made = auto.find((l) => l.endsWith("-orig")) ?? match(auto, info.language) ?? match(auto, "ko") ?? match(auto, "en") ?? auto[0];
  return made ? { lang: made, auto: true } : null;
}

export function clock(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const h = Math.floor(s / 3600);
  const mm = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, "0");
  return h ? `${h}:${String(mm).padStart(2, "0")}:${ss}` : `${mm}:${ss}`;
}

const LINE_MS = 30_000;

/** 유튜브 json3 자막 → "[12:30] 말" 줄들. 30초쯤마다 줄을 나눠 시각을 남긴다. */
export function captionText(json3: string): string {
  const { events = [] } = JSON.parse(json3) as { events?: { tStartMs?: number; segs?: { utf8?: string }[] }[] };
  const lines: { at: number; words: string[] }[] = [];
  for (const e of events) {
    const said = (e.segs ?? []).map((s) => s.utf8 ?? "").join("").replace(/\s+/g, " ").trim();
    if (!said) continue;
    const at = e.tStartMs ?? 0;
    const line = lines.at(-1);
    if (line && at - line.at < LINE_MS) line.words.push(said);
    else lines.push({ at, words: [said] });
  }
  return lines.map((l) => `[${clock(l.at / 1000)}] ${l.words.join(" ")}`).join("\n");
}

const GONE = /video unavailable|private video|has been removed|does not exist|account .*terminated|members-only|join this channel/i;

function lastLine(stderr: string): string {
  return (stderr.trim().split("\n").at(-1) ?? "").replace(/^ERROR:\s*/, "").slice(0, 300);
}

type Deps = { run?: Run; fetch?: typeof fetch };

export async function fetchYoutube(id: string, { last }: { last: boolean }, { run = realRun, fetch: get = fetch }: Deps = {}): Promise<Source> {
  const base = ["--ignore-config", "--no-warnings", "--no-playlist", "--skip-download"];
  const dir = await mkdtemp(join(tmpdir(), "sob-digester-"));
  const source: Source = { ...emptySource(), videoId: id };
  try {
    const meta = await run("yt-dlp", [...base, "--dump-single-json", "--", `https://www.youtube.com/watch?v=${id}`], { timeoutMs: 90_000, cwd: dir });
    if (meta.code !== 0) {
      const reason = meta.timedOut ? "유튜브가 답하지 않음" : lastLine(meta.stderr);
      if (GONE.test(meta.stderr)) throw new CannotDo(`볼 수 없는 영상 — ${reason}`);
      if (!last) throw new TryLater(`유튜브 정보를 못 받음 — ${reason}`);
      return { ...source, ...(await oembed(id, get)), why_shallow: "유튜브가 막아 제목만 봄" };
    }

    const info = JSON.parse(meta.stdout) as Info;
    source.title = info.title ?? null;
    source.author = info.channel ?? info.uploader ?? null;
    source.description = info.description?.trim() || null;
    source.duration = info.duration ?? null;
    source.chapters = (info.chapters ?? []).map((c) => ({ at: c.start_time, title: c.title }));

    const pick = pickCaption(info);
    if (!pick) return { ...source, why_shallow: "자막이 없는 영상" };

    const infoFile = join(dir, "info.json");
    await writeFile(infoFile, meta.stdout);
    const subs = await run(
      "yt-dlp",
      [...base, "--load-info-json", infoFile, pick.auto ? "--write-auto-subs" : "--write-subs", "--sub-langs", pick.lang, "--sub-format", "json3", "-o", join(dir, "cap")],
      { timeoutMs: 90_000, cwd: dir },
    );
    const file = (await readdir(dir)).find((f) => f.endsWith(".json3"));
    const text = file ? captionText(await readFile(join(dir, file), "utf8")) : "";
    if (text) return { ...source, text: { method: "transcript", text: text.slice(0, 1_000_000) } };
    if (!last && !file) throw new TryLater(`자막을 못 받음 — ${subs.timedOut ? "유튜브가 답하지 않음" : lastLine(subs.stderr)}`);
    return { ...source, why_shallow: file ? "자막이 비어 있음" : "자막을 못 받음" };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function oembed(id: string, get: typeof fetch): Promise<Pick<Source, "title" | "author">> {
  try {
    const url = `https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(`https://www.youtube.com/watch?v=${id}`)}`;
    const res = await get(url, { signal: AbortSignal.timeout(15_000) });
    if (res.ok) {
      const data = (await res.json()) as { title?: string; author_name?: string };
      if (data.title) return { title: data.title, author: data.author_name ?? null };
    }
  } catch {
    // 아래에서 멈춘다
  }
  throw new CannotDo("유튜브가 막혀 제목도 못 받음");
}
