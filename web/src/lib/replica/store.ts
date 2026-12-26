import { KINDS, isKind, merge, opsFromRecord, type Hlc, type Kind, type Op, type Rec } from './op';

/**
 * The device's durable copy, in IndexedDB. One store per kind, keyed by entity id, with
 * marks indexed by their `at` register. Beside them: `outbox` (ops the server has not
 * acknowledged), `orphan` (ops of kinds this build does not know), `meta` (one row), and
 * `dayAgg` (cached per-day rows, keyed by day, deleted when a write makes them stale).
 */

export type Meta = {
	/** The last server seq this device has absorbed. */
	readonly cursor: number;
	/** The server database the cursor refers to. */
	readonly epoch: string | null;
	/** The highest clock this device has seen, the floor for its next clock. */
	readonly maxHlc: Hlc | null;
	/** Bumped by every write that makes an aggregate row stale. */
	readonly aggGen: number;
};

/** A record a transaction changed, with what it was before. */
export type Touched = { readonly kind: Kind; readonly prev: Rec | undefined; readonly next: Rec };

/** Keys of `dayAgg` rows a change makes stale. */
export type Invalidate = (t: Touched) => readonly string[];

/** Indexes on stored records, as IndexedDB key paths into the registers. */
export const INDEXES: { readonly [K in Kind]?: { readonly field: string } } = {
	mark: { field: 'at' }
};

const VERSION = 1;
const META_KEY = 'meta';
const EMPTY_META: Meta = { cursor: 0, epoch: null, maxHlc: null, aggGen: 0 };
const BOOKKEEPING = ['outbox', 'orphan', 'meta', 'dayAgg'] as const;

function done<T>(req: IDBRequest<T>): Promise<T> {
	return new Promise((resolve, reject) => {
		req.onsuccess = () => resolve(req.result);
		req.onerror = () => reject(req.error);
	});
}

function finished(tx: IDBTransaction): Promise<void> {
	return new Promise((resolve, reject) => {
		tx.oncomplete = () => resolve();
		tx.onerror = () => reject(tx.error);
		tx.onabort = () => reject(tx.error ?? new Error('transaction aborted'));
	});
}

function maxOf(a: Hlc | null, b: Hlc | null): Hlc | null {
	return a === null ? b : b === null || a >= b ? a : b;
}

type Batch = {
	readonly ops: readonly Op[];
	readonly enqueue?: boolean;
	readonly acked?: readonly Hlc[];
	readonly dropOrphans?: readonly Hlc[];
	readonly meta?: Partial<Pick<Meta, 'cursor' | 'epoch'>>;
	readonly invalidate?: Invalidate;
};

/** Errors of a connection the browser closed underneath the app, as iOS does in the background. */
const LOST = new Set(['InvalidStateError', 'UnknownError', 'AbortError']);

function isLost(e: unknown): boolean {
	return LOST.has((e as { name?: string } | null)?.name ?? '');
}

export class Store {
	#db: IDBDatabase;
	readonly #connect: () => Promise<IDBDatabase>;
	#reopening: Promise<void> | null = null;
	#closed = false;

	private constructor(db: IDBDatabase, connect: () => Promise<IDBDatabase>) {
		this.#db = db;
		this.#connect = connect;
	}

	static async open(name = 'heimdall', factory: IDBFactory = indexedDB): Promise<Store> {
		const connect = () => Store.#connection(name, factory);
		return new Store(await connect(), connect);
	}

	static async #connection(name: string, factory: IDBFactory): Promise<IDBDatabase> {
		const req = factory.open(name, VERSION);
		req.onupgradeneeded = () => {
			const db = req.result;
			for (const kind of KINDS) {
				const store = db.createObjectStore(kind, { keyPath: 'id' });
				const index = INDEXES[kind];
				if (index) store.createIndex(index.field, `regs.${index.field}.v`);
			}
			db.createObjectStore('outbox', { keyPath: 'hlc' });
			db.createObjectStore('orphan', { keyPath: 'hlc' });
			db.createObjectStore('meta');
			db.createObjectStore('dayAgg', { keyPath: 'day' });
		};
		const db = await done(req);
		// A newer build in another tab needs this connection gone before it can upgrade.
		db.onversionchange = () => db.close();
		return db;
	}

	close(): void {
		this.#closed = true;
		this.#db.close();
	}

	/**
	 * Run one transaction. When the connection turns out to be lost, reopen it and run the
	 * transaction once more: a transaction that failed left nothing behind.
	 */
	async #run<T>(
		stores: string | string[],
		mode: IDBTransactionMode,
		work: (tx: IDBTransaction) => Promise<T>
	): Promise<T> {
		const db = this.#db;
		try {
			return await work(db.transaction(stores, mode));
		} catch (e) {
			if (this.#closed || !isLost(e)) throw e;
			if (this.#db === db) await this.#reopen();
			return work(this.#db.transaction(stores, mode));
		}
	}

	#reopen(): Promise<void> {
		this.#reopening ??= (async () => {
			try {
				this.#db.close();
				this.#db = await this.#connect();
				if (this.#closed) this.#db.close();
			} finally {
				this.#reopening = null;
			}
		})();
		return this.#reopening;
	}

	async meta(): Promise<Meta> {
		const row = await this.#run('meta', 'readonly', (tx) =>
			done(tx.objectStore('meta').get(META_KEY) as IDBRequest<Meta | undefined>)
		);
		return row ?? EMPTY_META;
	}

	/** Records of one kind; all of them, or a key range, or an index range. */
	async read(
		kind: Kind,
		range?: { readonly lo: IDBValidKey; readonly hi: IDBValidKey; readonly index?: boolean }
	): Promise<Rec[]> {
		return this.#run(kind, 'readonly', (tx) => {
			const store = tx.objectStore(kind);
			if (!range) return done(store.getAll());
			const keys = IDBKeyRange.bound(range.lo, range.hi, false, true);
			const index = INDEXES[kind];
			if (range.index && index) return done(store.index(index.field).getAll(keys));
			return done(store.getAll(keys));
		});
	}

	async get(kind: Kind, ids: readonly string[]): Promise<(Rec | undefined)[]> {
		return this.#run(kind, 'readonly', (tx) =>
			Promise.all(
				ids.map((id) => done(tx.objectStore(kind).get(id) as IDBRequest<Rec | undefined>))
			)
		);
	}

	/** Unacknowledged ops, oldest clock first, so the server sees each replica's ops in order. */
	async outbox(limit: number): Promise<Op[]> {
		return this.#run('outbox', 'readonly', (tx) =>
			done(tx.objectStore('outbox').getAll(null, limit))
		);
	}

	/** How many ops wait in the outbox. */
	async waiting(): Promise<number> {
		return this.#run('outbox', 'readonly', (tx) => done(tx.objectStore('outbox').count()));
	}

	async orphans(): Promise<Op[]> {
		return this.#run('orphan', 'readonly', (tx) => done(tx.objectStore('orphan').getAll()));
	}

	async aggregates<T>(days: readonly string[]): Promise<(T | undefined)[]> {
		return this.#run('dayAgg', 'readonly', (tx) =>
			Promise.all(
				days.map((d) => done(tx.objectStore('dayAgg').get(d) as IDBRequest<T | undefined>))
			)
		);
	}

	/**
	 * Store recomputed rows, unless a write made any aggregate stale since `gen` was read:
	 * the rows may predate that write, and storing them would hide it.
	 */
	async putAggregates(rows: readonly { readonly day: string }[], gen: number): Promise<boolean> {
		return this.#run(['dayAgg', 'meta'], 'readwrite', async (tx) => {
			let stored = false;
			const metaReq = tx.objectStore('meta').get(META_KEY) as IDBRequest<Meta | undefined>;
			metaReq.onsuccess = () => {
				if ((metaReq.result ?? EMPTY_META).aggGen !== gen) return;
				for (const row of rows) tx.objectStore('dayAgg').put(row);
				stored = true;
			};
			await finished(tx);
			return stored;
		});
	}

	/**
	 * One readwrite transaction: merge ops into their records, set aside ops of unknown
	 * kinds, queue local ops in the outbox, drop acknowledged ones, delete the aggregate
	 * rows the changes make stale, and move meta. It commits whole or not at all, so after a
	 * crash the cursor has not moved and the next pull re-delivers ops that merge the same.
	 */
	apply(batch: Batch): Promise<Touched[]> {
		return this.#run([...KINDS, ...BOOKKEEPING], 'readwrite', (tx) => Store.#apply(tx, batch));
	}

	static async #apply(tx: IDBTransaction, batch: Batch): Promise<Touched[]> {
		const touched: Touched[] = [];
		const agg = tx.objectStore('dayAgg');
		const groups = new Map<string, { kind: Kind; id: string; ops: Op[] }>();
		let max: Hlc | null = null;
		let stale = false;
		for (const op of batch.ops) {
			max = maxOf(max, op.hlc);
			if (!isKind(op.kind)) {
				tx.objectStore('orphan').put(op);
				continue;
			}
			const key = `${op.kind}\u0000${op.id}`;
			let g = groups.get(key);
			if (!g) groups.set(key, (g = { kind: op.kind, id: op.id, ops: [] }));
			g.ops.push(op);
		}
		for (const { kind, id, ops } of groups.values()) {
			const store = tx.objectStore(kind);
			const req = store.get(id) as IDBRequest<Rec | undefined>;
			req.onsuccess = () => {
				const prev = req.result;
				let next = prev;
				for (const op of ops) next = merge(next, op);
				if (!next || next === prev) return;
				store.put(next);
				const t = { kind, prev, next };
				touched.push(t);
				for (const day of batch.invalidate?.(t) ?? []) {
					agg.delete(day);
					stale = true;
				}
			};
		}
		if (batch.enqueue) for (const op of batch.ops) tx.objectStore('outbox').put(op);
		for (const hlc of batch.acked ?? []) tx.objectStore('outbox').delete(hlc);
		for (const hlc of batch.dropOrphans ?? []) tx.objectStore('orphan').delete(hlc);
		const metaStore = tx.objectStore('meta');
		const metaReq = metaStore.get(META_KEY) as IDBRequest<Meta | undefined>;
		metaReq.onsuccess = () => {
			const cur = metaReq.result ?? EMPTY_META;
			const aggGen = cur.aggGen + (stale ? 1 : 0);
			metaStore.put({ ...cur, ...batch.meta, maxHlc: maxOf(cur.maxHlc, max), aggGen }, META_KEY);
		};
		await finished(tx);
		return touched;
	}

	/**
	 * The server lost data (its epoch changed). Queue every register this device holds,
	 * rebuilt as ops with their original clocks, and pull again from the start. The server
	 * ignores clocks it already has, so this is safe to repeat.
	 */
	reseed(epoch: string): Promise<void> {
		return this.#run([...KINDS, ...BOOKKEEPING], 'readwrite', (tx) => Store.#reseed(tx, epoch));
	}

	static async #reseed(tx: IDBTransaction, epoch: string): Promise<void> {
		const outbox = tx.objectStore('outbox');
		for (const kind of KINDS) {
			const req = tx.objectStore(kind).getAll() as IDBRequest<Rec[]>;
			req.onsuccess = () => {
				for (const rec of req.result) for (const op of opsFromRecord(kind, rec)) outbox.put(op);
			};
		}
		const orphans = tx.objectStore('orphan').getAll() as IDBRequest<Op[]>;
		orphans.onsuccess = () => {
			for (const op of orphans.result) outbox.put(op);
		};
		const metaStore = tx.objectStore('meta');
		const metaReq = metaStore.get(META_KEY) as IDBRequest<Meta | undefined>;
		metaReq.onsuccess = () => {
			metaStore.put({ ...(metaReq.result ?? EMPTY_META), cursor: 0, epoch }, META_KEY);
		};
		await finished(tx);
	}
}
