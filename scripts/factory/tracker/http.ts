// One HTTP call to a tracker's API: timeout, retries that can't repeat a write, and errors
// that never contain the key.

export type Fetch = (url: string, init: RequestInit) => Promise<Response>;

export interface HttpOptions {
  fetch?: Fetch;
  sleep?: (ms: number) => Promise<void>;
}

/** `status` is the HTTP status, or 0 when there was no answer at all. */
export class TrackerError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const TIMEOUT_MS = 20_000;
const ATTEMPTS = 4;
const MAX_WAIT_MS = 60_000;

/** Node doesn't trust the certificate: usually a company proxy or VPN that re-signs HTTPS. */
const CERTIFICATE = /^(SELF_SIGNED_CERT|DEPTH_ZERO_SELF_SIGNED|UNABLE_TO_(GET_ISSUER|VERIFY)|CERT_)/;

/** Why there was no answer. fetch only says "fetch failed"; the reason is in its cause. `final`: trying again can't help. */
function noAnswer(e: Error, host: string): { why: string; final: boolean } {
  if (e.name === 'TimeoutError') return { why: `${host} timed out after ${TIMEOUT_MS / 1000} s`, final: false };
  // Several addresses tried: an AggregateError without a message of its own; the first one says it.
  const outer = (e.cause ?? e) as Error & { code?: string; errors?: (Error & { code?: string })[] };
  const cause = outer.errors?.[0] ?? outer;
  const code = cause.code ?? '';
  if (code === 'ENOTFOUND') return { why: `${host} was not found: check the name, and your connection or VPN`, final: false };
  if (cause.message === 'unexpected redirect') return { why: `${host} redirects somewhere else: the site is probably misspelled or renamed`, final: true };
  if (CERTIFICATE.test(code)) {
    return { why: `the certificate of ${host} is not trusted (${code}). Behind a company proxy or VPN, use the certificates your computer trusts: export NODE_USE_SYSTEM_CA=1, then try again`, final: true };
  }
  return { why: `${host}: ${cause.message || code || e.message}`, final: false };
}

const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/**
 * Sends JSON and returns the parsed answer. A rate-limited call (429) was not carried out, so
 * it is always retried; a 5xx or a lost connection only when `readOnly`, because a write may
 * have gone through. `limited` lets an API that reports rate limits in the body say so.
 */
export async function callJson<T>(
  what: string,
  url: string,
  init: { method: string; headers: Record<string, string>; body?: unknown },
  opts: HttpOptions & { readOnly: boolean; limited?: (status: number, body: unknown) => boolean },
): Promise<T> {
  const send = opts.fetch ?? fetch;
  const sleep = opts.sleep ?? wait;
  for (let attempt = 1; ; attempt++) {
    const last = attempt === ATTEMPTS;
    const backoff = 1000 * 2 ** (attempt - 1);
    let res: Response;
    let text: string;
    try {
      res = await send(url, {
        method: init.method,
        headers: { accept: 'application/json', ...(init.body !== undefined && { 'content-type': 'application/json' }), ...init.headers },
        ...(init.body !== undefined && { body: JSON.stringify(init.body) }),
        redirect: 'error', // never forward the key to another host
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      text = await res.text();
    } catch (e) {
      const { why, final } = noAnswer(e as Error, new URL(url).host);
      if (!opts.readOnly || last || final) throw new TrackerError(0, `${what}: no answer (${why})`);
      await sleep(backoff);
      continue;
    }
    let body: unknown;
    try {
      body = text ? JSON.parse(text) : undefined;
    } catch {
      body = undefined;
    }
    const limited = res.status === 429 || (opts.limited?.(res.status, body) ?? false);
    if ((limited || (opts.readOnly && res.status >= 500)) && !last) {
      const after = Number(res.headers.get('retry-after')) * 1000;
      await sleep(Math.min(after > 0 ? after : backoff, MAX_WAIT_MS));
      continue;
    }
    if (limited) throw new TrackerError(429, `${what}: rate limited; try again later`);
    if (res.status === 401) throw new TrackerError(401, `${what}: the API key was refused. Check it in .env (SETUP.md section 3)`);
    if (!res.ok) throw new TrackerError(res.status, `${what}: HTTP ${res.status} ${text.slice(0, 300)}`);
    return body as T;
  }
}
