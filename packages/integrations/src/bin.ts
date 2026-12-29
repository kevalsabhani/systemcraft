#!/usr/bin/env node
import { main } from "./cli";
// a reader such as "head" that has seen enough is not an error
process.stdout.on("error", (e: NodeJS.ErrnoException) => { if (e.code !== "EPIPE") throw e; process.exit(); });
void Promise.resolve(main(process.argv.slice(2))).then((code) => { process.exitCode = code; });
