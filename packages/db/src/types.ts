/** Every stored document has a string id. */
export type Doc = { id: string } & Record<string, unknown>;

export type Scalar = string | number | boolean | null;

/**
 * Mongo-style operators, kept to a subset every database can do. A missing field counts as null: `null` and `$in` with
 * null find both, everything else (also `$ne: "x"`) finds neither. Fields that hold lists or objects can only be compared
 * with null. Numbers are compared with numbers and text with text (by its bytes).
 */
export type Operators = {
  $eq?: Scalar;
  $ne?: Scalar;
  $gt?: number | string;
  $gte?: number | string;
  $lt?: number | string;
  $lte?: number | string;
  $in?: Scalar[];
};

/** Field -> literal (equality) or operators. Top-level fields only for now; dotted paths allowed. */
export type Filter = Record<string, Scalar | Operators>;

/** Without `sort`, documents come in the order they were added where the database knows it: don't rely on it. Missing fields sort first. */
export interface FindOptions {
  sort?: Record<string, 1 | -1>;
  limit?: number;
  skip?: number;
}

/** Thrown by `insert` when a document with the same id already exists (in every database). Lets callers use ids as unique keys. */
export class DuplicateKeyError extends Error {
  /** False when another unique rule was broken (see `setIndexes`), not the id. */
  duplicateId: boolean;
  constructor(id: string, duplicateId = true) { super(duplicateId ? `Duplicate id: ${id}` : "Another document already has this value, and it must be unique"); this.name = "DuplicateKeyError"; this.duplicateId = duplicateId; }
}

/** A step of a batch didn't find the document it changes (or its condition didn't match). Nothing was applied. */
export class BatchError extends Error {
  index: number;
  constructor(index: number) { super(`Step ${index + 1} of the batch didn't match any document, so nothing was changed`); this.name = "BatchError"; this.index = index; }
}

/** One step of `DataStore.batch`. `update` and `updateWhere` must match a document, or the whole batch is undone. */
export type BatchOp =
  | { op: "insert"; collection: string; doc: Record<string, unknown> & { id?: string } }
  | { op: "update"; collection: string; id: string; patch: Record<string, unknown> }
  | { op: "updateWhere"; collection: string; id: string; where: Filter; change: Change<Doc> }
  | { op: "delete"; collection: string; id: string };

/** Fields (top-level or dotted) a query filters or sorts by. `unique`: no two documents may share these values; documents without them don't count. */
export interface IndexSpec { fields: string[]; unique?: boolean }

/** A change applied by `updateWhere`: fields to set, and numeric fields to add to (missing fields count as 0). */
export interface Change<T> { set?: Partial<Omit<T, "id">>; inc?: Record<string, number> }

export interface Collection<T extends Doc = Doc> {
  insert(doc: Omit<T, "id"> & { id?: string }): Promise<T>;
  get(id: string): Promise<T | null>;
  find(filter?: Filter, opts?: FindOptions): Promise<T[]>;
  count(filter?: Filter): Promise<number>;
  /** Shallow-merges `patch` into the document. Returns the updated doc, or null if missing. */
  update(id: string, patch: Partial<Omit<T, "id">>): Promise<T | null>;
  delete(id: string): Promise<boolean>;
  /** Deletes every document matching `filter` (an empty filter is refused, so nothing is wiped by mistake). Returns how many. */
  deleteWhere(filter: Filter): Promise<number>;
  /**
   * Atomically applies `change` to the document `id`, but only if it also matches `where`.
   * Returns the updated document, or null when it is missing or doesn't match. This is a single
   * statement in each database, so it is safe across processes (use it for counters and limits).
   */
  updateWhere(id: string, where: Filter, change: Change<T>): Promise<T | null>;
}

/**
 * A database, and the only thing the rest of the platform may depend on. Documents are plain JSON: their fields keep their
 * order, and what JSON leaves out (`undefined`) isn't stored.
 */
export interface DataStore {
  collection<T extends Doc = Doc>(name: string): Collection<T>;
  /**
   * Applies every step or none, in order; returns each step's document (null for deletes). SQLite and PostgreSQL: a transaction.
   * MongoDB: a transaction on a replica set; a single server has none, so there a failed step is undone step by step,
   * and a crash in the middle can leave a batch half done.
   */
  batch(ops: BatchOp[]): Promise<(Doc | null)[]>;
  /** Makes a collection's indexes of this `group` exactly these: creates what is missing, drops the group's others. Throws DuplicateKeyError if existing documents break a unique rule. */
  setIndexes(collection: string, group: string, specs: IndexSpec[]): Promise<void>;
  /** Removes a collection with everything in it. */
  drop(collection: string): Promise<void>;
  /** The names of the collections there are. With `scan` and `load`, what it takes to move to another database (see copy.ts). */
  collections(): Promise<string[]>;
  /** Every document, page by page, in the order they were added where the database knows it. What changes meanwhile may or may not be in it. */
  scan(collection: string, pageSize?: number): AsyncIterable<Doc[]>;
  /** Writes whole documents: adds those that are new (in this order) and replaces the others. Either all or, in a database without transactions, possibly some. */
  load(collection: string, docs: Doc[]): Promise<void>;
  close(): Promise<void>;
}

/** What an addon of type "database" exports by default. It runs inside OpenShop itself. */
export interface DatabaseDriver {
  /**
   * Opens the database these settings name, and fails if it can't be used. `dir`: this server's folder for databases that
   * are files. The errors are here for drivers that aren't part of OpenShop: `insert` and `batch` have to throw exactly these.
   */
  open(o: { settings: Record<string, unknown>; dir: string; DuplicateKeyError: typeof DuplicateKeyError; BatchError: typeof BatchError }): Promise<{ store: DataStore; /** What it is and where, in a few words, without passwords. */ about: string }>;
}

/** JSON text without what some databases can't keep: the character 0 and halves of characters become �. */
export const storable = (json: string): string => json.replace(/\\\\|\\u(?:0000|d[89a-f][0-9a-f]{2})/g, (m) => (m === "\\\\" ? m : "\uFFFD"));
