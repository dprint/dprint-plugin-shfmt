/**
 * Checks for a shfmt (mvdan.cc/sh) update. When there is one, it bumps the
 * dependency and runs the checks, but doesn't commit anything. It's run
 * locally by the daily maintenance automation, which does any fixing, the
 * review, the PR and the release itself.
 */
import { $, semver } from "automation";

const modulePath = "mvdan.cc/sh/v3";
const rootDirPath = $.path(import.meta.dirname!).parentOrThrow();
const goModPath = rootDirPath.join("go.mod");
const currentVersion = getGoModVersion();

$.logStep("Getting latest version...");
const latestVersion = await getLatestVersion();
if (semver.compare(semver.parse(currentVersion), semver.parse(latestVersion)) >= 0) {
  $.log("No new update found. Exiting.");
  Deno.exit(0);
}

$.log(`Found new version: ${currentVersion} -> ${latestVersion}`);
const isPatchBump = semver.parse(currentVersion).major === semver.parse(latestVersion).major
  && semver.parse(currentVersion).minor === semver.parse(latestVersion).minor;
$.logStep("Updating go.mod...");
// this also raises the go directive when the new version needs a newer Go
await $`go get ${modulePath}@v${latestVersion}`.cwd(rootDirPath);
await $`go mod tidy`.cwd(rootDirPath);

// fixing a failure, reviewing a minor bump for new options, and the commit,
// PR and release are done by the maintenance automation that runs this script.
$.logStep("Running checks (vet + test + wasm build)...");
const checks = await runChecks();
const summary = `Updated shfmt ${currentVersion} -> ${latestVersion} (${isPatchBump ? "patch" : "minor"}).`;
if (!checks.passed) {
  $.log(checks.output);
  $.logError(`${summary} Checks failed.`);
  Deno.exit(1);
}
$.log(`${summary} Checks passed.`);

// the wasm build is included because TinyGo can fail on code that the Go
// compiler accepts. `inheritPiped` + `captureCombined` streams the output live
// while also capturing it, so a failure can be printed again with the summary.
async function runChecks(): Promise<{ passed: boolean; output: string }> {
  const results = [];
  for (const command of checkCommands()) {
    results.push(await capture(command()));
  }
  const failures = results.filter((r) => r.code !== 0);
  return {
    passed: failures.length === 0,
    output: failures.map((r) => r.combined).join("\n\n"),
  };
}

function capture(command: ReturnType<typeof $>) {
  return command
    .stdout("inheritPiped")
    .stderr("inheritPiped")
    .captureCombined()
    .noThrow();
}

// a function (not a top-level const) so it is hoisted -- `runChecks` is called
// from top-level code above before a const declared here would be initialized.
function checkCommands() {
  return [
    () => $`go vet ./...`.cwd(rootDirPath),
    () => $`go test ./...`.cwd(rootDirPath),
    () => $`deno run -A ./scripts/build.ts`.cwd(rootDirPath),
  ];
}

function getGoModVersion() {
  const match = goModPath.readTextSync().match(/^\s*mvdan\.cc\/sh\/v3 v(\S+)$/m);
  const version = match?.[1];
  if (version == null) {
    throw new Error(`Could not find ${modulePath} version in go.mod.`);
  }
  $.logLight(`Found ${modulePath} version in go.mod:`, version);
  return version;
}

async function getLatestVersion() {
  const data = await $.request(`https://proxy.golang.org/${modulePath}/@latest`)
    .json<{ Version?: string }>();
  const version = data.Version?.replace(/^v/, "");
  if (version == null) {
    throw new Error(`Could not find the latest version of ${modulePath} on the Go module proxy.`);
  }
  $.logLight(`Latest ${modulePath} version:`, version);
  return version;
}
