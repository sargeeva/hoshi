import axios from 'axios';

const ANILIST = 'https://graphql.anilist.co';

/**
 * AniList allows about 30 requests a minute per connection. Requests queue
 * here so what the user is waiting for goes first, and so running out never
 * costs more than the time AniList really asks for.
 *
 * 'background' work (season dropdown, recommendations) leaves the last few
 * requests of each minute to the user.
 */
export type RequestPriority = 'user' | 'background';

const LIMIT = 30;
const WINDOW = 60 * 1000;
const RESERVED = 8;
const MAX_PARALLEL = 5;

interface Job {
  send: () => Promise<any>;
  resolve: (value: any) => void;
  reject: (error: unknown) => void;
  retried?: boolean;
}

const queues: Record<RequestPriority, Job[]> = { user: [], background: [] };
let remaining = LIMIT;
let windowEnd = 0; // when the allowance should be full again (our estimate)
let lockedUntil = 0; // AniList said to come back then
let running = 0;
let timer: ReturnType<typeof setTimeout> | null = null;

/** seconds until AniList takes requests again (0: it takes them now) */
export const getAniListWait = (): number =>
  Math.max(0, Math.ceil((lockedUntil - Date.now()) / 1000));

const wakeAt = (time: number) => {
  if (timer) clearTimeout(timer);
  timer = setTimeout(
    () => {
      timer = null;
      pump();
    },
    Math.max(50, time - Date.now()),
  );
};

const readAllowance = (headers: any) => {
  const left = parseInt(headers?.['x-ratelimit-remaining'], 10);
  if (Number.isNaN(left)) return;
  // more than before: a new minute has started
  if (left > remaining || Date.now() > windowEnd) windowEnd = Date.now() + WINDOW;
  remaining = left;
};

/** ms to wait after a refusal */
const refusedFor = (headers: any): number => {
  const seconds = parseInt(headers?.['retry-after'], 10);
  const reset = parseInt(headers?.['x-ratelimit-reset'], 10);
  let wait = windowEnd - Date.now();
  if (seconds > 0) wait = seconds * 1000;
  else if (reset > 0) wait = reset * 1000 - Date.now();
  return Math.min(Math.max(wait, 3000), WINDOW + 5000);
};

const run = async (job: Job, priority: RequestPriority) => {
  running += 1;
  try {
    const response = await job.send();
    readAllowance(response.headers);
    job.resolve(response.data);
  } catch (error) {
    const { response, code } = error as { response?: { status: number; headers: any }; code?: string };
    // some web views hide a refusal behind a plain "network error"
    // (not a timeout: that one may have arrived, and a comment must not post twice)
    const hidden = !response && code !== 'ECONNABORTED' && remaining <= 1 && !job.retried;
    if (response?.status === 429 || hidden) {
      job.retried = true;
      remaining = 0;
      lockedUntil = Math.max(lockedUntil, Date.now() + refusedFor(response?.headers));
      queues[priority].unshift(job);
    } else {
      readAllowance(response?.headers);
      job.reject(error);
    }
  } finally {
    running -= 1;
    pump();
  }
};

function pump() {
  while (queues.user.length || queues.background.length) {
    const now = Date.now();
    if (now < lockedUntil) {
      wakeAt(lockedUntil);
      return;
    }
    if (windowEnd && now >= windowEnd && remaining < LIMIT && now >= lockedUntil + 1000) {
      remaining = LIMIT; // the next answer corrects this if it's wrong
      windowEnd = now + WINDOW;
    }
    if (running >= MAX_PARALLEL) return; // continues when one finishes
    const free = remaining - running;
    if (queues.user.length) {
      // nothing left as far as we know: one at a time, AniList says how long
      if (free <= 0 && running > 0) return;
      run(queues.user.shift()!, 'user');
    } else {
      if (free <= RESERVED) {
        if (!running) wakeAt(windowEnd || now + 5000);
        return;
      }
      run(queues.background.shift()!, 'background');
    }
  }
}

/**
 * Builds the data options for the request
 *
 * @param {*} query
 * @param {*} variables
 * @returns object with the data options
 */
export const getOptions = (query: any = {}, variables: any = {}) => {
  return JSON.stringify({
    query: query,
    variables: variables,
  });
};

/**
 * Makes a Promise based HTTP request with Axios
 *
 * @param {*} method
 * @param {*} url
 * @param {*} headers
 * @param {*} options
 * @param {*} priority AniList only: 'background' lets the user's own requests go first
 * @returns object with the fetched data
 * @throws error if the request was not successful
 */
export const makeRequest = async (
  method: 'GET' | 'POST' | string,
  url: string,
  headers: any = {},
  options: any = {},
  priority: RequestPriority = 'user',
): Promise<any> => {
  const send = () => axios({ method, url, headers, data: options, timeout: 20000 });
  if (url !== ANILIST) return (await send()).data;
  return new Promise((resolve, reject) => {
    queues[priority].push({ send, resolve, reject });
    pump();
  });
};
