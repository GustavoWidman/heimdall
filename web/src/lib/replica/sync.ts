import { parseOp, type Hlc, type Op } from './op';

/**
 * The sync loop. One request pushes the outbox and pulls everything after the cursor
 * (`POST /api/sync`, see contract/sync.json), repeated while the server says `more` or the
 * outbox still holds ops. Every step is safe to repeat: the server ignores clocks it has,
 * and merge ignores ops this device has seen, so a lost response costs only a resend.
 */

/** A sign-in's answer. After wrong guesses the server asks for a wait before the next. */
export type LoginResult =
	{ readonly k: 'ok' } | { readonly k: 'wrong' } | { readonly k: 'wait'; readonly seconds: number };

export type SyncStatus =
	| { readonly kind: 'idle'; readonly lastOk: number | null }
	| { readonly kind: 'syncing' }
	| { readonly kind: 'offline'; readonly retryAt: number }
	| { readonly kind: 'needs-login' };

/** What sync needs from the replica. */
export type SyncReplica = {
	readonly cursor: { readonly epoch: string | null; readonly seq: number };
	pending(max: number): Promise<readonly Op[]>;
	absorb(batch: {
		readonly ops: readonly Op[];
		readonly acked: readonly Hlc[];
		readonly cursor: number;
		readonly epoch: string;
	}): Promise<void>;
	reseed(epoch: string): Promise<void>;
	forget(hlcs: readonly Hlc[]): Promise<void>;
	onChange(listener: () => void): () => void;
};

/** The part of EventSource the loop uses. `readyState` 2 is closed for good. */
type LiveSource = {
	readonly readyState: number;
	addEventListener(type: 'head' | 'error', listener: (e: MessageEvent<string>) => void): void;
	close(): void;
};
const LIVE_CLOSED = 2;

export type SyncEnv = {
	readonly fetch: typeof fetch;
	/** Prefix for API paths, '' in the app. */
	readonly base?: string;
	readonly now?: () => number;
	readonly random?: () => number;
	readonly schedule?: (run: () => void, ms: number) => () => void;
	/** Opens `GET /api/live`. Null to rely on wakes alone. */
	readonly live?: ((url: string) => LiveSource) | null;
	/** Elects one syncing tab per device. Null to sync in every context. */
	readonly locks?: LockManager | null;
	/** Tells this device's other tabs of a sign-in, so the syncing one resumes. */
	readonly session?: BroadcastChannel | null;
	/** Where to listen for `online` and `visibilitychange`. */
	readonly events?: EventTarget | null;
	readonly isVisible?: () => boolean;
	readonly onStatus?: (status: SyncStatus) => void;
};

const PUSH_LIMIT = 500;
const BACKOFF_BASE_MS = 1_000;
const BACKOFF_MAX_MS = 60_000;

type SyncResponse = {
	readonly epoch: string;
	readonly head: number;
	readonly ops: readonly { readonly seq: number; readonly op: unknown }[];
	readonly more: boolean;
};

function parseResponse(json: unknown): SyncResponse | null {
	if (typeof json !== 'object' || json === null) return null;
	const r = json as Record<string, unknown>;
	if (typeof r.epoch !== 'string' || !Number.isSafeInteger(r.head) || typeof r.more !== 'boolean') {
		return null;
	}
	if (!Array.isArray(r.ops)) return null;
	for (const e of r.ops as unknown[]) {
		if (typeof e !== 'object' || e === null || !Number.isSafeInteger((e as { seq: unknown }).seq)) {
			return null;
		}
	}
	return r as unknown as SyncResponse;
}

function defaultSchedule(run: () => void, ms: number): () => void {
	const t = setTimeout(run, ms);
	return () => clearTimeout(t);
}

export class Sync {
	readonly #replica: SyncReplica;
	readonly #env: SyncEnv;
	readonly #base: string;
	readonly #now: () => number;
	readonly #schedule: (run: () => void, ms: number) => () => void;
	#status: SyncStatus = { kind: 'idle', lastOk: null };
	#running: Promise<void> | null = null;
	#again = false;
	#attempt = 0;
	#cancelRetry: (() => void) | null = null;
	#live: LiveSource | null = null;
	#liveAttempt = 0;
	#cancelReopen: (() => void) | null = null;
	#stopped = false;
	#cleanup: (() => void)[] = [];

	constructor(replica: SyncReplica, env: SyncEnv) {
		this.#replica = replica;
		this.#env = env;
		this.#base = env.base ?? '';
		this.#now = env.now ?? Date.now;
		this.#schedule = env.schedule ?? defaultSchedule;
	}

	get status(): SyncStatus {
		return this.#status;
	}

	#set(status: SyncStatus): void {
		this.#status = status;
		this.#env.onStatus?.(status);
	}

	/** Start syncing. With locks, only the tab holding the lock runs the loop. */
	start(): void {
		const lead = () => {
			if (this.#stopped) return;
			this.#cleanup.push(this.#replica.onChange(() => this.wake()));
			const events = this.#env.events;
			if (events) {
				const onOnline = () => this.wake();
				const onVisible = () => {
					if (this.#env.isVisible?.() ?? true) this.wake();
				};
				events.addEventListener('online', onOnline);
				events.addEventListener('visibilitychange', onVisible);
				this.#cleanup.push(() => {
					events.removeEventListener('online', onOnline);
					events.removeEventListener('visibilitychange', onVisible);
				});
			}
			const session = this.#env.session;
			if (session) {
				const onSignedIn = () => this.#signedIn();
				session.addEventListener('message', onSignedIn);
				this.#cleanup.push(() => session.removeEventListener('message', onSignedIn));
			}
			this.wake();
		};
		const locks = this.#env.locks;
		if (!locks) return lead();
		void locks.request('heimdall-sync', () => {
			lead();
			return new Promise<void>((release) => this.#cleanup.push(release));
		});
	}

	stop(): void {
		this.#stopped = true;
		this.#cancelRetry?.();
		this.#closeLive();
		for (const c of this.#cleanup.splice(0)) c();
	}

	/** Run a sync now, or once more after the one in flight. */
	wake(): Promise<void> {
		if (this.#stopped || this.#status.kind === 'needs-login') return Promise.resolve();
		if (this.#running) {
			this.#again = true;
			return this.#running;
		}
		this.#cancelRetry?.();
		this.#cancelRetry = null;
		this.#running = (async () => {
			try {
				do {
					this.#again = false;
					await this.#rounds();
				} while (this.#again && this.#status.kind === 'idle');
			} catch (e) {
				// The device's own storage failed, not the network. Nothing is lost: the outbox
				// and the cursor move only in transactions that commit.
				console.error('heimdall: a sync round failed', e);
				if (!this.#stopped) this.#retry();
			} finally {
				this.#running = null;
			}
		})();
		return this.#running;
	}

	async login(password: string): Promise<LoginResult> {
		const res = await this.#env.fetch(`${this.#base}/api/login`, {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ password }),
			credentials: 'same-origin'
		});
		if (res.status === 429) {
			return { k: 'wait', seconds: Number(res.headers.get('retry-after')) || 1 };
		}
		if (res.status === 401) return { k: 'wrong' };
		if (res.status !== 204) throw new Error(`the server answered ${res.status} to a sign-in`);
		this.#env.session?.postMessage('signed-in');
		this.#set({ kind: 'idle', lastOk: null });
		void this.wake();
		return { k: 'ok' };
	}

	#signedIn(): void {
		if (this.#status.kind !== 'needs-login') return;
		this.#set({ kind: 'idle', lastOk: null });
		void this.wake();
	}

	#retry(): void {
		const ms = this.#backoff(this.#attempt++);
		this.#set({ kind: 'offline', retryAt: this.#now() + ms });
		this.#cancelRetry = this.#schedule(() => void this.wake(), ms);
	}

	#backoff(attempt: number): number {
		const ceiling = Math.min(BACKOFF_MAX_MS, BACKOFF_BASE_MS * 2 ** attempt);
		return ceiling * (0.5 + 0.5 * (this.#env.random ?? Math.random)());
	}

	#closeLive(): void {
		this.#cancelReopen?.();
		this.#cancelReopen = null;
		this.#live?.close();
		this.#live = null;
	}

	#openLive(): void {
		if (this.#live || !this.#env.live) return;
		this.#cancelReopen?.();
		const live = this.#env.live(`${this.#base}/api/live`);
		this.#live = live;
		// A dropped connection reopens by itself. An answer other than 200, such as a proxy's
		// 502 while the server restarts, closes the stream for good. A later sync opens a
		// new one, after a wait that grows while the server refuses.
		live.addEventListener('error', () => {
			if (this.#live !== live || live.readyState !== LIVE_CLOSED) return;
			this.#closeLive();
			const ms = this.#backoff(this.#liveAttempt++);
			this.#cancelReopen = this.#schedule(() => void this.wake(), ms);
		});
		live.addEventListener('head', (e) => {
			this.#liveAttempt = 0;
			try {
				const { head } = JSON.parse(e.data) as { head: unknown };
				if (typeof head === 'number' && head > this.#replica.cursor.seq) void this.wake();
			} catch {
				// A malformed event carries nothing to act on.
			}
		});
	}

	async #rounds(): Promise<void> {
		this.#set({ kind: 'syncing' });
		for (;;) {
			const queued = await this.#replica.pending(PUSH_LIMIT);
			const ops = queued.filter((op) => parseOp(op) !== null);
			if (ops.length < queued.length) {
				const bad = queued.filter((op) => parseOp(op) === null);
				console.error('heimdall: dropping ops the server would reject', bad);
				await this.#replica.forget(bad.map((op) => op.hlc));
			}
			const after = this.#replica.cursor.seq;
			let res: Response;
			try {
				res = await this.#env.fetch(`${this.#base}/api/sync`, {
					method: 'POST',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify({ after, ops }),
					credentials: 'same-origin'
				});
			} catch {
				return this.#retry();
			}
			if (res.status === 401) {
				this.#closeLive();
				return this.#set({ kind: 'needs-login' });
			}
			if (res.status === 400) {
				const index = ((await res.json().catch(() => null)) as { index?: unknown } | null)?.index;
				const bad = typeof index === 'number' ? ops[index] : undefined;
				if (!bad) return this.#retry();
				console.error('heimdall: the server rejected an op', bad);
				await this.#replica.forget([bad.hlc]);
				continue;
			}
			const body = res.ok ? parseResponse(await res.json().catch(() => null)) : null;
			if (!body) return this.#retry();

			// A server behind this device's cursor came back from a backup, with or without a
			// new epoch. What it lost is still here.
			const { epoch } = this.#replica.cursor;
			if ((epoch !== null && body.epoch !== epoch) || body.head < after) {
				await this.#replica.reseed(body.epoch);
				continue;
			}
			const pulled = body.ops.map((e) => parseOp(e.op)).filter((op) => op !== null);
			await this.#replica.absorb({
				ops: pulled,
				acked: ops.map((op) => op.hlc),
				cursor: body.ops.at(-1)?.seq ?? after,
				epoch: body.epoch
			});
			this.#attempt = 0;
			this.#openLive();
			if (!body.more && (await this.#replica.pending(1)).length === 0) break;
		}
		this.#set({ kind: 'idle', lastOk: this.#now() });
	}
}
