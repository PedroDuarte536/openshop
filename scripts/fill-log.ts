// Demo only: adds made-up entries to the activity log (100,000 unless you say otherwise), so that a shop has enough in it
// for moving to another database to take a while. With the server's own environment, also while it runs:
//
//   DB_PATH=… ADDONS_DIR=… SECRETS_KEY_FILE=… node scripts/fill-log.ts 100000
import { addonConfig } from "../apps/api/src/addons/config.ts";
import { activityId } from "../apps/api/src/activity.ts";
import { createDatabase } from "../apps/api/src/database/database.ts";

const total = Number(process.argv[2] ?? 100_000), PAGE = 1000;
const database = createDatabase(addonConfig()), store = await database.open();
for (let n = 0; n < total; n += PAGE) {
  await store.load("activity", Array.from({ length: Math.min(PAGE, total - n) }, (_, i) => {
    const at = new Date(Date.now() - (n + i) * 60_000).toISOString();
    return { id: activityId(at), at, kind: "page_view", userId: null, path: "/products", feature: "products", ip: "127.0.0.1", userAgent: "Made up for the demo" };
  }));
}
console.log(`Added ${total} entries to the activity log.`);
await database.close();
await store.close();
