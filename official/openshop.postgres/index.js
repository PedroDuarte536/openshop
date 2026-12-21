import { PostgresDataStore } from "./store.ts";

/** @type {import("@openshop/db").DatabaseDriver} */
export default {
  async open({ settings }) {
    const url = String(settings.url), schema = String(settings.schema ?? "openshop");
    if (!/^postgres(ql)?:\/\//.test(url) || !URL.canParse(url)) throw new Error("The connection string must look like postgres://user:password@host:5432/database");
    if (!/^[a-z_][a-z0-9_]{0,39}$/.test(schema)) throw new Error("The schema's name needs small letters, digits and _");
    const store = new PostgresDataStore(url, schema), u = new URL(url);
    try { return { store, about: `${await store.about()} at ${u.host}, database ${decodeURIComponent(u.pathname.slice(1)) || u.username}, schema ${schema}` }; }
    catch (e) { await store.close(); throw e; }
  },
};
