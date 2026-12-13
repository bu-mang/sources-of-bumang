// 일하는 순서 — 가짜 API · 가짜 Claude · 가짜 원문으로 본다. 모두 지어낸 값이다.
import { ApiError, WORKER_DEVICE, isoNow } from "@sob/client";
import { Ulid, checkEnvelope, type FinishRequest, type IngestResult, type ItemInput, type JobChoices, type JobView } from "@sob/contract";
import { describe, expect, it } from "vitest";
import { LOCKED, claude, type Ask } from "../src/claude.js";
import { CannotDo, ClaudeUnavailable, TryLater } from "../src/errors.js";
import { plist } from "../src/schedule.js";
import { emptySource, type Source } from "../src/source.js";
import { digestId, work, type Deps } from "../src/work.js";
import { classifySchema, clip, digestPrompt, plain, seconds } from "../src/write.js";

const ID = "01JFE0000000000000000000AA";
const none = { value: [], by: null };
const choices: JobChoices = { topics: [{ slug: "story-craft", title: "이야기 만들기", status: "active" }], tags: ["강의"] };
const job = (over: Partial<JobView> = {}, entry: Partial<JobView["entry"]> = {}): JobView => ({
  id: 1, task: "digest", attempt: 1, lease_until: "2026-12-14T00:00:00.000Z", ...over,
  entry: { id: ID, kind: "bookmark", title: null, url: "https://youtu.be/abcdefghijk", note: null, body: null, created_at: "2026-12-01T10:00:00.000Z", axes: none, topics: none, tags: none, ...entry },
});
const video: Source = { ...emptySource(), title: "지어낸 강의", duration: 600, videoId: "abcdefghijk", text: { method: "transcript", text: "[0:01] 안녕" } };
const answer = {
  one_line: "장면 전환 이야기", points: [{ text: "욕망이 바뀔 때 넘긴다", at: "2:05" }, { text: "지어낸 시각", at: "59:59" }],
  fit: null, worth: "part", worth_why: "2:05부터", axes: ["영감"], topics: ["story-craft"], tags: ["강의", "#연출", "강의"], new_topic: null,
};

function setup(jobs: JobView[], over: Partial<Deps> = {}, refuse?: string) {
  const sent: ItemInput[] = [];
  const finished: FinishRequest[] = [];
  const prompts: string[] = [];
  const ask: Ask = async ({ prompt, schema }) => (prompts.push(prompt), { value: schema.parse(answer) as never, model: "claude-test" });
  const deps: Deps = {
    api: {
      claim: async () => { const next = jobs.shift(); return next ? { job: next, choices } : { job: null, choices: null }; },
      ingest: async (items) => (sent.push(...items), { results: items.map((i, index) => ({ index, id: (i as { id: string }).id, result: refuse ? "rejected" : "created", reason: refuse })) as IngestResult[] }),
      finish: async (_id, req) => (finished.push(req), { state: req.outcome === "done" ? "done" : req.outcome === "give_up" ? "failed" : "queued" }),
    },
    ask, fetchSource: async () => video, goals: () => "지어낸 목표", ...over,
  };
  return { deps, sent, finished, prompts };
}
const throws = (error: Error) => async () => Promise.reject(error);

describe("북마크", () => {
  it("요약본과 분류를 규약대로 보내고, 원문은 일감과 함께 넘긴다", async () => {
    const t = setup([job()]);
    const report = await work(t.deps, { limit: 5 });
    expect(report).toMatchObject({ stopped: null, done: [{ result: "done", detail: "깊은 요약" }] });
    const checked = checkEnvelope({ schema: 1, device: WORKER_DEVICE, sent_at: isoNow(), items: t.sent });
    expect(checked.ok && checked.items.filter((i) => !i.ok)).toEqual([]);
    const [digest, ...events] = t.sent as any[];
    expect(digest).toMatchObject({ kind: "digest", id: digestId(ID), ref: ID, title: "지어낸 강의", depth: "deep", made_by: "claude-test" });
    expect(digest.body).toContain("- [2:05](https://youtu.be/abcdefghijk?t=125) 욕망이 바뀔 때 넘긴다");
    expect(digest.body).toContain("\n- 지어낸 시각"); // 영상 길이를 넘는 시각은 버린다
    expect(digest.body).toContain("## 나와 닿는 점\n없음");
    expect(events.map((e) => e.change)).toEqual([{ axes: ["영감"] }, { topics: ["story-craft"] }, { tags: ["강의", "연출"] }]);
    expect(t.finished).toEqual([{ outcome: "done", attempt: 1, source: video.text }]);
    expect(t.prompts[0]).toContain("지어낸 목표");
  });

  it("누가 이미 정한 칸은 건드리지 않는다 — 내가 비워 둔 칸도", async () => {
    const t = setup([job({}, { axes: { value: ["마음"], by: "me" }, topics: { value: [], by: "me" }, tags: { value: ["옛것"], by: "auto" } })]);
    await work(t.deps, { limit: 1 });
    expect(t.sent.map((i) => i.kind)).toEqual(["digest"]);
  });

  it("원문을 못 읽으면 얕은 요약, 제목조차 없으면 지어내지 않고 멈춘다", async () => {
    const shallow = setup([job()], { fetchSource: async () => ({ ...emptySource(), title: "제목만", why_shallow: "자막이 없는 영상" }) });
    await work(shallow.deps, { limit: 1 });
    expect(shallow.sent[0]).toMatchObject({ depth: "shallow", body: expect.stringContaining("얕은 요약 — 제목과 설명만 보고 썼다(자막이 없는 영상)") });
    expect(shallow.finished[0]).toEqual({ outcome: "done", attempt: 1 });

    const blank = setup([job()], { fetchSource: async () => ({ ...emptySource(), why_shallow: "사이트가 막음(403)" }) });
    await work(blank.deps, { limit: 1 });
    expect(blank.sent).toEqual([]);
    expect(blank.finished[0]).toMatchObject({ outcome: "give_up", error: "읽을 것이 없음 — 사이트가 막음(403)" });
  });

  it("마지막 시도인지 원문 쪽에 알려 준다", async () => {
    const seen: boolean[] = [];
    const t = setup([job({ attempt: 2 }), job({ attempt: 3 })], { fetchSource: async (_u, { last }) => (seen.push(last), video) });
    await work(t.deps, { limit: 5 });
    expect(seen).toEqual([false, true]);
  });
});

describe("분류만", () => {
  it("기록 본문으로 분류하고, 새 주제 제안은 사건의 메모로만 남긴다", async () => {
    const ask: Ask = async ({ schema }) => ({ value: schema.parse({ axes: ["마음"], topics: [], tags: [], new_topic: { title: "쉬는 법", why: "자주 나온다" } }) as never, model: "m" });
    const t = setup([job({ task: "classify" }, { kind: "conversation", url: null, body: "지어낸 상담" })], { ask });
    await work(t.deps, { limit: 1 });
    expect(t.sent).toMatchObject([{ kind: "event", type: "axes", change: { axes: ["마음"] }, note: "새 주제 제안: 쉬는 법 — 자주 나온다" }]);
  });

  it("없는 주제 이름은 답의 모양에서부터 막힌다", () => {
    const ok = { axes: [], topics: [], tags: [], new_topic: null };
    expect(classifySchema(choices).safeParse({ ...ok, topics: ["made-up"] }).success).toBe(false);
    expect(classifySchema({ topics: [], tags: [] }).safeParse({ ...ok, topics: ["made-up"] }).success).toBe(false);
  });
});

describe("실패", () => {
  it("나중에 될 일은 retry, 안 될 일은 give_up, 예상 못 한 오류도 나머지를 막지 않는다", async () => {
    const errors = [new TryLater("막힘"), new CannotDo("지워진 영상"), new Error("버그")];
    const t = setup([job(), job(), job(), job()], { fetchSource: async () => { const e = errors.shift(); if (e) throw e; return video; } });
    const report = await work(t.deps, { limit: 10 });
    expect(t.finished.map((f) => f.outcome)).toEqual(["retry", "give_up", "retry", "done"]);
    expect(report.done.map((d) => d.result)).toEqual(["later", "failed", "later", "done"]);
  });

  it("Claude를 못 쓰면 일감을 돌려놓고 그 자리에서 멈춘다", async () => {
    const t = setup([job(), job()], { ask: throws(new ClaudeUnavailable("사용 한도")) });
    const report = await work(t.deps, { limit: 10 });
    expect(report).toMatchObject({ stopped: "사용 한도", done: [{ result: "later" }] });
    expect(t.finished).toEqual([{ outcome: "release", attempt: 1, error: "사용 한도" }]);
  });

  it("SoB가 거절하면 이유를 남기고, 잠금을 잃었으면 넘어간다", async () => {
    const t = setup([job()], {}, "지워진 기록에는 요약본을 붙일 수 없음");
    expect((await work(t.deps, { limit: 1 })).done[0]).toMatchObject({ result: "failed" });
    expect(t.finished[0]?.outcome).toBe("give_up");
    const lost = setup([job()]);
    lost.deps.api.finish = throws(new ApiError("놓침", 409));
    expect((await work(lost.deps, { limit: 1 })).done[0]?.result).toBe("lost");
  });
});

describe("Claude", () => {
  const schema = classifySchema(choices);
  const value = { axes: ["마음"], topics: [], tags: [], new_topic: null };
  const reply = (over: object, code = 0) => ({ code, stdout: JSON.stringify({ structured_output: value, modelUsage: { "claude-x": {} }, ...over }), stderr: "", timedOut: false });

  it("도구 · 설정 · MCP · 스킬을 끄고, 글은 표준 입력으로만, 늘 개인 설정으로 부른다", async () => {
    let seen: any;
    const ask = claude(async (cmd, args, options) => ((seen = { cmd, args, options }), reply({})));
    expect(await ask({ system: "s", prompt: "비밀 글", schema })).toEqual({ value, model: "claude-x" });
    for (const flag of LOCKED) expect(seen.args).toContain(flag);
    expect(seen.args[seen.args.indexOf("--tools") + 1]).toBe("");
    expect(seen.args.join(" ")).not.toContain("비밀 글");
    expect(seen.options.input).toBe("비밀 글");
    expect(seen.options.env).toEqual({ CLAUDE_CONFIG_DIR: expect.stringMatching(/\.claude-personal$/) });
  });

  it("로그인 · 한도는 멈출 일, 틀린 모양은 다시 할 일", async () => {
    const at = (r: ReturnType<typeof reply>) => claude(async () => r)({ system: "s", prompt: "p", schema });
    await expect(at(reply({ is_error: true, result: "Not logged in · Please run /login", structured_output: null }, 1))).rejects.toThrow(ClaudeUnavailable);
    await expect(at(reply({ is_error: true, result: "You've hit your limit", structured_output: null }, 1))).rejects.toThrow(ClaudeUnavailable);
    await expect(at(reply({ structured_output: { axes: ["없는 축"] } }))).rejects.toThrow(TryLater);
  });
});

describe("다듬기", () => {
  it("요약본에 링크 · 이미지 · HTML을 심지 못한다", () => {
    expect(plain("좋다 ![x](https://evil.example/?q=1) [눌러](javascript:1)\n<img src=x>")).toBe("좋다 x 눌러 \\<img src=x>");
  });
  it("한 번 더 감싼 따옴표를 푼다", () => {
    expect(plain('이유인 \\"말하기 구조\\"가')).toBe('이유인 "말하기 구조"가');
  });
  it("시각은 모양과 길이가 맞을 때만", () => {
    expect([seconds("12:30", 800), seconds("1:02:05", null), seconds("12:30", 60), seconds("열두시", 800), seconds(null, 800)]).toEqual([750, 3725, null, null, null]);
  });
  it("긴 글은 가운데를 줄인다", () => {
    const { text, clipped } = clip("가".repeat(700) + "나".repeat(900) + "끝".repeat(300), 1000);
    expect(clipped).toBe(true);
    expect(text.startsWith("가".repeat(700))).toBe(true);
    expect(text.endsWith("끝".repeat(300))).toBe(true);
    expect(text).not.toContain("나");
  });
  it("자료를 감싼 꼬리표는 부를 때마다 바뀐다", () => {
    const tag = () => /<(source_[0-9a-f]+)>/.exec(digestPrompt(job().entry, video, choices, null).prompt)?.[1];
    expect(tag()).not.toBe(tag());
  });
  it("요약본 id는 북마크마다 하나, 올바른 ULID", () => {
    expect(digestId(ID)).toBe(digestId(ID));
    expect(Ulid.safeParse(digestId(ID)).success).toBe(true);
    expect(digestId("01JFE0000000000000000000BB")).not.toBe(digestId(ID));
  });
});

it("launchd 설정 — 세 시간마다 run, 비밀은 적지 않는다", () => {
  const text = plist({ node: "/n", cli: "/c & d", api: "https://sob.example", vault: "/v", log: "/l" });
  expect(text).toContain("<integer>10800</integer>");
  expect(text).toContain("/c &amp; d");
  expect(text).not.toMatch(/token|password/i);
});
