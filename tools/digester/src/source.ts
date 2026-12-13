// 원문 가져오기 — 유튜브면 자막, 그 밖의 주소면 본문. 못 읽으면 제목 · 설명만(얕은 요약).
import type { SourceText } from "@sob/contract";
import { fetchArticle } from "./article.js";
import { fetchYoutube, youtubeId } from "./youtube.js";

export type Source = {
  title: string | null;
  /** 채널이나 사이트 이름 */
  author: string | null;
  description: string | null;
  /** 초 */
  duration: number | null;
  chapters: { at: number; title: string }[];
  /** 자막이나 본문. 없으면 얕은 요약 */
  text: SourceText | null;
  /** 유튜브면 영상 id — 시각을 누르면 그 자리로 가게 */
  videoId: string | null;
  /** 얕은 요약이 된 이유 */
  why_shallow: string | null;
};

export const emptySource = (): Source => ({
  title: null,
  author: null,
  description: null,
  duration: null,
  chapters: [],
  text: null,
  videoId: null,
  why_shallow: null,
});

/** last: 마지막 시도면 막혔을 때 더 미루지 않고 얻은 것만으로 넘긴다. */
export type FetchSource = (url: string, options: { last: boolean }) => Promise<Source>;

export const fetchSource: FetchSource = (url, options) => {
  const id = youtubeId(url);
  return id ? fetchYoutube(id, options) : fetchArticle(url);
};
