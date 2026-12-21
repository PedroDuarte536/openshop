// Builds the zips of docs/test-guide/addons from examples/addons: the sample as it is, later versions of it, and one with
// mistakes. Run after changing a sample: node scripts/build-sample-addons.ts
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { zip, type Files } from "../apps/api/test/addon-helpers.ts";

const at = (p: string) => new URL(`../${p}`, import.meta.url);
const OUT = at("docs/test-guide/addons/");
type Manifest = Record<string, any>;

export function sampleZips(): Record<string, Buffer> {
  const read = (id: string, base = "examples/addons"): Files => Object.fromEntries(readdirSync(at(`${base}/${id}/`), { recursive: true, withFileTypes: true }).filter((f) => f.isFile() && !f.parentPath.includes("node_modules"))
    .map((f) => `${f.parentPath.replace(/\/$/, "")}/${f.name}`.split(`${id}/`).pop()!).sort().map((f) => [f, readFileSync(at(`${base}/${id}/${f}`), "utf8")]));
  const variant = (id: string, edit: (m: Manifest, files: Record<string, string>) => void = () => undefined, base?: string) => {
    const files = read(id, base) as Record<string, string>, m = JSON.parse(files["openshop.addon.json"]) as Manifest;
    delete m.$schema;
    edit(m, files);
    files["openshop.addon.json"] = `${JSON.stringify(m, null, 2)}\n`;
    return zip(Object.fromEntries(Object.entries(files).map(([k, v]) => [`${id}/${k}`, v])));
  };
  const upgrade = (body: string) => (m: Manifest, files: Record<string, string>) => { files["index.js"] = files["index.js"].replace("export default {\n", `export default {\n  async onUpgrade(ctx, { from }) {\n    ${body}\n  },\n\n`); };
  return {
    "1-acme.parcel-1.0.0.zip": variant("acme.parcel"),
    // Asks for more, gives every shipment a tracking address, and from now on allows one shipment per order.
    "2-acme.parcel-1.1.0.zip": variant("acme.parcel", (m, files) => {
      m.version = "1.1.0";
      m.capabilities.data.push("customers.read");
      m.storage.collections.shipments.indexes.push({ fields: ["orderId"], unique: true });
      m.storage.fields.order.tracking = { type: "string", title: "Tracking" };
      upgrade('const all = await ctx.data.collection("shipments").find({}, { limit: 1000 });\n    for (const s of all) await ctx.fields.set("order", s.orderId, { tracking: `https://acme.example/${s.id}` });\n    await ctx.log.info(`Upgraded from ${from}: ${all.length} shipments have a tracking address now.`);')(m, files);
    }),
    "3-acme.parcel-1.2.0-broken-upgrade.zip": variant("acme.parcel", (m, files) => { m.version = "1.2.0"; m.capabilities.data.push("customers.read"); upgrade('throw new Error(`I can\'t read the data of version ${from}`);')(m, files); }),
    "4-with-mistakes.zip": variant("acme.parcel", (m) => { m.id = "Acme Parcel"; m.colour = "red"; m.events.push("order.deleted"); m.storage.fields.order.shipmentId.type = "text"; }),
    "5-code-does-not-start.zip": variant("acme.parcel", (m, files) => { m.id = "acme.broken"; m.name = "Broken"; files["index.js"] = `import "./not-there.js";\n${files["index.js"]}`; }),
    "6-acme.troublemaker-1.0.0.zip": variant("acme.troublemaker"),
    "7-acme.gift-1.0.0.zip": variant("acme.gift"),
    // The same with a mistake in the component: it installs, but the shop's pages can't be compiled with it.
    "8-acme.gift-1.1.0-broken-component.zip": variant("acme.gift", (m, files) => { m.version = "1.1.0"; files["shop/Wrapping.svelte"] = files["shop/Wrapping.svelte"].replace("</script>", "let {;</script>"); }),
    "9-acme.pickup-1.0.0.zip": variant("acme.pickup"),
    "10-acme.nord-1.0.0.zip": variant("acme.nord"),
    // A mistake in its layout: it can be installed, but not be used.
    "11-acme.nord-1.1.0-broken.zip": variant("acme.nord", (m, files) => { m.version = "1.1.0"; files["Layout.astro"] = files["Layout.astro"].replace("<main><slot /></main>", "<main><slot /></main>{settings.}"); }),
    "12-acme.extras-1.0.0.zip": variant("acme.extras"),
    // Not a sample: OpenShop's own addon for delivery.
    "13-openshop.delivery-1.1.0.zip": variant("openshop.delivery", undefined, "official"),
  };
}

if (import.meta.main) {
  rmSync(OUT, { recursive: true, force: true });
  mkdirSync(OUT, { recursive: true });
  for (const [name, z] of Object.entries(sampleZips())) { writeFileSync(new URL(name, OUT), z); console.log(name, z.length); }
}
