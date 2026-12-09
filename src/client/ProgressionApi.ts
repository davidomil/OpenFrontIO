import {
  type GameXpResponse,
  type PrestigeResponse,
  type ProgressionConfig,
  type PublicProgress,
} from "@openfront/shared/ApiSchemas";
export type GameXpFetchResult =
  | { status: "ok"; data: GameXpResponse }
  // 404 (not processed yet, or progression off) or a transient failure —
  // worth asking again while the caller is still polling. `notFound` marks
  // the 404: the one answer that says the game isn't scored yet, rather than
  // that the question went unanswered. `rateLimited` marks a 429: stop
  // asking about other games for now.
  | { status: "pending"; notFound?: true; rateLimited?: true }
  // A conclusion: signed out, or a body we cannot read. Stop asking.
  | { status: "unavailable" };

// The request's own timeout, plus the caller's signal when there is one, so
// aborting cancels a request already in flight rather than leaving it to run
// to its timeout. Without AbortSignal.any (older browsers), just the timeout.
export function requestSignal(signal: AbortSignal | undefined): AbortSignal {
  const timeout = AbortSignal.timeout(10_000);
  if (signal === undefined || typeof AbortSignal.any !== "function") {
    return timeout;
  }
  return AbortSignal.any([signal, timeout]);
}

// GET /users/@me/xp/:gameId — the XP the caller earned in one game.
// This installation does not provide the upstream XP service.
export async function fetchMyGameXp(
  _gameId: string,
  _signal?: AbortSignal,
): Promise<GameXpFetchResult> {
  return { status: "unavailable" };
}

export type PollResult<T> =
  | { status: "ok"; data: T }
  | { status: "pending" }
  | { status: "unavailable" };

export interface PollOptions {
  intervalMs?: number;
  timeoutMs?: number;
  signal?: AbortSignal;
}

/**
 * Asks until the answer settles, the deadline passes, or the caller aborts.
 * Resolves to the data, or null when there is nothing to show (timed out,
 * unavailable, aborted). Shared by every "ask until the API has scored it"
 * poll.
 */
export async function pollUntilSettled<T>(
  ask: (signal?: AbortSignal) => Promise<PollResult<T>>,
  opts: PollOptions = {},
): Promise<T | null> {
  const intervalMs = opts.intervalMs ?? 3_000;
  const timeoutMs = opts.timeoutMs ?? 60_000;
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (opts.signal?.aborted) return null;
    const result = await ask(opts.signal);
    if (opts.signal?.aborted) return null;
    if (result.status === "ok") return result.data;
    if (result.status === "unavailable") return null;
    if (Date.now() + intervalMs > deadline) return null;
    const signal = opts.signal;
    await new Promise<void>((resolve) => {
      // Whichever fires first tears down the other, so a long poll never
      // piles one abort listener per wait onto the caller's signal.
      const onAbort = () => {
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(() => {
        signal?.removeEventListener("abort", onAbort);
        resolve();
      }, intervalMs);
      signal?.addEventListener("abort", onAbort, { once: true });
    });
  }
}

export interface PollGameXpOptions extends PollOptions {
  // Injectable for tests.
  fetcher?: (
    gameId: string,
    signal?: AbortSignal,
  ) => Promise<GameXpFetchResult>;
}

/**
 * Asks for a game's XP until it is processed, the deadline passes, or the
 * caller aborts. Resolves to the response, or null when there is nothing to
 * show (timed out, signed out, unreadable, aborted) — never a zero.
 */
export function pollGameXp(
  gameId: string,
  opts: PollGameXpOptions = {},
): Promise<GameXpResponse | null> {
  return pollUntilSettled(
    (signal) => (opts.fetcher ?? fetchMyGameXp)(gameId, signal),
    opts,
  );
}

// The local service has no player progression records.
export async function fetchPublicPlayerProgress(
  _publicId: string,
): Promise<PublicProgress | false> {
  return false;
}

// Dormant upstream components receive an explicit local-unavailable result.
export type PrestigeFailure =
  | "refused"
  | "signed_out"
  | "failed"
  | "unavailable";

export type PrestigeResult =
  | { ok: true; data: PrestigeResponse }
  | { ok: false; reason: PrestigeFailure };

export async function prestigeMe(
  _idempotencyKey: string,
): Promise<PrestigeResult> {
  return { ok: false, reason: "unavailable" };
}

export async function fetchProgressionConfig(): Promise<
  ProgressionConfig | false
> {
  return false;
}
