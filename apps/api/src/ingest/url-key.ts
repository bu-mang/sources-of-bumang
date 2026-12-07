// 같은 URL 찾기용 열쇠. 원래 주소는 그대로 두고, 비교할 때만 이 열쇠를 쓴다.
const TRACKING = /^(utm_.+|fbclid|gclid|igshid|si)$/;
const YOUTUBE_HOSTS = new Set(["youtube.com", "music.youtube.com"]);

export function urlKey(raw: string): string {
  const u = new URL(raw);
  const host = u.hostname.toLowerCase().replace(/^(www\.|m\.)/, "");

  // 유튜브는 주소 모양이 여럿이라 영상 id로 모은다.
  if (host === "youtu.be") {
    const id = u.pathname.split("/")[1];
    if (id) return `youtube:${id}`;
  }
  if (YOUTUBE_HOSTS.has(host)) {
    const v = u.searchParams.get("v");
    if (u.pathname === "/watch" && v) return `youtube:${v}`;
    const m = u.pathname.match(/^\/(shorts|live|embed)\/([^/]+)/);
    if (m?.[2]) return `youtube:${m[2]}`;
  }

  // 그 밖: http/https · 조각(#) · 추적 파라미터 · 끝 슬래시는 무시하고, 파라미터는 정렬한다.
  for (const key of [...u.searchParams.keys()]) if (TRACKING.test(key)) u.searchParams.delete(key);
  u.searchParams.sort();
  const path = u.pathname.replace(/\/+$/, "");
  const port = u.port ? `:${u.port}` : "";
  return `${host}${port}${path}${u.search}`;
}
