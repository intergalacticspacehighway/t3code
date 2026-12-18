#!/usr/bin/env node

// Writes the classes a release build loads at launch as baseline-profile rules with source names.
// Record a build prebuilt with T3_ANDROID_BASELINE_PROFILE=0, or its own profile is recorded too.
// Usage (adb's default device or ANDROID_SERIAL), after installing it and signing in:
// node scripts/generate-android-baseline-profile.mts <package> <R8 mapping.txt>

import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

const LAUNCHES = 10;
const RUN_MS = 5_000;
const output = NodePath.resolve(import.meta.dirname, "../plugins/android-baseline-prof.txt");

const [packageName, mappingPath] = process.argv.slice(2);
if (!packageName || !mappingPath) {
  console.error("Usage: generate-android-baseline-profile.mts <package> <mapping.txt>");
  process.exit(1);
}

const adb = (...args: string[]) =>
  NodeChildProcess.execFileSync("adb", args, { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const launcher = adb(
  "shell",
  "cmd",
  "package",
  "resolve-activity",
  "--brief",
  "-c",
  "android.intent.category.LAUNCHER",
  packageName,
)
  .trim()
  .split("\n")
  .at(-1)
  ?.trim();
if (!launcher?.includes("/")) throw new Error(`No launcher activity for ${packageName}`);

// ART writes a profile a while after launch; dump-profiles flushes the running process instead,
// so each launch only needs to reach its first screen.
let dump = "";
for (let launch = 0; launch < LAUNCHES; launch++) {
  adb("shell", "am", "force-stop", packageName);
  adb("shell", "am", "start", "-W", "-n", launcher);
  await sleep(RUN_MS);
  const saved = adb(
    "shell",
    "cmd",
    "package",
    "dump-profiles",
    "--dump-classes-and-methods",
    packageName,
  );
  const file = saved.match(/Profile saved to '([^']+)'/)?.[1];
  if (!file) throw new Error(`dump-profiles failed: ${saved}`);
  dump = adb("shell", "cat", file);
}
adb("shell", "am", "force-stop", packageName);

const sourceNames = new Map<string, string>();
for (const line of NodeFS.readFileSync(mappingPath, "utf8").split("\n")) {
  const match = /^(\S+) -> (\S+):$/.exec(line);
  if (match) sourceNames.set(match[2]!, match[1]!);
}

const classes = new Set<string>();
for (const line of dump.split("\n")) {
  const match = /^[HSP]*L([^;]+);/.exec(line);
  if (!match) continue;
  const name = match[1]!.replaceAll("/", ".");
  classes.add((sourceNames.get(name) ?? name).replaceAll(".", "/"));
}

// One rule per class keeps the list valid when method signatures change between releases.
const rules = [...classes].toSorted().flatMap((name) => [`L${name};`, `HSPL${name};->**(**)**`]);
NodeFS.writeFileSync(output, `${rules.join("\n")}\n`);
console.log(`Wrote ${classes.size} classes to ${output}`);
