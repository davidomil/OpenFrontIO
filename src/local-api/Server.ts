import { chmodSync } from "node:fs";
import { createLocalApi } from "./LocalApi";
import { LocalAuth } from "./LocalAuth";
import { localPublicOrigin } from "./LocalSchemas";
import { LocalStore } from "./LocalStore";
import { ProxySso } from "./ProxySso";

const publicOrigin = localPublicOrigin(process.env.PUBLIC_ORIGIN);
const proxySso = ProxySso.fromEnvironment(process.env);
const apiKey = process.env.API_KEY;
if (!apiKey) throw new Error("API_KEY not set");
process.umask(0o077);
const databasePath =
  process.env.LOCAL_DATABASE_PATH ?? "/var/lib/openfront/local.sqlite";
const store = new LocalStore(databasePath);
chmodSync(databasePath, 0o600);
const auth = new LocalAuth({
  store,
  issuer: `${publicOrigin}/local-api`,
  audience: "localhost",
});
const { server, closeMatchmaking } = createLocalApi({
  store,
  auth,
  apiKey,
  publicOrigin,
  proxySso,
});
server.listen(8787, "127.0.0.1", () =>
  console.log("Local API listening on 127.0.0.1:8787"),
);
for (const signal of ["SIGTERM", "SIGINT"] as const) {
  process.once(signal, () => {
    closeMatchmaking();
    server.close(() => {
      store.close();
      process.exit(0);
    });
    server.closeIdleConnections();
  });
}
