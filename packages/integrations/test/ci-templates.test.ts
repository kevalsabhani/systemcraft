// The GitHub Action and the GitLab job, run here as those services run them: their own shell lines, with the command line
// as it ships and a stand-in for the GitHub command.
import { beforeAll, describe, expect, it } from "vitest";
import { build } from "esbuild";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parse } from "yaml";
import { sampleW1 } from "@systemcraft/engine";

const root = resolve(__dirname, "../../.."), dir = mkdtempSync(join(tmpdir(), "sc-ci-")), repo = join(dir, "repo"), cli = join(dir, "systemcraft.cjs");
const sh = (script: string, env: Record<string, string>) => {
  const r = spawnSync("bash", ["--noprofile", "--norc", "-eo", "pipefail", "-c", script], { cwd: repo, encoding: "utf8", env: { PATH: `${dir}/bin:${process.env.PATH}`, HOME: dir, GIT_CONFIG_GLOBAL: "/dev/null", ...env } });
  return { code: r.status, out: r.stdout + r.stderr };
};
const git = (...a: string[]) => { const r = spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...a], { cwd: repo, encoding: "utf8" }); if (r.status) throw new Error(r.stderr); return r.stdout.trim(); };
let empty = "", first = "";
// the image and a server being installed run the tests too, and have no git. CI does
const hasGit = spawnSync("git", ["--version"]).status === 0;

beforeAll(async () => {
  if (!hasGit) return;
  await build({ entryPoints: [join(root, "packages/integrations/src/bin.ts")], bundle: true, platform: "node", format: "cjs", outfile: cli, logLevel: "error" });
  mkdirSync(repo); mkdirSync(join(dir, "bin"));
  writeFileSync(join(dir, "bin", "gh"), `#!/bin/sh\necho "$@" >> ${dir}/gh.log\n`); chmodSync(join(dir, "bin", "gh"), 0o755);
  git("init", "-q"); git("commit", "-q", "--allow-empty", "-m", "empty"); empty = git("rev-parse", "HEAD");
  writeFileSync(join(repo, "design.json"), JSON.stringify(sampleW1())); git("add", "."); git("commit", "-qm", "first"); first = git("rev-parse", "HEAD");
  const more = sampleW1(); more.nodes[1].tier.replicas = 10;
  writeFileSync(join(repo, "design.json"), JSON.stringify(more));
}, 60_000);

const ARGS = "--budget 2000 --max-cost-increase 20";
describe.skipIf(!hasGit)("the GitHub Action", () => {
  const step = parse(readFileSync(join(root, "ci/action.yml"), "utf8")).runs.steps[0].run as string;
  const run = (base: string) => sh(step, { DESIGN: "design.json", ARGS, BASE_SHA: base, PR: "7", CLI: cli, RUNNER_TEMP: dir, GITHUB_STEP_SUMMARY: join(dir, "summary.md") });
  it("passes a design that is new, and comments", () => {
    const r = run(empty);
    expect(r).toMatchObject({ code: 0 }); expect(r.out).toContain("| | Now | Limit |");
    expect(readFileSync(join(dir, "gh.log"), "utf8")).toContain("pr comment 7");
  });
  it("fails a change that costs too much", () => { const r = run(first); expect(r.code).toBe(1); expect(r.out).toContain("The cost rises by 55.9%"); });
});
describe.skipIf(!hasGit)("the GitLab job", () => {
  const lines = (parse(readFileSync(join(root, "ci/gitlab-systemcraft.yml"), "utf8")).systemcraft.script as string[])
    .filter((l) => !/apt-get|SYSTEMCRAFT_CLI_URL/.test(l)).join("\n").replaceAll("/tmp/systemcraft.cjs", cli).replaceAll("/tmp/before.json", join(dir, "gl-before.json"));
  const run = (base: string) => sh(lines, { SYSTEMCRAFT_DESIGN: "design.json", SYSTEMCRAFT_ARGS: ARGS, CI_MERGE_REQUEST_DIFF_BASE_SHA: base });
  it("does the same", () => {
    expect(run(empty)).toMatchObject({ code: 0 });
    const r = run(first); expect(r.code).toBe(1); expect(r.out).toContain("The cost rises by 55.9%");
    expect(existsSync(join(repo, "systemcraft.md"))).toBe(true);
  });
});
