#!/usr/bin/env node
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import {
  chmod,
  copyFile,
  mkdir,
  readFile,
  readdir,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const runtimeRoot = join(repositoryRoot, "agent-runtime");
const runtimeBundle = join(repositoryRoot, "src-tauri", "agent-runtime-bundle");
const sidecarDirectory = join(repositoryRoot, "src-tauri", "binaries");
const productionBuild = process.argv.includes("--production");

function fail(message) {
  process.stderr.write("Agent Runtime packaging failed: " + message + "\n");
  process.exit(1);
}

function run(command, args, cwd) {
  const npmCli = command === "npm" && process.env.npm_execpath;
  const result = spawnSync(npmCli ? process.execPath : command, npmCli ? [npmCli, ...args] : args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (result.error) {
    fail(result.error.message);
  }
  if (result.status !== 0) {
    fail(
      command + " " + args.join(" ") + " failed:\n" +
      (result.stdout || "") + (result.stderr || ""),
    );
  }
  return result.stdout.trim();
}

function sha256(buffer) {
  return createHash("sha256").update(buffer).digest("hex");
}

function getHostTriple() {
  const details = run("rustc", ["-vV"], repositoryRoot);
  const match = details.match(/^host:\s*(.+)$/m);
  if (!match) {
    fail("Could not determine the Rust host target triple.");
  }
  return match[1].trim();
}

async function createProductionRuntimeBundle() {
  const packageJsonPath = join(runtimeRoot, "package.json");
  const lockPath = join(runtimeRoot, "package-lock.json");
  const distPath = join(runtimeRoot, "dist");
  const distInfo = await stat(distPath).catch(() => null);
  if (!distInfo?.isDirectory()) {
    fail("agent-runtime/dist is missing. Build the runtime before packaging.");
  }

  const packageJson = JSON.parse(await readFile(packageJsonPath, "utf8"));
  if (packageJson.type !== "module") {
    fail("Agent Runtime must remain an ES module package.");
  }

  await rm(runtimeBundle, { recursive: true, force: true });
  await mkdir(runtimeBundle, { recursive: true });
  await copyFile(packageJsonPath, join(runtimeBundle, "package.json"));
  if (await stat(lockPath).catch(() => null)) {
    await copyFile(lockPath, join(runtimeBundle, "package-lock.json"));
  }
  await cpDirectory(distPath, join(runtimeBundle, "dist"));

  await cpDirectory(join(runtimeRoot, "workers"), join(runtimeBundle, "workers"));
  const languages = join(runtimeBundle, "resources/tesseract/lang");
  await mkdir(languages, { recursive: true });
  for (const lang of ["eng", "ukr"]) {
    const name = lang + ".traineddata.gz";
    await copyFile(join(repositoryRoot, "public/resources/tesseract/lang", name), join(languages, name));
  }

  // Install production-only dependencies into an isolated bundle tree.
  run("npm", ["ci", "--omit=dev", "--no-audit", "--no-fund"], runtimeBundle);

  const installed = await readdir(join(runtimeBundle, "node_modules"));
  if (installed.length === 0) {
    fail("Production Agent Runtime dependencies were not installed.");
  }
}

async function cpDirectory(source, destination) {
  await mkdir(destination, { recursive: true });
  for (const entry of await readdir(source, { withFileTypes: true })) {
    const sourcePath = join(source, entry.name);
    const destinationPath = join(destination, entry.name);
    if (entry.isDirectory()) {
      await cpDirectory(sourcePath, destinationPath);
    } else if (entry.isFile()) {
      await copyFile(sourcePath, destinationPath);
    }
  }
}

async function prepareNodeSidecar() {
  const [major, minor, patch] = process.versions.node.split(".").map(Number);
  if (major !== 24 || minor < 22 || (minor === 22 && patch < 1)) {
    fail("Packaging requires Node 24.22.1 or later in the 24.x line. Found " + process.versions.node);
  }

  const hostTriple = getHostTriple();
  const requestedTarget = process.env.TAURI_ENV_TARGET_TRIPLE || hostTriple;
  if (requestedTarget !== hostTriple) {
    fail(
      "Cross-compiling the bundled Node sidecar is not supported by this build script. " +
      "Build on the target OS/architecture or provide a separately verified sidecar.",
    );
  }

  const extension = process.platform === "win32" ? ".exe" : "";
  const filename = "sonne-node-" + requestedTarget + extension;
  const destination = join(sidecarDirectory, filename);
  const temporary = destination + ".tmp";

  await mkdir(sidecarDirectory, { recursive: true });
  const sourceInfo = await stat(process.execPath);
  if (!sourceInfo.isFile() || sourceInfo.size < 10 * 1024 * 1024) {
    fail("The current Node executable does not look like a valid Node runtime.");
  }

  await rm(temporary, { force: true });
  await copyFile(process.execPath, temporary);
  if (process.platform !== "win32") {
    await chmod(temporary, 0o755);
  }

  const copied = await stat(temporary);
  if (copied.size !== sourceInfo.size) {
    await rm(temporary, { force: true });
    fail("Copied Node sidecar size does not match the source executable.");
  }

  const sourceHash = sha256(await readFile(process.execPath));
  const copiedHash = sha256(await readFile(temporary));
  if (sourceHash !== copiedHash) {
    await rm(temporary, { force: true });
    fail("Copied Node sidecar SHA-256 does not match the source executable.");
  }

  await rm(destination, { force: true });
  await import("node:fs/promises").then(({ rename }) => rename(temporary, destination));

  const version = run(destination, ["--version"], repositoryRoot);
  if (version !== "v" + process.versions.node) {
    fail("Bundled Node sidecar version verification failed.");
  }

  process.stdout.write(
    "Prepared Node sidecar " + filename + " (" + version + ", " +
    copied.size + " bytes, sha256 " + copiedHash + ")\n",
  );
}

async function main() {
  // Install development dependencies so TypeScript can compile the runtime.
  run("npm", ["ci", "--no-audit", "--no-fund"], runtimeRoot);
  run("npm", ["run", "build"], runtimeRoot);

  await createProductionRuntimeBundle();
  await prepareNodeSidecar();

  const manifest = {
    schemaVersion: 1,
    targetTriple: getHostTriple(),
    nodeVersion: process.versions.node,
    runtimeVersion: JSON.parse(
      await readFile(join(runtimeBundle, "package.json"), "utf8"),
    ).version,
    generatedAt: new Date().toISOString(),
    productionOnlyBundle: true,
    args: productionBuild ? ["--production"] : [],
  };
  const entrypoint = join(runtimeBundle, "dist", "index.js");
  const productionNodeModules = join(runtimeBundle, "node_modules");
  if (!(await stat(entrypoint).catch(() => null))?.isFile()) {
    fail("Packaged Agent Runtime entrypoint is missing: " + entrypoint);
  }
  if (!(await stat(productionNodeModules).catch(() => null))?.isDirectory()) {
    fail("Packaged production node_modules directory is missing.");
  }

  await writeFile(
    join(runtimeBundle, "bundle-manifest.json"),
    JSON.stringify(manifest, null, 2) + "\n",
    "utf8",
  );

  process.stdout.write(
    "Prepared isolated production Agent Runtime bundle at " + runtimeBundle + "\n",
  );
}

await main();
