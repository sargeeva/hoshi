import DOMPurify from 'dompurify';
import Store from 'electron-store';

import { getOptions, makeRequest } from '../requests';

const STORE = new Store();

/** AniList forum threads about an anime: reading, hearting and commenting */

export interface ForumUser {
  id?: number;
  name: string;
  avatar?: { medium?: string };
}

export interface ForumThread {
  id: number;
  title: string;
  body?: string;
  replyCount: number;
  likeCount: number;
  isLiked?: boolean;
  isLocked?: boolean;
  isSticky?: boolean;
  createdAt: number;
  repliedAt?: number;
  siteUrl: string;
  user?: ForumUser;
}

export interface ForumComment {
  id: number;
  comment: string;
  likeCount: number;
  isLiked?: boolean;
  createdAt: number;
  user?: ForumUser;
  childComments?: ForumComment[] | null;
}

export type ThreadSort = 'REPLIED_AT_DESC' | 'REPLY_COUNT_DESC' | 'CREATED_AT_DESC';

const KEEP = 5 * 60 * 1000;
const answers = new Map<string, { at: number; data: any }>();

export const canPost = (): boolean => !!STORE.get('access_token');

const send = (query: string, variables: object, signedIn: boolean) =>
  makeRequest(
    'POST',
    'https://graphql.anilist.co',
    {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      ...(signedIn ? { Authorization: `Bearer ${STORE.get('access_token')}` } : {}),
    },
    getOptions(query, variables),
  );

const request = async (query: string, variables: object) => {
  const key = JSON.stringify([query, variables]);
  const known = answers.get(key);
  if (known && Date.now() - known.at < KEEP) return known.data;
  // signed in, AniList also says which ones you hearted
  const response = await send(query, variables, canPost()).catch((error) => {
    const status = error?.response?.status;
    // an expired sign-in must not stop you from reading
    if (canPost() && (status === 400 || status === 401)) return send(query, variables, false);
    throw error;
  });
  if (!response?.data) throw new Error('AniList did not answer');
  answers.set(key, { at: Date.now(), data: response.data });
  if (answers.size > 100) answers.delete(answers.keys().next().value!);
  return response.data;
};

/** changes something on your account; throws with AniList's own reason */
const change = async (query: string, variables: object) => {
  let response: any;
  try {
    response = await send(query, variables, true);
  } catch (error: any) {
    const reason = error?.response?.data?.errors?.[0];
    const details = Object.values(reason?.validation ?? {}).flat()[0];
    throw new Error(String(details ?? reason?.message ?? 'AniList did not answer'));
  }
  if (response?.errors?.length || !response?.data) {
    throw new Error(response?.errors?.[0]?.message ?? 'AniList did not answer');
  }
  answers.clear(); // what was loaded before is out of date now
  return response.data;
};

/** hearts it, or takes your heart back; AniList answers with how it is now */
export const toggleHeart = async (
  id: number,
  type: 'THREAD' | 'THREAD_COMMENT',
): Promise<{ isLiked: boolean; likeCount: number }> => {
  const { ToggleLikeV2 } = await change(
    `mutation($id: Int, $type: LikeableType) {
      ToggleLikeV2(id: $id, type: $type) {
        ... on Thread { isLiked likeCount }
        ... on ThreadComment { isLiked likeCount }
      }
    }`,
    { id, type },
  );
  return { isLiked: !!ToggleLikeV2?.isLiked, likeCount: ToggleLikeV2?.likeCount ?? 0 };
};

/** posts a comment, or a reply to one, under your name */
export const postComment = async (threadId: number, comment: string, replyTo?: number): Promise<ForumComment> => {
  const { SaveThreadComment } = await change(
    `mutation($threadId: Int, $comment: String${replyTo ? ', $replyTo: Int' : ''}) {
      SaveThreadComment(threadId: $threadId, comment: $comment${replyTo ? ', parentCommentId: $replyTo' : ''}) {
        id comment(asHtml: true) likeCount isLiked createdAt
        user { id name avatar { medium } }
      }
    }`,
    { threadId, comment, ...(replyTo ? { replyTo } : {}) },
  );
  return SaveThreadComment;
};

export const deleteComment = async (id: number) => {
  await change('mutation($id: Int) { DeleteThreadComment(id: $id) { deleted } }', { id });
};

export const getThreads = async (animeId: number, sort: ThreadSort, page: number) => {
  const { Page } = await request(
    `query($id: Int, $sort: [ThreadSort], $page: Int) {
      Page(page: $page, perPage: 20) {
        pageInfo { hasNextPage }
        threads(mediaCategoryId: $id, sort: $sort) {
          id title body(asHtml: true) replyCount likeCount isLiked isLocked isSticky createdAt repliedAt siteUrl
          user { id name avatar { medium } }
        }
      }
    }`,
    { id: animeId, sort: [sort], page },
  );
  return { threads: (Page?.threads ?? []) as ForumThread[], more: !!Page?.pageInfo?.hasNextPage };
};

export const getThreadComments = async (threadId: number, newestFirst: boolean, page: number) => {
  const { Page } = await request(
    `query($id: Int, $sort: [ThreadCommentSort], $page: Int) {
      Page(page: $page, perPage: 25) {
        pageInfo { hasNextPage }
        threadComments(threadId: $id, sort: $sort) {
          id comment(asHtml: true) likeCount isLiked createdAt childComments
          user { id name avatar { medium } }
        }
      }
    }`,
    { id: threadId, sort: [newestFirst ? 'ID_DESC' : 'ID'], page },
  );
  return { comments: (Page?.threadComments ?? []) as ForumComment[], more: !!Page?.pageInfo?.hasNextPage };
};

/**
 * What people wrote, made safe to show: only plain formatting, pictures,
 * videos and web links are let through. YouTube embeds become links.
 */
export const commentHtml = (html: string): string => {
  // an inert document: nothing in it loads or runs
  const page = new DOMParser().parseFromString(html ?? '', 'text/html');
  page.querySelectorAll('div.youtube').forEach((box) => {
    const id = /(?:v=|youtu\.be\/|^)([\w-]{11})/.exec(box.id)?.[1];
    const link = page.createElement('a');
    if (id) link.href = `https://www.youtube.com/watch?v=${id}`;
    link.textContent = id ? 'YouTube video' : '';
    box.replaceWith(link);
  });
  page.querySelectorAll('a').forEach((link) => {
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
  });
  page.querySelectorAll('img').forEach((image) => {
    image.setAttribute('loading', 'lazy');
    image.setAttribute('referrerpolicy', 'no-referrer');
  });
  page.querySelectorAll('video').forEach((video) => {
    ['autoplay', 'loop'].forEach((name) => video.removeAttribute(name));
    video.setAttribute('controls', '');
    video.setAttribute('preload', 'none');
  });
  return DOMPurify.sanitize(page.body.innerHTML, {
    ALLOWED_TAGS: [
      ...['p', 'br', 'hr', 'strong', 'b', 'em', 'i', 'del', 's', 'u', 'span', 'center', 'blockquote'],
      ...['ul', 'ol', 'li', 'pre', 'code', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'a', 'img', 'video', 'source'],
    ],
    ALLOWED_ATTR: [
      ...['href', 'src', 'alt', 'width', 'class', 'target', 'rel'],
      ...['loading', 'referrerpolicy', 'controls', 'preload'],
    ],
    ADD_URI_SAFE_ATTR: ['width', 'target', 'rel', 'loading', 'referrerpolicy', 'preload'],
    ALLOWED_URI_REGEXP: /^https?:\/\//i,
    ALLOW_DATA_ATTR: false,
    ALLOW_ARIA_ATTR: false,
  });
};

/** 1617461710 -> "3 years ago" */
export const timeAgo = (seconds: number): string => {
  const past = Math.max(0, Date.now() / 1000 - seconds);
  const units: [string, number][] = [
    ['year', 31536000],
    ['month', 2592000],
    ['day', 86400],
    ['hour', 3600],
    ['minute', 60],
  ];
  const unit = units.find(([, length]) => past >= length);
  if (!unit) return 'just now';
  const count = Math.floor(past / unit[1]);
  return `${count} ${unit[0]}${count === 1 ? '' : 's'} ago`;
};
