// Backoffice timings and sizes in one place. Limits enforced by the server live in apps/api/src/config.ts; the
// values here only shape the screens (and stay within the server's limits).
export const UI = {
  /** Products per page in the product list (the server allows up to 200). */
  productPageSize: 50,
  /** Results shown by a product picker while typing. */
  pickerResults: 20,
  /** Rows loaded per tab in the import preview. */
  importPreviewRows: 200,
  /** Wait after the last keystroke before searching. */
  searchDebounceMs: 250,
  /** A destructive button stays "Click to confirm" this long. */
  confirmMs: 3500,
  /** How often a running import is checked. */
  importPollMs: 1000,
  /** How often a move to another database is checked. */
  databasePollMs: 1000,
  /** An addon's own page that hasn't answered by then says so. How often an addon's page looks for new events and log lines, and how soon after "Try again now". */
  addonPageSlowMs: 8000, addonPageReuseMs: 6 * 3600_000, addonRefreshMs: 5000, addonRetryMs: 1200,
  /** Records one press of an addon's button can be for (same as on the server). */
  addonMaxSelected: 200,
  /** A downloaded file's temporary link is released after this long. */
  downloadUrlMs: 1000,
  /** Stock at or below this shows "N left" (same as the server's "low stock" filter). */
  lowStock: 3,
} as const;
