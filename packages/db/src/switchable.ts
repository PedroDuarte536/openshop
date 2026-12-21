import type { BatchOp, Change, Collection, DataStore, Doc, Filter, FindOptions, IndexSpec } from "./types.ts";

/** A change that waited too long for the move to another database to end. */
export class StoreBusyError extends Error {
  statusCode = 503; code = "database_moving";
  constructor() { super("The shop is moving to another database right now. Please try again in a few minutes."); this.name = "StoreBusyError"; }
}
interface Opened { store: DataStore; active: number; whenIdle?: () => void }

/**
 * The database the shop uses, which can be exchanged for another while the shop runs. During the last part of a move
 * reading goes on, and changes wait (`hold`) until the new one is in place (`use`) or the move was given up (`release`).
 */
export class SwitchableStore implements DataStore {
  private now: Opened;
  private gate: { open: Promise<void>; done: () => void } | null = null;
  private writing = 0;
  private whenQuiet: (() => void)[] = [];
  private maxWaitMs: number;
  /** Before each change: someone who hasn't looked for a while whether there is a move has to do so first. */
  beforeWrite: (() => Promise<void>) | null = null;
  constructor(store: DataStore, opts: { maxWaitMs?: number } = {}) { this.now = { store, active: 0 }; this.maxWaitMs = opts.maxWaitMs ?? 120_000; }
  get current(): DataStore { return this.now.store; }

  /** Lets no change through from now on, and waits for those that have begun. */
  async hold(): Promise<void> {
    if (!this.gate) { let done!: () => void; const open = new Promise<void>((ok) => { done = ok; }); this.gate = { open, done }; }
    while (this.writing) await new Promise<void>((ok) => this.whenQuiet.push(ok));
  }
  get held(): boolean { return !!this.gate; }
  release(): void { this.gate?.done(); this.gate = null; }
  /** Everything goes to `store` from now on, what waited first. The old one is closed when nobody reads from it any more. */
  use(store: DataStore): void {
    const old = this.now;
    this.now = { store, active: 0 };
    this.release();
    const close = () => void old.store.close().catch((e) => console.error("database: the old one wasn't closed", e));
    if (old.active) old.whenIdle = close; else close();
  }

  async read<T>(fn: (s: DataStore) => Promise<T>): Promise<T> {
    const o = this.now;
    o.active++;
    try { return await fn(o.store); } finally { if (--o.active === 0) o.whenIdle?.(); }
  }
  async write<T>(fn: (s: DataStore) => Promise<T>): Promise<T> {
    if (this.beforeWrite) await this.beforeWrite();
    const until = Date.now() + this.maxWaitMs;
    while (this.gate) {
      let timer: NodeJS.Timeout | undefined;
      const late = new Promise<true>((ok) => { timer = setTimeout(ok, Math.max(0, until - Date.now()), true); });
      const tooLate = await Promise.race([this.gate.open, late]);
      clearTimeout(timer);
      if (tooLate) throw new StoreBusyError();
    }
    this.writing++;
    try { return await this.read(fn); }
    finally { if (--this.writing === 0) for (const ok of this.whenQuiet.splice(0)) ok(); }
  }

  collection<T extends Doc = Doc>(name: string): Collection<T> {
    // Made once per database: a SQLite collection creates its table. Also reports a wrong name right away.
    let of = this.now.store, made = of.collection<T>(name), times = this.drops.get(name);
    const c = (s: DataStore) => { if (s !== of || times !== this.drops.get(name)) { of = s; times = this.drops.get(name); made = s.collection<T>(name); } return made; };
    return {
      get: (id) => this.read((s) => c(s).get(id)),
      find: (f?: Filter, o?: FindOptions) => this.read((s) => c(s).find(f, o)),
      count: (f?: Filter) => this.read((s) => c(s).count(f)),
      insert: (d) => this.write((s) => c(s).insert(d)),
      update: (id, p) => this.write((s) => c(s).update(id, p)),
      delete: (id) => this.write((s) => c(s).delete(id)),
      deleteWhere: (f) => this.write((s) => c(s).deleteWhere(f)),
      updateWhere: (id, w, ch: Change<T>) => this.write((s) => c(s).updateWhere(id, w, ch)),
    };
  }
  private drops = new Map<string, number>();
  batch(ops: BatchOp[]) { return this.write((s) => s.batch(ops)); }
  setIndexes(collection: string, group: string, specs: IndexSpec[]) { return this.write((s) => s.setIndexes(collection, group, specs)); }
  drop(collection: string) { return this.write(async (s) => { await s.drop(collection); this.drops.set(collection, (this.drops.get(collection) ?? 0) + 1); }); }
  collections() { return this.read((s) => s.collections()); }
  async *scan(collection: string, pageSize?: number): AsyncIterable<Doc[]> {
    const o = this.now;
    o.active++;
    try { yield* o.store.scan(collection, pageSize); } finally { if (--o.active === 0) o.whenIdle?.(); }
  }
  load(collection: string, docs: Doc[]) { return this.write((s) => s.load(collection, docs)); }
  async close() { this.release(); await this.now.store.close(); }
}
