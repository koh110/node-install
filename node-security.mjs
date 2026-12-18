#!/usr/bin/env node
// node-install のセキュリティリリース検知スクリプト。
//
// 使い方:
//   node node-security.mjs plan  [--installed-version vX.Y.Z]
//
// 判定基準（node-runtime-security skill に従う）:
//   - 公式 https://nodejs.org/dist/index.json を正本とする。
//   - 導入版と同じラインの stable release のうち、導入版より newer に
//     security=true のリリースが 1件以上ある場合のみ更新対象。
//   - 更新先はライン内最新 stable（between の security fix も含む）。
//   - security 以外の newer release は report のみ。
//   - ラインが index に存在しない（EOL 除去など）は line-not-found（human judgment）。
//   - ライン移行（v26→v27 等）は行わない。
//
// workflow（.github/workflows/node-security-check.yml）が plan 結果をもとに
// insall.sh の bump PR を作成する（nodejs_version と nodejs_checksum を一緒に更新）。
// install は手動（`bash insall.sh`）。
//
// exit code: 0 = 検知完了（no action 含む）、2 = 実行エラー（fetch/parse 失敗など）。

import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const NODE_INDEX_URL = "https://nodejs.org/dist/index.json";
const INSTALLED_BINARY = "/usr/local/bin/node";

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

async function runPlan(installedOverride) {
  const installed = installedOverride || readInstalledVersion();
  const index = JSON.parse(await fetchText(NODE_INDEX_URL));
  if (!Array.isArray(index)) throw new Error("index.json が配列ではない");
  const result = detectSecurityUpdate(installed, index);
  return { installed, result, index };
}

const invokedDirectly = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (invokedDirectly) {
  const mode = process.argv[2];
  const versionFlagIndex = process.argv.indexOf("--installed-version");
  const installedOverride = versionFlagIndex >= 0 ? process.argv[versionFlagIndex + 1] : undefined;

  if (mode !== "plan") {
    console.error("usage: node node-security.mjs plan [--installed-version vX.Y.Z]");
    process.exit(2);
  }
  try {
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
    process.exit(0);
  } catch (error) {
    console.error(`error: ${error.message}`);
    process.exit(2);
  }
}