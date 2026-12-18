#!/usr/bin/env node
// node-install のセキュリティリリース検知・更新スクリプト。
//
// 使い方:
//   node node-security.mjs plan  [--installed-version vX.Y.Z]
//   node node-security.mjs auto  [--dry-run] [--installed-version vX.Y.Z]
//
// 判定基準（node-runtime-security skill に従う）:
//   - 公式 https://nodejs.org/dist/index.json を正本とする。
//   - 導入版と同じラインの stable release のうち、導入版より newer に
//     security=true のリリースが 1件以上ある場合のみ自動更新対象。
//   - 更新先はライン内最新 stable（between の security fix も含む）。
//   - security 以外の newer release は report のみ（自動では更新しない）。
//   - ラインが index に存在しない（EOL 除去など）は fail-closed で human judgment。
//   - ライン移行（v26→v27 等）は自動では行わない。
//
// 更新時の不変条件:
//   - insall.sh の nodejs_version と nodejs_checksum を一緒に更新する。
//   - OS/arch が linux-x64 以外なら fail-closed。
//   - sudo 境界（SUDO_PASSWORD env または NOPASSWD）が無い場合は変更前に停止。
//   - install 後は /usr/local/bin/node の実 binary を read-back で検証。
//   - install 失敗時は insall.sh を git から復元し、repo を変更なしに戻す。
//
// exit code: 0 = 成功または no action、1 = fail-closed（human judgment 要）、
//            2 = 実行エラー（fetch/parse 失敗など）。

import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { readFileSync, writeFileSync } from "node:fs";

const NODE_INDEX_URL = "https://nodejs.org/dist/index.json";
const INSTALLED_BINARY = "/usr/local/bin/node";
const REPO_DIR = dirname(fileURLToPath(import.meta.url));

export function isStable(version) {
  return /^v\d+\.\d+\.\d+$/.test(version);
}

export function lineOf(version) {
  const match = /^v\d+/.exec(version);
  return match ? match[0] : null;
}

export function compareStableVersions(a, b) {
  const pa = a.replace(/^v/, "").split(".").map(Number);
  const pb = b.replace(/^v/, "").split(".").map(Number);
  for (let i = 0; i < 3; i += 1) {
    if (pa[i] !== pb[i]) return pa[i] - pb[i];
  }
  return 0;
}

export function detectSecurityUpdate(installedVersion, entries) {
  const line = lineOf(installedVersion);
  if (!line) return { status: "invalid-installed-version", installed: installedVersion };
  const lineStable = entries.filter(
    (entry) => isStable(entry.version) && lineOf(entry.version) === line,
  );
  if (lineStable.length === 0) {
    return { status: "line-not-found", line, installed: installedVersion };
  }
  let latestInLine = lineStable[0];
  for (const entry of lineStable) {
    if (compareStableVersions(entry.version, latestInLine.version) > 0) latestInLine = entry;
  }
  if (compareStableVersions(latestInLine.version, installedVersion) <= 0) {
    return {
      status: "up-to-date",
      line,
      installed: installedVersion,
      latestInLine: latestInLine.version,
      lts: latestInLine.lts,
    };
  }
  const newer = lineStable.filter(
    (entry) => compareStableVersions(entry.version, installedVersion) > 0,
  );
  const securityNewer = newer.filter((entry) => entry.security === true);
  const newestLineEntry = entries.find(
    (entry) => isStable(entry.version) && lineOf(entry.version) !== line,
  );
  const base = {
    line,
    installed: installedVersion,
    target: latestInLine.version,
    newerCount: newer.length,
  };
  if (securityNewer.length > 0) {
    return {
      ...base,
      status: "security-update-available",
      securityReleases: securityNewer
        .map((entry) => entry.version)
        .sort(compareStableVersions),
      targetHasLinuxX64: (latestInLine.files || []).includes("linux-x64"),
    };
  }
  return { ...base, status: "newer-non-security" };
}

export function parseShasumsForFile(text, filename) {
  for (const line of text.split("\n")) {
    const match = line.trim().match(/^([0-9a-f]{64})\s+(\S+)$/);
    if (match && match[2] === filename) return match[1];
  }
  return null;
}

async function fetchText(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(60_000) });
  if (!response.ok) throw new Error(`fetch ${url} -> HTTP ${response.status}`);
  return response.text();
}

async function targetChecksum(target) {
  const shasumsText = await fetchText(`https://nodejs.org/dist/${target}/SHASUMS256.txt`);
  const tarballName = `node-${target}-linux-x64.tar.gz`;
  return { tarballName, checksum: parseShasumsForFile(shasumsText, tarballName) };
}

function readInstalledVersion() {
  const output = execFileSync(INSTALLED_BINARY, ["--version"], { encoding: "utf8" }).trim();
  if (!isStable(output)) throw new Error(`installed binary version が stable ではない: ${output}`);
  return output;
}

function git(args) {
  return execFileSync("git", args, { cwd: REPO_DIR, encoding: "utf8" }).trim();
}

function report(result, extraLines = []) {
  const lines = [
    `installed=${result.installed ?? "?"}`,
    `line=${result.line ?? "?"}`,
    `status=${result.status}`,
  ];
  if (result.latestInLine) lines.push(`latest-in-line=${result.latestInLine}`);
  if (result.target) lines.push(`target=${result.target}`);
  if (result.securityReleases) lines.push(`security-releases-newer=${result.securityReleases.join(", ")}`);
  if (result.lts !== undefined) lines.push(`lts=${result.lts}`);
  lines.push(...extraLines);
  return lines.join("\n");
}

function sudoBoundary() {
  if (process.env.SUDO_PASSWORD) return { mode: "sudo-password", ok: true };
  try {
    execFileSync("sudo", ["-n", "true"], { encoding: "utf8", stdio: ["ignore", "ignore", "pipe"] });
    return { mode: "sudo-nopasswd", ok: true };
  } catch {
    return { mode: "none", ok: false };
  }
}

async function runPlan(installedOverride) {
  const installed = installedOverride || readInstalledVersion();
  const index = JSON.parse(await fetchText(NODE_INDEX_URL));
  if (!Array.isArray(index)) throw new Error("index.json が配列ではない");
  const result = detectSecurityUpdate(installed, index);
  return { installed, result, index };
}

async function runAuto({ dryRun, installedOverride }) {
  const { installed, result, index } = await runPlan(installedOverride);

  if (result.status === "up-to-date") {
    console.log(report(result, ["no action: installed line は最新"]));
    return 0;
  }
  if (result.status === "newer-non-security") {
    console.log(report(result, ["no action: newer release は security 以外のため report のみ"]));
    return 0;
  }
  if (result.status === "line-not-found") {
    console.log(`fail-closed: ライン ${result.line} が公式 index に存在しない（EOL 除去の可能性）。移行は human judgment。\ninstalled=${installed}`);
    return 1;
  }
  if (result.status !== "security-update-available") {
    console.log(`fail-closed: 未対応 status=${result.status}`);
    return 1;
  }
  if (!result.targetHasLinuxX64) {
    console.log(`fail-closed: target ${result.target} に linux-x64 配布物がない`);
    return 1;
  }

  const arch = execFileSync("uname", ["-m"], { encoding: "utf8" }).trim();
  if (arch !== "x86_64") {
    console.log(`fail-closed: arch=${arch} は linux-x64 想定外`);
    return 1;
  }

  const { tarballName, checksum } = await targetChecksum(result.target);
  if (!checksum) {
    console.log(`fail-closed: SHASUMS256.txt に ${tarballName} の checksum がない`);
    return 1;
  }

  const boundary = sudoBoundary();
  const boundaryLine = `sudo-boundary=${boundary.mode}`;
  if (dryRun) {
    console.log(report(result, [
      `tarball=${tarballName}`,
      `checksum=${checksum}`,
      boundaryLine,
      dryRun
        ? "dry-run: insall.sh 更新 + install + read-back + commit/push の予定"
        : "",
    ].filter(Boolean)));
    return boundary.ok ? 0 : 1;
  }

  // repo gate: clean + origin/master との整合
  const porcelain = git(["status", "--porcelain"]);
  if (porcelain) {
    console.log(`fail-closed: repo が dirty（human judgment 要）:\n${porcelain}`);
    return 1;
  }
  try {
    git(["fetch", "origin", "master"]);
  } catch (error) {
    console.log(`fail-closed: git fetch 失敗: ${error.message}`);
    return 1;
  }
  const localHead = git(["rev-parse", "HEAD"]);
  const remoteHead = git(["rev-parse", "origin/master"]);
  if (localHead !== remoteHead) {
    const mergeBase = git(["merge-base", "HEAD", "origin/master"]);
    if (mergeBase === localHead) {
      git(["merge", "--ff-only", "origin/master"]);
    } else {
      console.log(`fail-closed: HEAD と origin/master が diverged（human judgment 要）`);
      return 1;
    }
  }

  if (!boundary.ok) {
    console.log(report(result, [
      `tarball=${tarballName}`,
      `checksum=${checksum}`,
      boundaryLine,
      "fail-closed: sudo 境界がない（SUDO_PASSWORD env または NOPASSWD rule を設定）。repo は変更なし。",
    ]));
    return 1;
  }

  // insall.sh を更新（version + checksum を一緒に）。nodejs_version は v 接頭辞なし形式。
  const insallPath = join(REPO_DIR, "insall.sh");
  const originalInsall = readFileSync(insallPath, "utf8");
  const bareVersion = result.target.replace(/^v/, "");
  const updatedInsall = originalInsall
    .replace(/nodejs_version="[^"]+"/, `nodejs_version="${bareVersion}"`)
    .replace(/nodejs_checksum="[^"]+"/, `nodejs_checksum="${checksum}"`);
  if (updatedInsall === originalInsall) {
    console.log("fail-closed: insall.sh の version/checksum 置換ができない（書式変更？）");
    return 1;
  }
  writeFileSync(insallPath, updatedInsall);

  // install（insall.sh が download + checksum verify + sudo tar を実行）
  try {
    execFileSync("bash", ["insall.sh"], {
      cwd: REPO_DIR,
      encoding: "utf8",
      env: process.env.SUDO_PASSWORD ? process.env : { ...process.env },
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 300_000,
    });
  } catch (error) {
    writeFileSync(insallPath, originalInsall);
    console.log(`fail-closed: install 失敗、insall.sh を復元:\n${error.message}\n${error.stdout || ""}\n${error.stderr || ""}`);
    return 1;
  }

  // read-back: 実 binary
  const readBack = execFileSync(INSTALLED_BINARY, ["--version"], { encoding: "utf8" }).trim();
  if (readBack !== result.target) {
    writeFileSync(insallPath, originalInsall);
    console.log(`fail-closed: read-back mismatch (installed=${readBack} target=${result.target})、insall.sh を復元`);
    return 1;
  }

  // commit + push（repo 慣例: master への直接 commit）
  git(["add", "insall.sh"]);
  git(["commit", "-m", `Node.js ${result.target}にbump (security update)`]);
  git(["push", "origin", "master"]);

  console.log(report(result, [
    `tarball=${tarballName}`,
    `checksum=${checksum}`,
    boundaryLine,
    `read-back=${readBack}`,
    "installed + insall.sh updated, committed and pushed to master",
  ]));
  return 0;
}

const invokedDirectly = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (invokedDirectly) {
  const mode = process.argv[2];
  const dryRun = process.argv.includes("--dry-run");
  const versionFlagIndex = process.argv.indexOf("--installed-version");
  const installedOverride = versionFlagIndex >= 0 ? process.argv[versionFlagIndex + 1] : undefined;

  if (mode !== "plan" && mode !== "auto") {
    console.error("usage: node node-security.mjs <plan|auto> [--dry-run] [--installed-version vX.Y.Z]");
    process.exit(2);
  }
  try {
    let code;
    if (mode === "plan") {
      const { result } = await runPlan(installedOverride);
      const extra = [];
      if (result.status === "security-update-available") {
        const { tarballName, checksum } = await targetChecksum(result.target);
        if (checksum) {
          extra.push(
            `tarball=${tarballName}`,
            `checksum=${checksum}`,
            "install（手動）: insall.sh の nodejs_version/nodejs_checksum を更新してから `bash insall.sh`",
          );
        } else {
          extra.push(`tarball=${tarballName}`, "warn: SHASUMS256.txt に linux-x64 の checksum がない");
        }
      }
      console.log(report(result, extra));
      code = 0;
    } else {
      code = await runAuto({ dryRun, installedOverride });
    }
    process.exit(code);
  } catch (error) {
    console.error(`error: ${error.message}`);
    process.exit(2);
  }
}