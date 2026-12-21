import { MongoDataStore } from "./store.ts";

/** @type {import("@openshop/db").DatabaseDriver} */
export default {
  async open({ settings }) {
    const url = String(settings.url), database = String(settings.database ?? "openshop");
    if (!/^mongodb(\+srv)?:\/\//.test(url)) throw new Error("The connection string must start with mongodb:// or mongodb+srv://");
    if (!/^[A-Za-z][A-Za-z0-9_-]{0,59}$/.test(database)) throw new Error("The name of the database needs letters, digits, - and _");
    const store = new MongoDataStore(url, database);
    try { return { store, about: `${await store.about()} at ${url.replace(/^[^:]+:\/\/(?:[^@/]*@)?/, "").split(/[/?]/)[0]}, database ${database}` }; }
    catch (e) { await store.close(); throw e; }
  },
};
