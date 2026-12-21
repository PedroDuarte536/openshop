// Every tunable number of the API in one place.
//
// - Values read with `env(...)` can be changed when the server starts, with an environment variable. They are
//   validated (whole numbers within the bounds given here); a wrong value stops the server with a clear message,
//   rather than running with a surprising limit.
// - The other values are product rules and security limits: they change here, in code, with a review.
// Libraries keep their own documented limits: packages/pricing (LIMITS in model.ts) and packages/renderer
// (MAX_NODES and prop bounds in model.ts), because the backoffice uses them too.

const KB = 1024, MB = 1024 * KB;
const SECOND = 1000, MINUTE = 60 * SECOND, HOUR = 60 * MINUTE, DAY = 24 * HOUR;

export class ConfigError extends Error {
  constructor(message: string) { super(message); this.name = "ConfigError"; }
}

/** A whole number from the environment, within [min, max]; `fallback` when unset. */
export function envInt(vars: Record<string, string | undefined>, name: string, fallback: number, min: number, max: number): number {
  const raw = vars[name];
  if (raw === undefined || raw.trim() === "") return fallback;
  if (!/^\d+$/.test(raw.trim())) throw new ConfigError(`${name} must be a whole number (got "${raw}")`);
  const n = Number(raw.trim());
  if (n < min || n > max) throw new ConfigError(`${name} must be between ${min} and ${max} (got ${n})`);
  return n;
}

export function loadConfig(vars: Record<string, string | undefined> = process.env) {
  const env = (name: string, fallback: number, min: number, max: number) => envInt(vars, name, fallback, min, max);
  return {
    http: {
      /** JSON request bodies (everything except uploads and imports). [env HTTP_BODY_LIMIT_KB] */
      bodyLimitBytes: env("HTTP_BODY_LIMIT_KB", 1024, 64, 10 * 1024) * KB,
    },
    uploads: {
      /** Largest image upload (also the largest image file an import may copy). [env UPLOAD_MAX_MB] */
      maxImageBytes: env("UPLOAD_MAX_MB", 5, 1, 50) * MB,
      /** Uploads never change (random names), so browsers may keep them for a year. */
      cacheMaxAgeSeconds: 365 * 24 * 3600,
      /** Random bytes in an upload's file name (32 hex characters: unguessable, never reused). */
      nameBytes: 16,
    },
    auth: {
      /** How long a backoffice sign-in lasts. [env ADMIN_SESSION_HOURS] */
      adminSessionSeconds: env("ADMIN_SESSION_HOURS", 8, 1, 24 * 7) * 3600,
      /** Backoffice sign-in throttling: failures per IP within the window. */
      loginMaxFailures: 10, loginWindowMs: MINUTE,
    },
    accounts: {
      /** How long a customer stays signed in. [env CUSTOMER_SESSION_DAYS] */
      sessionSeconds: env("CUSTOMER_SESSION_DAYS", 30, 1, 365) * 24 * 3600,
      /** How long an activation or password-reset link works. [env ACCOUNT_LINK_HOURS] */
      linkTtlMs: env("ACCOUNT_LINK_HOURS", 72, 1, 24 * 30) * HOUR,
      passwordMinLength: 10,
      /** Customer sign-in throttling. */
      loginMaxFailures: 10, loginWindowMs: 10 * MINUTE,
    },
    discounts: {
      /** Wrong discount codes per IP and cart before a pause (codes can't be guessed). */
      codeMaxFailures: 10, codeWindowMs: 10 * MINUTE,
      /** Codes list and redemptions: page sizes, and the most rows a CSV download holds. */
      listPageSize: 100, listMaxPageSize: 500, csvMaxRows: 100_000,
    },
    caches: {
      /** Shop settings, active offers and each visitor's prices are kept this long (other servers catch up within it). */
      settingsMs: 30 * SECOND, offersMs: 30 * SECOND, visitorPricesMs: 30 * SECOND,
      /** Visitor contexts (signed-in customer, cart code…) whose prices are kept at once. */
      visitorPriceContexts: 500,
      /** Throttles forget old keys beyond this many. */
      limiterMaxKeys: 50_000,
    },
    search: {
      /**
       * Suggestions while typing: shortest and longest text, how many products and categories, and their own rate
       * limit per visitor (IP), higher than searches because typing sends several requests.
       */
      suggest: { minQueryLength: 2, maxQueryLength: 100, products: 6, categories: 3, rateBurst: 120, ratePerSecond: 5 },
      /**
       * "Searches with no results": the longest text kept, how many different texts a day, how long they are kept,
       * and how many a visitor can add (a burst, then one every 10 seconds).
       */
      misses: { maxLength: 100, maxTextsPerDay: 2000, retentionDays: 90, perVisitorBurst: 10, perVisitorPerSecond: 0.1, reportRows: 500 },
      /** Shop searches per visitor (IP): a burst, then this many per second. [env SEARCH_RATE_BURST, SEARCH_RATE_PER_SECOND] */
      rateBurst: env("SEARCH_RATE_BURST", 60, 1, 10_000), ratePerSecond: env("SEARCH_RATE_PER_SECOND", 2, 1, 1000),
      /** How often a server checks whether another changed the catalogue, and the longest an index is used. */
      versionCheckMs: SECOND, maxIndexAgeMs: MINUTE,
      /** From this many products, shop searches use the previous index while a new one builds. [env SEARCH_BACKGROUND_REBUILD_FROM] */
      backgroundRebuildFrom: env("SEARCH_BACKGROUND_REBUILD_FROM", 5000, 0, 10_000_000),
      /** Stock at or below this (and above 0) is "low" in the backoffice. */
      lowStock: 3,
      maxQueryWords: 10, shopMaxQueryLength: 100, adminMaxQueryLength: 200,
      /** Prefix search: most dictionary words one typed prefix may expand to. */
      maxPrefixExpansion: 300,
      /** Typo tolerance (plan §2.5.4). */
      fuzzy: { minWordLength: 5, maxCandidates: 5, maxCorrectedWords: 3, maxDictionaryWords: 200_000 },
      shopPageSize: 24, shopMaxPageSize: 48, shopMaxPage: 200,
      adminPageSize: 50, adminMaxPageSize: 200, pickerPageSize: 20, maxLookupIds: 500,
      maxFilterKeys: 20, maxFilterValues: 50, maxCategoryFilters: 50, shopMaxCategoryFilters: 20,
    },
    export: { maxRows: 100_000, chunkSize: 500 },
    import: {
      /** Largest import file. [env IMPORT_MAX_MB] */
      maxBytes: env("IMPORT_MAX_MB", 10, 1, 100) * MB,
      /** Most products in one file. [env IMPORT_MAX_ROWS] */
      maxRows: env("IMPORT_MAX_ROWS", 20_000, 1, 200_000),
      maxColumns: 200, maxCellLength: 10_000, maxLineLength: 100_000,
      /** Rows applied between progress updates (and pauses that keep the server responsive). */
      batchSize: 200,
      /** Import jobs and their rows are kept this long. [env IMPORT_RETENTION_DAYS] */
      retentionMs: env("IMPORT_RETENTION_DAYS", 30, 1, 365) * DAY,
      /** One import at a time: a lock that a crashed import gives up after this long. */
      lockTtlMs: 10 * MINUTE,
      /** Images copied from the server folder: most different files and total size per import. */
      maxMediaFiles: 2000, maxMediaBytes: 500 * MB, maxMediaPathLength: 1024,
      /**
       * https:// images named in a file (C7): the time allowed for one image (all redirects included), the most
       * redirects followed, how many downloads run at once, and how long a preview's checks are remembered.
       */
      remote: { timeoutMs: 10 * SECOND, maxRedirects: 3, concurrency: 4, probeCacheMs: 15 * MINUTE },
      /** Preview warnings: a price change above this share, more new visible products than this. */
      priceJumpWarning: 0.5, manyVisibleWarning: 20,
    },
    catalogue: {
      maxPriceCents: 100_000_000, maxStock: 1_000_000,
      maxNameLength: 200, maxDescriptionLength: 5000, maxImages: 10, maxAttributesPerProduct: 100,
      maxProperties: 200, maxOptionsPerProperty: 500, maxTextValueLength: 200, maxMultiValues: 20,
      bundle: { minComponents: 2, maxComponents: 20, maxQty: 99 },
      variants: { maxDifferentiators: 5, maxMembers: 100 },
    },
    addons: {
      /** Largest addon zip. [env ADDON_MAX_MB] */
      maxZipBytes: env("ADDON_MAX_MB", 20, 1, 200) * MB,
      /** An addon's own files once unpacked (its npm dependencies aren't counted here). */
      maxUnpackedBytes: 200 * MB, maxFiles: 5000, maxPathLength: 240, maxManifestBytes: 256 * KB,
      /** npm packages one addon may bring in, and how long npm may take to fetch them or to look for known problems. */
      maxDependencies: 500, maxLockfileBytes: 10 * MB, npmInstallMs: 5 * MINUTE, npmAuditMs: 20 * SECOND,
      /** One install, upgrade or removal at a time: a lock that a crashed one gives up after this long. */
      lockTtlMs: 10 * MINUTE,
      runtime: {
        /** Each running addon is a process of its own with at most this much memory. [env ADDON_MEMORY_MB] */
        memoryMb: env("ADDON_MEMORY_MB", 128, 32, 4096),
        /** Everything the process holds (its code and raw buffers included); checked this often while it works (Linux). */
        maxResidentMb: env("ADDON_MEMORY_MB", 128, 32, 4096) * 2 + 128, memoryCheckMs: SECOND,
        /** How long an addon may take to start, and for its hooks (installing, upgrading…), its settings check and one event. */
        startMs: 15 * SECOND, hookMs: 2 * MINUTE, configureMs: 30 * SECOND, eventMs: MINUTE,
        /** And for what someone is waiting for on one of its backoffice pages; the largest answer it may give. */
        actionMs: 30 * SECOND, maxAnswerBytes: 5 * MB,
        /** How many records one press of an addon's button may be for. */
        maxSelected: 200,
        /** The same for its blocks in the shop, where every visitor can ask. */
        shopActionMs: 10 * SECOND, maxShopAnswerBytes: 200 * KB, shopRateBurst: 60, shopRatePerSecond: 2,
        /** After a timeout: an addon that doesn't even answer this quickly is stuck, and ended. */
        pingMs: 2 * SECOND,
        /** An addon that has nothing to do is stopped; it starts again when it is needed. */
        idleMs: 5 * MINUTE,
        /** This many crashes within the window and it stays off until the owner starts it again. */
        maxCrashes: 5, crashWindowMs: 10 * MINUTE,
        /** Its requests to other servers. */
        fetchMs: 15 * SECOND, maxFetchMs: 30 * SECOND, maxRequestBytes: 5 * MB, maxResponseBytes: 5 * MB,
        /** Its own data: the size of one document, results per search, steps per batch. */
        maxDocBytes: 256 * KB, findLimit: 100, maxFindLimit: 1000, maxBatch: 100,
        maxShopFindLimit: 200,
      },
      events: {
        /** How often to look for events that are due (new ones are handed over at once), and how many run at a time per addon. */
        pollMs: 5 * SECOND, concurrency: 4,
        /** Waits between attempts. After the last one the event is kept as failed until the owner tries again. */
        retryMs: [10 * SECOND, 30 * SECOND, 2 * MINUTE, 10 * MINUTE, HOUR, 3 * HOUR, 8 * HOUR],
        keepDoneMs: 7 * DAY, keepFailedMs: 30 * DAY,
        /** Product changes are collected this long and handed over together, at most this many per event. */
        productWindowMs: SECOND, productsPerEvent: 200,
      },
      log: { keep: 500, perMinute: 120, maxLength: 2000 },
    },
    site: {
      /** Changes that come together are published together; changed stock can wait longer. */
      debounceMs: 150, stockMs: 10 * SECOND, retryMs: MINUTE,
      /** How often to look for changes made by other server processes. */
      pollMs: 5 * SECOND,
      compileMs: 3 * MINUTE, drawAtOnce: 8,
      /** How long saving a page waits until visitors can see it. */
      settleMs: 15 * SECOND,
      lockWaitMs: 200, lockStaleMs: 20 * SECOND, keepAssetsMs: 30 * DAY,
      /** Themes someone looks at before using them: how long the link works, and how long the compiled pages are kept. */
      previewMs: 2 * HOUR, keepPreviewMs: DAY,
      /** How long CDNs may keep a page. */
      cacheSeconds: 60,
    },
    checkout: {
      /** How long an addon may take to say what its steps ask and cost; answers are used again for the same cart. */
      addonMs: 10 * SECOND, reuseMs: MINUTE, lastAnswerMs: 10 * MINUTE,
      maxChargeCents: 100_000_000, maxCharges: 20, maxStepFields: 30,
      /** Answers per visitor (IP): a burst, then this many per second. */
      rateBurst: 60, ratePerSecond: 1,
      /** Orders from other systems, while addons take part in the checkout. */
      orderRateBurst: 300, orderRatePerSecond: 5,
      /** Placing one order may take this long before the cart can be used again. */
      placeMs: MINUTE,
      /** Carts nobody touched (the cart cookie lasts 30 days). */
      keepCartsMs: 31 * DAY,
    },
    /** Moving the shop to another database. */
    database: {
      /** How often each server looks whether there is a move, and how old that may be when it is about to change something. */
      pollMs: SECOND, freshMs: 5 * SECOND,
      /** Each server shows this often that it is there. One that hasn't for this long is taken for stopped. */
      presenceMs: 5 * SECOND, goneMs: 25 * SECOND,
      /** How long every server has to answer that it can reach the new database, and that nothing is being changed any more. */
      answerMs: 45 * SECOND,
      /** A change waits this long for the last part of a move; then whoever made it is asked to try again. */
      maxWaitMs: 2 * MINUTE,
      /** Opening a database, and trying everything OpenShop needs from it. */
      openMs: 20 * SECOND, checkMs: 2 * MINUTE,
      /** Passes over everything while the shop goes on; the last part begins when a pass finds no more than this many differences. */
      maxPasses: 8, fewChanges: 100,
    },
    orders: { maxLines: 50, maxQty: 99 },
    insights: { maxDays: 366 },
  };
}

export type Config = ReturnType<typeof loadConfig>;

/** The configuration of this server process (read once, at start-up). */
export const CONFIG: Config = loadConfig();
