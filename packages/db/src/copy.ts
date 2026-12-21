// Moving everything from one database to another while the shop goes on: a first copy, then passes that compare both
// and copy what has changed since, until nothing is different any more.
import { storable, type DataStore, type Doc } from "./types.ts";

export interface CopyOptions {
  signal?: AbortSignal;
  /** After every page. `documents`: how many have been read so far in this pass. */
  onProgress?: (p: { collection: string; documents: number }) => void;
  pageSize?: number;
  /** Nothing changes meanwhile, so what was written is read again and has to be the same: afterwards both databases are. */
  verify?: boolean;
}
const PAGE = 500;
/** Collections about the database itself start like this, and stay where they are. */
const OWN = "os_";
const collectionsOf = async (s: DataStore) => (await s.collections()).filter((n) => !n.startsWith(OWN));
/** Databases store the same document a little differently (spaces, how a number is written), so it is compared as JSON. */
const text = (d: Doc) => storable(JSON.stringify({ ...d, id: undefined }));
const byBytes = (a: string, b: string) => Buffer.compare(Buffer.from(a), Buffer.from(b));

/** Copies every document into an empty database, in the order they were added. */
export async function copyAll(from: DataStore, to: DataStore, { signal, onProgress, pageSize = PAGE }: CopyOptions = {}): Promise<number> {
  let documents = 0;
  for (const collection of await collectionsOf(from)) {
    await to.load(collection, []);
    for await (const page of from.scan(collection, pageSize)) {
      signal?.throwIfAborted();
      await to.load(collection, page);
      documents += page.length;
      onProgress?.({ collection, documents });
    }
  }
  return documents;
}

/** The new database doesn't give back what it was given, or someone else is changing one of the two. */
export class CopyError extends Error {
  constructor(collection: string, id: string) { super(`The copy doesn't become the same as the original (${collection}, ${id}): something else is changing one of the databases, or the new one doesn't keep what it is given`); this.name = "CopyError"; }
}

/** Compares the two, document by document, and makes `to` the same as `from`. Returns how many were different. */
export async function copyChanges(from: DataStore, to: DataStore, { signal, onProgress, verify, pageSize = PAGE }: CopyOptions = {}): Promise<number> {
  let different = 0, documents = 0;
  const names = await collectionsOf(from);
  for (const n of await collectionsOf(to)) if (!names.includes(n)) { different++; await to.drop(n); }
  for (const collection of names) {
    const a = from.collection(collection), b = to.collection(collection);
    for (let last: string | null = null, more = true; more; ) {
      signal?.throwIfAborted();
      const after = last === null ? {} : { $gt: last };
      const page: Doc[] = await a.find(last === null ? {} : { id: after }, { sort: { id: 1 }, limit: pageSize });
      more = page.length === pageSize;
      // The same stretch of ids on the other side: up to the last one of this page, or everything that is left.
      const end = more ? page.at(-1)!.id : null, range = { ...after, ...(end === null ? {} : { $lte: end }) };
      const have = new Map<string, Doc>();
      for (let x: string | null = null; ; ) {
        const part: Doc[] = await b.find(Object.keys(range).length || x !== null ? { id: { ...range, ...(x === null ? {} : { $gt: x }) } } : {}, { sort: { id: 1 }, limit: pageSize });
        for (const d of part) have.set(d.id, d);
        if (part.length < pageSize) break;
        x = part.at(-1)!.id;
      }
      const changed = page.filter((d) => { const h = have.get(d.id); return !h || text(h) !== text(d); });
      const kept = new Set(page.map((d) => d.id)), extra = [...have.keys()].filter((id) => !kept.has(id));
      // Ids are compared by their bytes: a database that sorts them otherwise would leave gaps between pages.
      if (page.some((d, i) => i > 0 && byBytes(page[i - 1].id, d.id) >= 0)) throw new Error(`${collection}: the documents aren't sorted by the bytes of their ids`);
      for (const id of extra) await b.delete(id);
      if (changed.length) await to.load(collection, changed);
      if (verify && changed.length + extra.length) {
        const now = new Map((await b.find({ id: { $in: [...changed.map((d) => d.id), ...extra] } })).map((d) => [d.id, d]));
        for (const d of changed) { const n = now.get(d.id); if (!n || text(n) !== text(d)) throw new CopyError(collection, d.id); }
        for (const id of extra) if (now.has(id)) throw new CopyError(collection, id);
      }
      different += changed.length + extra.length;
      last = end;
      documents += page.length;
      onProgress?.({ collection, documents });
    }
  }
  return different;
}

/** Removes everything OpenShop would find in it. */
export async function emptyStore(s: DataStore): Promise<void> { for (const n of await s.collections()) await s.drop(n); }
