import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    setupFiles: ["./test/setup.ts"],
    // 시험 DB 하나를 같이 쓰므로 파일을 차례로 돌린다.
    fileParallelism: false,
    hookTimeout: 30_000,
  },
});
