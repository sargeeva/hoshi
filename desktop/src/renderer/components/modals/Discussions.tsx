import 'react-activity/dist/Dots.css';
import './styles/Discussions.css';

import {
  faArrowLeft,
  faArrowUpRightFromSquare,
  faComment,
  faHeart,
  faLock,
  faThumbtack,
} from '@fortawesome/free-solid-svg-icons';
import { faHeart as faHeartEmpty } from '@fortawesome/free-regular-svg-icons';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { useContext, useEffect, useMemo, useRef, useState } from 'react';
import Dots from 'react-activity/dist/Dots';
import toast from 'react-hot-toast';

import {
  canPost,
  commentHtml,
  deleteComment,
  ForumComment,
  ForumThread,
  ForumUser,
  getThreadComments,
  getThreads,
  postComment,
  ThreadSort,
  timeAgo,
  toggleHeart,
} from '../../../modules/anilist/threads';
import { ViewerIdContext } from '../../App';
import AniListWait from '../AniListWait';
import Select from '../Select';

const SORTS: { value: ThreadSort; label: string }[] = [
  { value: 'REPLIED_AT_DESC', label: 'Latest activity' },
  { value: 'REPLY_COUNT_DESC', label: 'Most replies' },
  { value: 'CREATED_AT_DESC', label: 'Newest' },
];

const ORDERS = [
  { value: 'old', label: 'Oldest first' },
  { value: 'new', label: 'Newest first' },
];

/** loads a list page by page; starts over when "key" changes */
const usePages = <T extends { id: number }>(
  key: string,
  load: (page: number) => Promise<{ items: T[]; more: boolean }>,
) => {
  const [items, setItems] = useState<T[]>([]);
  const [more, setMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const page = useRef(1);
  const run = useRef(0); // late answers for an earlier key are ignored

  const next = async () => {
    const current = run.current;
    setLoading(true);
    setFailed(false);
    try {
      const result = await load(page.current);
      if (current !== run.current) return;
      page.current += 1;
      // a new reply can push one onto the next page again
      setItems((list) => {
        const known = new Set(list.map((item) => item.id));
        return [...list, ...result.items.filter((item) => !known.has(item.id))];
      });
      setMore(result.more);
    } catch (error) {
      console.log('Loading discussions failed:', error);
      if (current !== run.current) return;
      setFailed(true);
    }
    setLoading(false);
  };

  useEffect(() => {
    run.current += 1;
    page.current = 1;
    setItems([]);
    setMore(false);
    next();
    return () => {
      run.current += 1;
    };
  }, [key]);

  const update = (id: number, patch: Partial<T>) =>
    setItems((list) => list.map((item) => (item.id === id ? { ...item, ...patch } : item)));

  return { items, more, loading, failed, next, update };
};

const PageEnd: React.FC<{
  loading: boolean;
  failed: boolean;
  more: boolean;
  label: string;
  onNext: () => void;
}> = ({ loading, failed, more, label, onNext }) => {
  if (loading)
    return (
      <div className="discussions-loading">
        <Dots />
        <AniListWait text="Loading from AniList..." />
      </div>
    );
  if (failed)
    return (
      <p className="discussions-message">
        Couldn't load this from AniList. <button onClick={onNext}>Try again</button>
      </p>
    );
  return more ? (
    <button className="discussions-more" onClick={onNext}>
      {label}
    </button>
  ) : null;
};

const Avatar: React.FC<{ user?: ForumUser }> = ({ user }) => (
  <span className="forum-avatar">
    {user?.avatar?.medium && <img src={user.avatar.medium} alt="" loading="lazy" />}
  </span>
);

/** formatted text; spoilers stay covered until they're clicked */
const Written: React.FC<{ html: string }> = ({ html }) => {
  const safe = useMemo(() => ({ __html: commentHtml(html) }), [html]);
  return (
    <div
      className="forum-text"
      onClick={(event) => {
        const spoiler = (event.target as HTMLElement).closest('.markdown_spoiler');
        if (!spoiler || spoiler.classList.contains('shown')) return;
        event.preventDefault();
        spoiler.classList.add('shown');
      }}
      dangerouslySetInnerHTML={safe}
    />
  );
};

const needSignIn = () => toast('Sign in to AniList first to heart and comment.', { id: 'forum-sign-in' });

const Heart: React.FC<{
  id: number;
  type: 'THREAD' | 'THREAD_COMMENT';
  liked: boolean;
  count: number;
  onChange: (state: { isLiked: boolean; likeCount: number }) => void;
}> = ({ id, type, liked, count, onChange }) => {
  const busy = useRef(false); // it's a toggle: a second one now would undo the first

  const toggle = async () => {
    if (!canPost()) {
      needSignIn();
      return;
    }
    if (busy.current) return;
    busy.current = true;
    onChange({ isLiked: !liked, likeCount: Math.max(0, count + (liked ? -1 : 1)) });
    try {
      onChange(await toggleHeart(id, type));
    } catch (error) {
      onChange({ isLiked: liked, likeCount: count });
      toast.error(`Your heart wasn't saved. ${(error as Error).message}`);
    }
    busy.current = false;
  };

  return (
    <button
      type="button"
      className={`heart ${liked ? 'on' : ''}`}
      aria-pressed={liked}
      title={liked ? 'Take your heart back' : 'Heart'}
      onClick={toggle}
    >
      <FontAwesomeIcon icon={liked ? faHeart : faHeartEmpty} /> {count}
    </button>
  );
};

/** unsent text, so leaving the page doesn't lose it */
const drafts = new Map<string, string>();

const Composer: React.FC<{
  threadId: number;
  replyTo?: ForumComment;
  onPosted: (comment: ForumComment) => void;
  onCancel?: () => void;
}> = ({ threadId, replyTo, onPosted, onCancel }) => {
  const key = `${threadId}-${replyTo?.id ?? ''}`;
  const [text, setTextState] = useState(() => drafts.get(key) ?? '');
  const [sending, setSending] = useState(false);
  const box = useRef<HTMLTextAreaElement>(null);
  const setText = (value: string) => {
    if (value) drafts.set(key, value);
    else drafts.delete(key);
    setTextState(value);
  };

  const post = async () => {
    if (sending || !text.trim()) return;
    setSending(true);
    try {
      const comment = await postComment(threadId, text.trim(), replyTo?.id);
      setText('');
      onPosted(comment);
    } catch (error) {
      toast.error(`Not posted. ${(error as Error).message}`);
    }
    setSending(false);
  };

  /** AniList hides what's between ~! and !~ */
  const spoiler = () => {
    const area = box.current;
    if (!area) return;
    const { selectionStart: from, selectionEnd: to } = area;
    setText(`${text.slice(0, from)}~!${text.slice(from, to)}!~${text.slice(to)}`);
    requestAnimationFrame(() => {
      area.focus();
      area.setSelectionRange(from + 2, to + 2);
    });
  };

  return (
    <div className="composer">
      <textarea
        ref={box}
        value={text}
        disabled={sending}
        autoFocus={!!replyTo}
        placeholder={replyTo ? `Reply to ${replyTo.user?.name ?? 'this comment'}...` : 'Write a comment...'}
        aria-label={replyTo ? 'Your reply' : 'Your comment'}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          event.stopPropagation(); // Esc leaves the box, not the page
          if (event.key === 'Escape') event.currentTarget.blur();
          if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) post();
        }}
      />
      <div className="composer-bar">
        <small>Posted publicly on AniList under your name.</small>
        <button type="button" onClick={spoiler} disabled={sending} title="Hide the selected text as a spoiler">
          Spoiler
        </button>
        {onCancel && (
          <button type="button" onClick={onCancel} disabled={sending}>
            Cancel
          </button>
        )}
        <button type="button" className="post" onClick={post} disabled={sending || !text.trim()}>
          {sending ? 'Posting...' : replyTo ? 'Reply' : 'Comment'}
        </button>
      </div>
    </div>
  );
};

const Comment: React.FC<{
  comment: ForumComment;
  threadId: number;
  locked: boolean;
  onCount: (change: number) => void;
  depth?: number;
}> = ({ comment, threadId, locked, onCount, depth = 0 }) => {
  const viewerId = useContext(ViewerIdContext);
  const [heart, setHeart] = useState({ isLiked: !!comment.isLiked, likeCount: comment.likeCount ?? 0 });
  const [added, setAdded] = useState<ForumComment[]>([]);
  const [replying, setReplying] = useState(false);
  const [deleting, setDeleting] = useState<'no' | 'ask' | 'busy' | 'done'>('no');
  const mine = !!viewerId && comment.user?.id === viewerId;

  const remove = async () => {
    setDeleting('busy');
    try {
      await deleteComment(comment.id);
      setDeleting('done');
      onCount(-1);
    } catch (error) {
      setDeleting('no');
      toast.error(`Not deleted. ${(error as Error).message}`);
    }
  };

  if (deleting === 'done') return null;
  return (
    <div className={`forum-comment ${depth ? 'reply' : ''} ${depth > 4 ? 'deep' : ''}`}>
      <div className="forum-by">
        <Avatar user={comment.user} />
        <strong>{comment.user?.name ?? 'Deleted user'}</strong>
        <span>{timeAgo(comment.createdAt)}</span>
      </div>
      <Written html={comment.comment} />
      <div className="forum-actions">
        <Heart
          id={comment.id}
          type="THREAD_COMMENT"
          liked={heart.isLiked}
          count={heart.likeCount}
          onChange={setHeart}
        />
        {!locked && (
          <button type="button" onClick={() => (canPost() ? setReplying(!replying) : needSignIn())}>
            Reply
          </button>
        )}
        {mine && deleting === 'no' && (
          <button type="button" onClick={() => setDeleting('ask')}>
            Delete
          </button>
        )}
        {mine && deleting !== 'no' && (
          <>
            <button type="button" className="danger" onClick={remove} disabled={deleting === 'busy'}>
              {deleting === 'busy' ? 'Deleting...' : 'Delete for good'}
            </button>
            {deleting === 'ask' && (
              <button type="button" onClick={() => setDeleting('no')}>
                Keep
              </button>
            )}
          </>
        )}
      </div>
      {replying && (
        <Composer
          threadId={threadId}
          replyTo={comment}
          onCancel={() => setReplying(false)}
          onPosted={(reply) => {
            setAdded((list) => [...list, reply]);
            setReplying(false);
            onCount(1);
          }}
        />
      )}
      {[...(comment.childComments ?? []), ...added].map((reply) => (
        <Comment
          key={reply.id}
          comment={reply}
          threadId={threadId}
          locked={locked}
          onCount={onCount}
          depth={depth + 1}
        />
      ))}
    </div>
  );
};

const Thread: React.FC<{
  thread: ForumThread;
  onBack: () => void;
  onChange: (patch: Partial<ForumThread>) => void;
}> = ({ thread, onBack, onChange }) => {
  const [order, setOrder] = useState('old');
  const [posted, setPosted] = useState<ForumComment[]>([]); // just now, by you
  const top = useRef<HTMLDivElement>(null);
  const locked = !!thread.isLocked;
  const comments = usePages<ForumComment>(`${thread.id}-${order}`, async (page) => {
    const result = await getThreadComments(thread.id, order === 'new', page);
    return { items: result.comments, more: result.more };
  });
  const count = (change: number) => onChange({ replyCount: Math.max(0, thread.replyCount + change) });
  // yours stay on top, also when a later page brings them along
  const others = comments.items.filter((comment) => !posted.some((own) => own.id === comment.id));

  useEffect(() => {
    top.current?.scrollIntoView({ block: 'nearest' });
  }, []);

  return (
    <div className="discussion" ref={top}>
      <div className="discussions-bar">
        <button className="thread-back" onClick={onBack}>
          <FontAwesomeIcon icon={faArrowLeft} /> All discussions
        </button>
        <a href={thread.siteUrl} target="_blank" rel="noopener noreferrer">
          Open on AniList <FontAwesomeIcon icon={faArrowUpRightFromSquare} />
        </a>
      </div>
      <h3>{thread.title}</h3>
      <div className="forum-by">
        <Avatar user={thread.user} />
        <strong>{thread.user?.name ?? 'Deleted user'}</strong>
        <span>{timeAgo(thread.createdAt)}</span>
      </div>
      <Written html={thread.body ?? ''} />
      <div className="forum-actions">
        <Heart id={thread.id} type="THREAD" liked={!!thread.isLiked} count={thread.likeCount} onChange={onChange} />
      </div>
      <div className="discussions-bar comments-bar">
        <h4>
          {thread.replyCount} {thread.replyCount === 1 ? 'comment' : 'comments'}
        </h4>
        {thread.replyCount > 1 && (
          <Select options={ORDERS} selectedValue={order} onChange={(value: any) => setOrder(value)} width={150} zIndex={5} />
        )}
      </div>
      {locked && (
        <p className="sign-in-note">
          <FontAwesomeIcon icon={faLock} /> This discussion is locked, so nobody can comment any more.
        </p>
      )}
      {!locked && !canPost() && <p className="sign-in-note">Sign in to AniList to comment.</p>}
      {!locked && canPost() && (
        <Composer
          threadId={thread.id}
          onPosted={(comment) => {
            setPosted((list) => [comment, ...list]);
            count(1);
          }}
        />
      )}
      {[...posted, ...others].map((comment) => (
        <Comment key={comment.id} comment={comment} threadId={thread.id} locked={locked} onCount={count} />
      ))}
      {!comments.loading && !comments.failed && comments.items.length + posted.length === 0 && (
        <p className="discussions-message">No comments yet.</p>
      )}
      <PageEnd {...comments} label="More comments" onNext={comments.next} />
    </div>
  );
};

/** "Discussions" on an anime's page: its AniList forum threads */
const Discussions: React.FC<{ animeId: number }> = ({ animeId }) => {
  const [sort, setSort] = useState<ThreadSort>('REPLIED_AT_DESC');
  const [open, setOpen] = useState<ForumThread | null>(null);
  const threads = usePages<ForumThread>(`${animeId}-${sort}`, async (page) => {
    const result = await getThreads(animeId, sort, page);
    return { items: result.threads, more: result.more };
  });

  if (open)
    return (
      <div className="discussions">
        <Thread
          thread={open}
          onBack={() => setOpen(null)}
          onChange={(patch) => {
            setOpen((current) => current && { ...current, ...patch });
            threads.update(open.id, patch);
          }}
        />
      </div>
    );

  return (
    <div className="discussions">
      <div className="discussions-bar">
        <p>From the AniList forum. Titles and comments can contain spoilers.</p>
        <Select options={SORTS} selectedValue={sort} onChange={(value: any) => setSort(value)} width={170} zIndex={5} />
      </div>
      {threads.items.map((thread) => (
        <button key={thread.id} className="thread-row" onClick={() => setOpen(thread)}>
          <Avatar user={thread.user} />
          <span className="thread-text">
            <strong>
              {thread.isSticky && <FontAwesomeIcon className="pin" icon={faThumbtack} />}
              {thread.title}
            </strong>
            <small>
              {thread.user?.name ?? 'Deleted user'} ·{' '}
              {thread.replyCount && thread.repliedAt
                ? `last reply ${timeAgo(thread.repliedAt)}`
                : timeAgo(thread.createdAt)}
            </small>
          </span>
          <span className="thread-count">
            {thread.likeCount > 0 && (
              <span className={thread.isLiked ? 'mine' : ''}>
                <FontAwesomeIcon icon={faHeart} /> {thread.likeCount}
              </span>
            )}
            <span>
              <FontAwesomeIcon icon={faComment} /> {thread.replyCount}
            </span>
          </span>
        </button>
      ))}
      {!threads.loading && !threads.failed && threads.items.length === 0 && (
        <p className="discussions-message">Nobody has started a discussion about this one yet.</p>
      )}
      <PageEnd {...threads} label="More discussions" onNext={threads.next} />
    </div>
  );
};

export default Discussions;
