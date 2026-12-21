// Draws pages in a process of its own, which can read the compiled pages and nothing else: no other files, no network,
// no programs. (Everything a page needs comes with the request.)
import { pathToFileURL } from "node:url";

const { draw } = await import(pathToFileURL(process.argv[2]).href);
process.on("message", async ({ id, page }) => {
  try { process.send({ id, drawn: await draw(page) }); } catch (e) { process.send({ id, error: String(e?.stack ?? e).slice(0, 4000) }); }
});
process.on("disconnect", () => process.exit(0));
process.send({ ready: true });
