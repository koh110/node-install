#!/usr/bin/env node
// node-install のセキュリティリリース検知スクリプト。
//
// 使い方:
//   node node-security.mjs plan  [--pinned-version vX.Y.Z]
//
// 判定基準（node-runtime-security skill に従う）:
//   - 基準は insall.sh にコミットされている nodejs_version（pinned version）。
//     ホストに導入された node binary のバージョンは調べない。
//   - 公式 https://nodejs.org/dist/index.json を正本とする。
//   - pinned version と同じラインの stable release のうち、pinned version より
//     newer に security=true のリリースが 1件以上ある場合のみ更新対象。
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

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const NODE_INDEX_URL = "https://nodejs.org/dist/index.json";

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

export function detectSecurityUpdate(baseVersion, entries) {
  const line = lineOf(baseVersion);
  if (!line) return { status: "invalid-pinned-version", pinned: baseVersion };
  const lineStable = entries.filter(
    (entry) => isStable(entry.version) && lineOf(entry.version) === line,
  );
  if (lineStable.length === 0) {
    return { status: "line-not-found", line, pinned: baseVersion };
  }
  let latestInLine = lineStable[0];
  for (const entry of lineStable) {
    if (compareStableVersions(entry.version, latestInLine.version) > 0) latestInLine = entry;
  }
  if (compareStableVersions(latestInLine.version, baseVersion) <= 0) {
    return {
      status: "up-to-date",
      line,
      pinned: baseVersion,
      latestInLine: latestInLine.version,
      lts: latestInLine.lts,
    };
  }
  const newer = lineStable.filter(
    (entry) => compareStableVersions(entry.version, baseVersion) > 0,
  );
  const securityNewer = newer.filter((entry) => entry.security === true);
  const base = {
    line,
    pinned: baseVersion,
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

// insall.sh にコミットされている pinned version を読む。
// ホストの node binary は参照しない。
function readPinnedVersion() {
  const scriptDir = dirname(fileURLToPath(import.meta.url));
  const insallPath = join(scriptDir, "insall.sh");
  const text = readFileSync(insallPath, "utf8");
  const match = /^nodejs_version="([^"]+)"/m.exec(text);
  if (!match) throw new Error(`insall.sh の nodejs_version を読めない: ${insallPath}`);
  const version = match[1];
  return version.startsWith("v") ? version : `v${version}`;
}

function report(result, extraLines = []) {
  const lines = [
    `pinned=${result.pinned ?? "?"}`,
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

async function runPlan(pinnedOverride) {
  const base = pinnedOverride || readPinnedVersion();
  const index = JSON.parse(await fetchText(NODE_INDEX_URL));
  if (!Array.isArray(index)) throw new Error("index.json が配列ではない");
  const result = detectSecurityUpdate(base, index);
  return { base, result, index };
}

const invokedDirectly = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (invokedDirectly) {
  const mode = process.argv[2];
  const versionFlagIndex = process.argv.indexOf("--pinned-version");
  const pinnedOverride = versionFlagIndex >= 0 ? process.argv[versionFlagIndex + 1] : undefined;

  if (mode !== "plan") {
    console.error("usage: node node-security.mjs plan [--pinned-version vX.Y.Z]");
    process.exit(2);
  }
  try {
    const { result } = await runPlan(pinnedOverride);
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