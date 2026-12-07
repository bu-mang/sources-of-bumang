// 적재 규약의 바탕 값들 — id, 시각, 짧은 이름, 갈래(축 · 주제 · 태그)
import { z } from "zod";

/** 기기에서 만드는 ULID. 26자 Crockford base32(대문자, I · L · O · U 없음). 시간순으로 정렬된다. */
export const Ulid = z
  .string()
  .regex(/^[0-7][0-9A-HJKMNP-TV-Z]{25}$/, { error: "ULID가 아님 (26자 대문자 Crockford base32)" });

/** 시간대를 꼭 붙인 ISO 시각. 예: 2026-12-07T08:41:02+09:00 */
export const Timestamp = z.iso.datetime({ offset: true, error: "시간대가 붙은 ISO 시각이 아님" });

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** 탐구 주제의 짧은 이름. 소문자 · 숫자 · 하이픈. 예: story-craft */
export const Slug = z.string().max(60).regex(SLUG, { error: "짧은 이름은 소문자 · 숫자 · 하이픈만 (예: story-craft)" });

/** 기기 이름. 예: phone, mac, mac-claude, mac-digester */
export const DeviceId = z.string().max(40).regex(SLUG, { error: "기기 이름은 소문자 · 숫자 · 하이픈만 (예: mac-digester)" });

/** http(s) 주소만 받는다. */
export const HttpUrl = z.url({ protocol: /^https?$/, error: "http(s) 주소가 아님" }).max(2048);

/** 축 다섯 — 고정. 바꾸면 규약 판(schema)을 올린다. */
export const AXES = ["목표", "영감", "마음", "생활", "커리어"] as const;
export const Axis = z.enum(AXES);

/** 자유 태그. 앞뒤 공백 없이 1~40자. */
export const Tag = z
  .string()
  .min(1)
  .max(40)
  .refine((t) => t.trim() === t, { error: "태그 앞뒤에 공백이 있음" });

/** 공개 범위. 블로그에는 blog로 표시한 것만 나간다. */
export const VISIBILITIES = ["private", "blog"] as const;
export const Visibility = z.enum(VISIBILITIES);

/** 같은 값이 두 번 들어가지 않는 목록 */
export function uniqueList<T extends z.ZodType>(item: T, max: number) {
  return z
    .array(item)
    .max(max)
    .refine((list) => new Set(list).size === list.length, { error: "같은 값이 두 번 있음" });
}

export const AxesList = uniqueList(Axis, AXES.length);
export const TopicsList = uniqueList(Slug, 10);
export const TagsList = uniqueList(Tag, 20);
