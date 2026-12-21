// The pages of the shop. They are compiled by tools/compile.ts and drawn by tools/drawer.ts; nobody runs `astro dev`
// here, because the pages only exist together with the server that gives them their data (see src/lib/data.ts).
import svelte from "@astrojs/svelte";
import { defineConfig, passthroughImageService } from "astro/config";
import { realpathSync } from "node:fs";
import { isAbsolute, sep } from "node:path";

/** Instead of a web server, the compiled pages export one function that draws a page. */
const drawing = {
  name: "openshop-drawing",
  hooks: {
    "astro:config:done": ({ setAdapter }) => setAdapter({ name: "openshop-drawing", entrypointResolution: "auto", serverEntrypoint: new URL("./src/entry.ts", import.meta.url), supportedAstroFeatures: { serverOutput: "stable", sharpImageService: "stable" } }),
  },
};

/**
 * Components of addons end up in files everyone can load, so they may only be made of their own files and packages. The
 * server has others next to them: its keys, its database. (tools/compile.ts says which folders are fine, and also starts
 * the compiler without access to any other; this is for what its native parts read by themselves.)
 */
const folders = JSON.parse(process.env.OPENSHOP_FOLDERS ?? "[]").map((f) => realpathSync(f) + sep);
const onlyTheseFiles = {
  name: "openshop-only-these-files", enforce: "pre",
  load(id) {
    const file = id.replace(/[?#].*$/s, "").replace(/^\/@fs\//, "/");
    if (!isAbsolute(file)) return null;
    const refuse = () => new Error(`A component can only use files of its own folder, and packages: ${file.split(sep).pop()} is somewhere else.`);
    let real;
    // Only a path that isn't there is "something Vite makes up". One the compiler may not even look at (the permission
    // model says so, on newer Node versions already when asking for its real path) is the very thing to refuse.
    try { real = realpathSync(file); } catch (e) { if (e?.code === "ENOENT" || e?.code === "ENOTDIR") return null; throw refuse(); }
    if (!folders.some((f) => real.startsWith(f))) throw refuse();
    return null;
  },
};

export default defineConfig({
  output: "server",
  adapter: drawing,
  integrations: [svelte()],
  image: { service: passthroughImageService() },
  devToolbar: { enabled: false },
  // Files never change once they have a name, and are served from the shop's own address.
  build: { assets: "assets/shop", inlineStylesheets: "never" },
  // No script or style is put into the pages, so that the browser can refuse every script that is.
  vite: { plugins: [onlyTheseFiles], build: { assetsInlineLimit: 0 }, ssr: { noExternal: true }, resolve: { dedupe: ["svelte"], alias: { "openshop:shop": new URL("./src/kit/index.ts", import.meta.url).pathname, "openshop:browser": new URL("./src/scripts/lib.ts", import.meta.url).pathname } } },
});
