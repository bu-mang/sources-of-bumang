// 원문 가져오기 — 네트워크 없이, 지어낸 자막과 글로 본다.
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { decode, extract, fetchArticle, isInside } from "../src/article.js";
import { CannotDo, TryLater } from "../src/errors.js";
import type { Run } from "../src/run.js";
import { captionText, clock, fetchYoutube, pickCaption, youtubeId } from "../src/youtube.js";

const VID = "abcdefghijk";
const json3 = JSON.stringify({
  events: [
    { tStartMs: 0 },
    { tStartMs: 1200, segs: [{ utf8: "장면은" }, { utf8: " 욕망으로" }] },
    { tStartMs: 4000, segs: [{ utf8: "\n" }] },
    { tStartMs: 20_000, segs: [{ utf8: "바뀐다" }] },
    { tStartMs: 3_725_000, segs: [{ utf8: "끝" }] },
  ],
});

describe("유튜브", () => {
  it("주소 모양이 달라도 같은 영상 id, 채널 · 재생목록 · 다른 사이트는 아님", () => {
    for (const u of [`https://youtu.be/${VID}?si=x`, `https://m.youtube.com/watch?v=${VID}&t=3`, `https://www.youtube.com/shorts/${VID}`]) expect(youtubeId(u)).toBe(VID);
    for (const u of ["https://www.youtube.com/@someone", "https://youtube.com/playlist?list=PL1", `https://notyoutube.com/watch?v=${VID}`, "https://youtu.be/--exec"]) expect(youtubeId(u)).toBeNull();
  });

  it("사람이 단 자막 먼저, 없으면 자동 자막의 원래 말", () => {
    expect(pickCaption({ language: "ja", subtitles: { en: [], ja: [] } })).toEqual({ lang: "ja", auto: false });
    expect(pickCaption({ subtitles: { de: [], ko: [], live_chat: [] } })).toEqual({ lang: "ko", auto: false });
    expect(pickCaption({ subtitles: {}, automatic_captions: { ko: [], en: [], "en-orig": [] } })).toEqual({ lang: "en-orig", auto: true });
    expect(pickCaption({ subtitles: { live_chat: [] } })).toBeNull();
  });

  it("자막을 시각이 붙은 줄로 바꾼다", () => {
    expect(captionText(json3)).toBe("[0:01] 장면은 욕망으로 바뀐다\n[1:02:05] 끝");
    expect(clock(59.9)).toBe("0:59");
  });

  const info = { title: "지어낸 강의", channel: "가짜 채널", duration: 600, subtitles: { ko: [] } };
  const fakeYtdlp = (meta: { code: number; stdout?: string; stderr?: string }, caption: string | null): { run: Run; calls: string[][] } => {
    const calls: string[][] = [];
    const run: Run = async (_cmd, args, { cwd }) => {
      calls.push(args);
      if (args.includes("--dump-single-json")) return { stdout: "", stderr: "", timedOut: false, ...meta };
      if (caption !== null) await writeFile(join(cwd!, "cap.ko.json3"), caption);
      return { code: caption === null ? 1 : 0, stdout: "", stderr: caption === null ? "ERROR: HTTP Error 429" : "", timedOut: false };
    };
    return { run, calls };
  };

  it("자막이 있으면 깊게 읽고, 영상은 받지 않는다", async () => {
    const { run, calls } = fakeYtdlp({ code: 0, stdout: JSON.stringify(info) }, json3);
    const s = await fetchYoutube(VID, { last: false }, { run });
    expect(s).toMatchObject({ title: "지어낸 강의", videoId: VID, text: { method: "transcript" }, why_shallow: null });
    for (const args of calls) expect(args).toEqual(expect.arrayContaining(["--skip-download", "--ignore-config"]));
  });

  it("막히면 나중에, 마지막 시도면 얻은 것만으로 — 봇 확인은 뚫지 않는다", async () => {
    const noSubs = fakeYtdlp({ code: 0, stdout: JSON.stringify(info) }, null).run;
    await expect(fetchYoutube(VID, { last: false }, { run: noSubs })).rejects.toThrow(TryLater);
    expect(await fetchYoutube(VID, { last: true }, { run: noSubs })).toMatchObject({ title: "지어낸 강의", text: null, why_shallow: "자막을 못 받음" });

    const bot = fakeYtdlp({ code: 1, stderr: "ERROR: Sign in to confirm you're not a bot" }, null).run;
    await expect(fetchYoutube(VID, { last: false }, { run: bot })).rejects.toThrow(TryLater);
    const oembed = (async () => Response.json({ title: "제목만", author_name: "채널" })) as typeof fetch;
    expect(await fetchYoutube(VID, { last: true }, { run: bot, fetch: oembed })).toMatchObject({ title: "제목만", text: null });
  });

  it("지워진 영상은 바로 멈춘다", async () => {
    const gone = fakeYtdlp({ code: 1, stderr: "ERROR: [youtube] x: Video unavailable" }, null).run;
    await expect(fetchYoutube(VID, { last: false }, { run: gone })).rejects.toThrow(CannotDo);
  });
});

describe("글", () => {
  const para = "문장은 짧을수록 멀리 간다. 이 글은 시험을 위해 지어낸 것이다. ".repeat(6);
  const page = `<!doctype html><html><head><title>창 제목</title><meta property="og:title" content="지어낸 글"><meta name="description" content="설명"></head>
    <body><nav>메뉴</nav><article><h1>지어낸 글</h1><p>${para}</p><p>${para}</p><script>alert(1)</script></article></body></html>`;
  const outside = async () => ["93.184.216.34"];
  const serve = (res: () => Response) => (async () => res()) as unknown as typeof fetch;
  const html = (body: string, init: ResponseInit = {}) => new Response(body, { headers: { "content-type": "text/html; charset=utf-8" }, ...init });

  it("메뉴 · 스크립트를 빼고 본문만, 문단을 나눠 뽑는다", async () => {
    const s = await fetchArticle("https://example.com/a", { fetch: serve(() => html(page)), resolve: outside });
    expect(s).toMatchObject({ title: "지어낸 글", description: "설명", why_shallow: null, text: { method: "article" } });
    expect(s.text!.text).not.toMatch(/메뉴|alert/);
    expect(s.text!.text).toContain("\n");
  });

  it("본문이 거의 없으면 제목 · 설명만", () => {
    expect(extract("<html><head><title>앱</title></head><body><div id=root></div></body></html>")).toMatchObject({ title: "앱", text: null });
  });

  it("EUC-KR 글도 읽는다", () => {
    expect(decode(Buffer.from([0xc7, 0xd1, 0xb1, 0xdb]), "text/html; charset=euc-kr")).toBe("한글");
  });

  it("막힌 사이트는 얕게, 없는 글과 못 읽는 형식은 멈추고, 서버 탈은 나중에", async () => {
    const at = (res: () => Response) => fetchArticle("https://example.com/a", { fetch: serve(res), resolve: outside });
    expect(await at(() => html("", { status: 403 }))).toMatchObject({ text: null, why_shallow: "사이트가 막음(403)" });
    await expect(at(() => html("", { status: 404 }))).rejects.toThrow(CannotDo);
    await expect(at(() => new Response("%PDF", { headers: { "content-type": "application/pdf" } }))).rejects.toThrow(CannotDo);
    await expect(at(() => html("", { status: 503 }))).rejects.toThrow(TryLater);
  });

  it("집 안 주소는 열지 않는다 — 바로 적혔든, 이름으로 숨었든, 다른 글이 넘겨줬든", async () => {
    for (const ip of ["127.0.0.1", "10.1.2.3", "192.168.0.1", "169.254.169.254", "::1", "::", "fd00::1", "::ffff:127.0.0.1", "0.0.0.0"]) expect(isInside(ip)).toBe(true);
    for (const ip of ["93.184.216.34", "2606:4700::1111"]) expect(isInside(ip)).toBe(false);
    const asked: string[] = [];
    const get = (async (url: URL) => (asked.push(String(url)), new Response(null, { status: 302, headers: { location: "http://127.0.0.1:3400/entries" } }))) as unknown as typeof fetch;
    await expect(fetchArticle("https://example.com/a", { fetch: get, resolve: outside })).rejects.toThrow("집 안 주소");
    expect(asked).toEqual(["https://example.com/a"]);
    await expect(fetchArticle("http://[::1]:3400/", { fetch: get })).rejects.toThrow("집 안 주소");
    await expect(fetchArticle("http://2130706433/", { fetch: get })).rejects.toThrow("집 안 주소");
    await expect(fetchArticle("https://sneaky.example/", { fetch: get, resolve: async () => ["192.168.0.1"] })).rejects.toThrow("집 안 주소");
  });
});
