// apps/api/.env를 읽는다(TEST_DATABASE_URL). 없으면 DB 시험만 실패하고 나머지는 돈다.
try {
  process.loadEnvFile(".env");
} catch {
  // .env 없음
}
