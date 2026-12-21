import { defineConfig } from 'vitest/config';

// The builder and page tests render whole documents in jsdom; on a busy machine (CI, coverage) they can exceed
// Vitest's 5 s default even though they pass, so allow more time per test.
// Some specs compare the browser's time zone with the shop's (Europe/Lisbon in the fixtures), so they must not depend on
// where they run: the tests' zone is UTC everywhere.
// Node 26 has a localStorage of its own (undefined unless a file is configured) that hides jsdom's: turn it off.
export default defineConfig({ test: { testTimeout: 20_000, env: { TZ: 'UTC' }, execArgv: ['--no-webstorage'] } });
