import { join } from "node:path";
import { buildServer } from "./server";
import { config, ignoredSettings } from "./config";
import { closeLedger, ledgerReady, openLedger, openSharedLedger } from "./meter";
import { keyGoesTo } from "./llm";
import { authConfig } from "./platform/auth";
import { connect, migrate, type Db } from "./platform/db";

const auth = authConfig();
let db: Db | undefined;
if (config.databaseUrl) {
  try { db = await connect(config.databaseUrl); await migrate(db, console.log); }
  catch (e) {
    // with accounts, saved designs live there: stop, and let systemd start again. Without, only traces do.
    if (auth) throw e;
    console.log(`postgres unavailable (${(e as Error).message}); traces go to a file`);
    await db?.close().catch(() => {});
    db = undefined;
  }
}
const app = await buildServer({ db, auth: auth ?? undefined, threads: config.engineThreads });
if (auth) app.log.info(`accounts on: sign-in with ${auth.issuer}`);
// before listen: no call goes uncounted
const ledgerFile = join(config.dataDir, "spend.jsonl"), say = (m: string) => app.log.info(m);
if (db) await openSharedLedger(db, ledgerFile, say);
else if (config.databaseUrl) { closeLedger(); say("spend ledger: the database that holds it is not reachable; live AI is off until the server restarts"); }
else openLedger(ledgerFile, say);
app.log.info(!config.liveAi ? "live AI: off (LIVE_AI=off); answers come from code" : !ledgerReady() ? "live AI: off, as spending cannot be counted; answers come from code" : `live AI: on, with each person's own key, sent to ${keyGoesTo()}`);
const ignored = ignoredSettings();
if (ignored.length) app.log.warn(`these settings no longer do anything: ${ignored.join(", ")}. Each person adds their own API key in AI settings.`);
await app.listen({ port: config.port, host: config.host });

function shutdown() {
  app.close().then(() => db?.close()).then(() => process.exit(0));
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
