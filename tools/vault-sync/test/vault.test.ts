import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { ApiError, DEVICE, isoNow, type Api } from "@sob/client";
import { checkEnvelope, ulidTime, type IngestResult, type ItemInput } from "@sob/contract";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { addToHeader, readDoc } from "../src/header.js";
import { batches, describe as report, pushVault } from "../src/push.js";
import { plist } from "../src/schedule.js";
import { planVault } from "../src/vault.js";

// 지어낸 글만 쓴다.
let root: string;
beforeEach(() => void (root = mkdtempSync(join(tmpdir(), "sob-vault-"))));
afterEach(() => rmSync(root, { recursive: true, force: true }));

function put(path: string, text: string) {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), text);
}
const read = (path: string) => readFileSync(join(root, path), "utf8");
const only = () => {
  const plan = planVault(root);
  expect(plan.problems).toEqual([]);
  expect(plan.files).toHaveLength(1);
  return plan.files[0]!;
};

/** id마다 마지막 내용을 기억하는 가짜 서버 — 새로 받음 · 이미 있음 · 새 판을 진짜처럼 답한다 */
function fakeServer() {
  const store = new Map<string, string>();
  const sent: ItemInput[][] = [];
  const api: Api = {
    async ingest(items) {
      const checked = checkEnvelope({ schema: 1, device: DEVICE, sent_at: isoNow(), items });
      expect(checked.ok && checked.items.every((i) => i.ok)).toBe(true);
      sent.push(items);
      return {
        results: items.map((item, index): IngestResult => {
          const id = (item as { id: string }).id;
          const before = store.get(id);
          const now = JSON.stringify(item);
          store.set(id, now);
          return { index, id, result: before === undefined ? "created" : before === now ? "exists" : "revised" };
        }),
      };
    },
    list: async () => ({ items: [], next_cursor: null }),
    get: () => Promise.reject(new Error("안 씀")),
  };
  return { api, sent, store };
}

describe("파일 → 기록", () => {
  it("폴더로 종류를, 첫 # 줄로 제목을 정한다", () => {
    put("sessions/2026-11-20-weekend-routine.md", "# 주말 루틴 다시 짜기\n\n## 상황\n- 쉬어도 쉰 것 같지 않다\n");
    expect(only().entry).toMatchObject({
      kind: "conversation",
      title: "주말 루틴 다시 짜기",
      body: "## 상황\n- 쉬어도 쉰 것 같지 않다",
      source: "sob-vault:sessions/2026-11-20-weekend-routine.md",
    });
  });

  it("머리말의 kind가 폴더를 이기고, 축 · 태그도 실린다", () => {
    put("sessions/a.md", "---\nkind: note\naxes: [생활]\ntags: [산책]\n---\n\n강가를 걸었다\n");
    expect(only().entry).toMatchObject({ kind: "note", axes: ["생활"], tags: ["산책"], title: "a", body: "강가를 걸었다" });
  });

  it("생긴 시각 — 이름의 날짜와 커밋한 날이 다르면 그날 0시, 같으면 커밋 시각", () => {
    put("sessions/2026-11-20-late.md", "# 늦게 커밋\n\n글");
    put("sessions/2026-11-22-same.md", "# 그날 커밋\n\n글");
    const env = { ...process.env, GIT_AUTHOR_DATE: "2026-11-22T22:40:00+09:00", GIT_COMMITTER_DATE: "2026-11-22T22:40:00+09:00" };
    const git = (...args: string[]) => execFileSync("git", ["-C", root, "-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args], { env, stdio: "ignore" });
    git("init");
    git("add", ".");
    git("commit", "--no-verify", "-m", "글");
    const [late, same] = planVault(root).files;
    expect(late!.entry.created_at).toMatch(/^2026-11-20T00:00:00/);
    expect(same!.entry.created_at).toBe("2026-11-22T22:40:00+09:00");
    expect(ulidTime(same!.entry.id)).toBe(Date.parse("2026-11-22T22:40:00+09:00"));
  });

  it("안내문과 점 폴더는 건너뛰고, 종류를 모르는 파일은 알려 준다", () => {
    put("CLAUDE.md", "# 안내");
    put(".cpf/log.md", "로그");
    put("misc/x.md", "글");
    const plan = planVault(root);
    expect(plan.files).toEqual([]);
    expect(plan.problems.map((p) => p.path)).toEqual(["misc/x.md"]);
  });

  it("한 파일이 잘못돼도 나머지는 간다 — 깨진 머리말 · 모르는 칸 · 공개 · 빈 글", () => {
    put("notes/ok.md", "괜찮은 글");
    put("notes/broken.md", "---\ntags: [a\n---\n글");
    put("notes/unknown.md", "---\nmood: 좋음\n---\n글");
    put("notes/public.md", "---\nvisibility: blog\n---\n글");
    put("notes/empty.md", "# 제목만\n");
    const plan = planVault(root);
    expect(plan.files.map((f) => f.path)).toEqual(["notes/ok.md"]);
    expect(plan.problems.map((p) => p.path)).toEqual(["notes/broken.md", "notes/empty.md", "notes/public.md", "notes/unknown.md"]);
  });

  it("베껴서 id가 같아진 두 파일은 둘 다 세운다", () => {
    const header = "---\nid: 01JFE0000000000000000000AA\n---\n";
    put("notes/a.md", `${header}하나`);
    put("notes/b.md", `${header}둘`);
    const plan = planVault(root);
    expect(plan.files).toEqual([]);
    expect(plan.problems).toHaveLength(2);
  });
});

describe("머리말 적기", () => {
  it("없으면 맨 위에 붙이고, 있으면 없는 칸만 더한다 — 나머지는 그대로", () => {
    const body = "# 제목\r\n\r\n본문  \n\n---\n\n끝";
    expect(addToHeader(body, { id: "X" })).toBe(`---\nid: X\n---\n\n${body}`);
    expect(addToHeader("---\n# 메모\ntags: [a]\n---\n글", { id: "X" })).toBe("---\nid: X\n# 메모\ntags: [a]\n---\n글");
  });

  it("본문 중간의 ---는 머리말이 아니다", () => {
    expect(readDoc("# 제목\n\n---\n\n글").hasHeader).toBe(false);
    expect(readDoc("---\ntitle: 가---\ntags: [a]\n---\n글")).toMatchObject({ header: { title: "가---", tags: ["a"] }, body: "글" });
  });
});

describe("보내기", () => {
  it("처음엔 새로, 다시 보내면 그대로, 고치면 새 판 — id는 파일에 남는다", async () => {
    const original = "# 목표\n\n- 책 열 권\n";
    put("goals.md", original);
    const s = fakeServer();
    const first = await pushVault(s.api, root);
    expect(first).toMatchObject({ created: ["goals.md"], headed: ["goals.md"], problems: [] });
    expect(read("goals.md").endsWith(`---\n\n${original}`)).toBe(true);

    const afterFirst = read("goals.md");
    expect(await pushVault(s.api, root)).toMatchObject({ created: [], revised: [], exists: ["goals.md"], headed: [] });
    expect(read("goals.md")).toBe(afterFirst);

    writeFileSync(join(root, "goals.md"), afterFirst.replace("열 권", "스무 권"));
    expect(await pushVault(s.api, root)).toMatchObject({ revised: ["goals.md"] });
    expect(s.store.size).toBe(1);
  });

  it("로그인이 안 돼 있으면 파일에 손대지 않는다", async () => {
    put("goals.md", "# 목표\n\n글");
    const api: Api = { ...fakeServer().api, list: () => Promise.reject(new ApiError("로그인이 안 돼 있음", null)) };
    await expect(pushVault(api, root)).rejects.toThrow("로그인");
    expect(read("goals.md")).toBe("# 목표\n\n글");
  });

  it("서버가 거절한 파일은 문제로 — 이유까지", async () => {
    put("goals.md", "# 목표\n\n글");
    const api: Api = { ...fakeServer().api, ingest: async () => ({ results: [{ index: 0, id: null, result: "rejected", reason: "지워진 기록" }] }) };
    expect(report(await pushVault(api, root))).toContain("✗ goals.md: 거절됨 — 지워진 기록");
  });

  it("묶음은 개수와 크기로 나눈다", () => {
    for (const n of [1, 2, 3, 4, 5]) put(`notes/${n}.md`, "가".repeat(100));
    const { files } = planVault(root);
    expect(batches(files, 1e9, 2).map((b) => b.length)).toEqual([2, 2, 1]);
    expect(batches(files, 10, 100).map((b) => b.length)).toEqual([1, 1, 1, 1, 1]);
  });
});

it("launchd 설정은 올바른 plist다", () => {
  const text = plist({ node: "/n", cli: "/a & b/cli.js", api: "http://127.0.0.1:3400", vault: "/v", log: "/l" });
  expect(execFileSync("plutil", ["-lint", "-"], { input: text, encoding: "utf8" })).toContain("OK");
});
