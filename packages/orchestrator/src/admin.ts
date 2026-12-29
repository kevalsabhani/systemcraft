// The operator's command for accounts. Run it as root on the server, or inside the container:
//   node dist/admin.js block ana@example.com      ends their sessions and keeps them out
//   node dist/admin.js unblock ana@example.com
//   node dist/admin.js sign-ins [ana@example.com]  the last 50, newest first
import { existsSync, readFileSync } from "node:fs";
import { connect, type Db } from "./platform/db";
import { Accounts } from "./platform/store";

export async function admin(db: Db, [command, email]: string[], say: (line: string) => void): Promise<number> {
  const accounts = new Accounts(db);
  if ((command === "block" || command === "unblock") && email?.includes("@")) {
    const n = await accounts.block(email, command === "block");
    say(n ? `${email}: ${command === "block" ? "blocked, and signed out everywhere" : "may sign in again"}` : `No account has the address ${email}.`);
    return n ? 0 : 1;
  }
  if (command === "sign-ins") {
    for (const s of await accounts.signIns(email ?? null)) say([s.at, s.ok ? "ok" : `refused (${s.reason})`, s.email, s.network].join("  "));
    return 0;
  }
  say("Usage: admin.js block EMAIL | unblock EMAIL | sign-ins [EMAIL]");
  return 2;
}

/** From the environment, or from the settings file of a server that setup.sh installed. */
function databaseUrl(): string {
  const file = process.env.ENV_FILE ?? "/etc/systemcraft/systemcraft.env";
  return process.env.DATABASE_URL || (existsSync(file) ? /^DATABASE_URL=["']?(.*?)["']?\s*$/m.exec(readFileSync(file, "utf8"))?.[1] : "") || "";
}

if (/admin\.(?:js|ts)$/.test(process.argv[1] ?? "")) {
  const url = databaseUrl();
  if (!url) { console.error("DATABASE_URL is not set: this server has no accounts."); process.exit(1); }
  const db = await connect(url);
  try { process.exitCode = await admin(db, process.argv.slice(2), console.log); } finally { await db.close(); }
}
