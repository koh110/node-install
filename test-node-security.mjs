import test from "node:test";
import assert from "node:assert/strict";
import {
  compareStableVersions,
  detectSecurityUpdate,
  isStable,
  lineOf,
  parseShasumsForFile,
} from "./node-security.mjs";

test("isStable は stable のみ true", () => {
  assert.equal(isStable("v26.15.1"), true);
  assert.equal(isStable("v27.0.0-alpha.0.4.0"), false);
  assert.equal(isStable("v26.15.1-rc.1"), false);
});

test("lineOf は major line を返す", () => {
  assert.equal(lineOf("v26.15.1"), "v26");
  assert.equal(lineOf("v24.24.0"), "v24");
});

test("compareStableVersions は patch/ minor/major を正しく比較する", () => {
  assert.ok(compareStableVersions("v26.15.1", "v26.15.0") > 0);
  assert.ok(compareStableVersions("v26.16.0", "v26.15.1") > 0);
  assert.ok(compareStableVersions("v27.0.0", "v26.15.1") > 0);
  assert.equal(compareStableVersions("v26.15.1", "v26.15.1"), 0);
});

const v26Entries = [
  { version: "v26.15.1", security: false, lts: "Lithium", files: ["linux-x64"] },
  { version: "v26.15.0", security: true, lts: "Lithium", files: ["linux-x64"] },
  { version: "v26.14.0", security: false, lts: "Lithium", files: ["linux-x64"] },
  { version: "v26.13.1", security: true, lts: "Lithium", files: ["linux-x64"] },
  { version: "v26.13.0", security: false, lts: "Lithium", files: ["linux-x64"] },
  { version: "v25.9.0", security: false, lts: false, files: ["linux-x64"] },
  { version: "v27.0.0-alpha.0.4.0", security: false, lts: false, files: ["linux-x64"] },
];

test("pinned version がライン最新なら up-to-date", () => {
  const result = detectSecurityUpdate("v26.15.1", v26Entries);
  assert.equal(result.status, "up-to-date");
  assert.equal(result.latestInLine, "v26.15.1");
});

test("security newer がある場合、target はライン内最新（security 以外でも含む）", () => {
  // pinned v26.13.0 の後続に security (v26.13.1, v26.15.0) と non-security (v26.14.0, v26.15.1)
  const result = detectSecurityUpdate("v26.13.0", v26Entries);
  assert.equal(result.status, "security-update-available");
  assert.equal(result.target, "v26.15.1");
  assert.deepEqual(result.securityReleases, ["v26.13.1", "v26.15.0"]);
  assert.equal(result.targetHasLinuxX64, true);
});

test("newer が security 以外のみの場合は report only", () => {
  const entries = [
    { version: "v26.15.1", security: false, lts: "Lithium", files: ["linux-x64"] },
    { version: "v26.15.0", security: false, lts: "Lithium", files: ["linux-x64"] },
  ];
  const result = detectSecurityUpdate("v26.15.0", entries);
  assert.equal(result.status, "newer-non-security");
  assert.equal(result.target, "v26.15.1");
});

test("index にラインがない場合は line-not-found（fail-closed）", () => {
  const result = detectSecurityUpdate("v20.1.0", v26Entries);
  assert.equal(result.status, "line-not-found");
  assert.equal(result.line, "v20");
});

test("target に linux-x64 配布物がない場合を報告する", () => {
  const entries = [
    { version: "v26.15.1", security: false, lts: "Lithium", files: ["linux-arm64"] },
    { version: "v26.15.0", security: true, lts: "Lithium", files: ["linux-x64"] },
    { version: "v26.14.0", security: false, lts: "Lithium", files: ["linux-x64"] },
  ];
  // pinned v26.14.0 の後続に security (v26.15.0) があるが、
  // ライン最新 v26.15.1 は linux-x64 配布物を含まない。
  const result = detectSecurityUpdate("v26.14.0", entries);
  assert.equal(result.status, "security-update-available");
  assert.equal(result.target, "v26.15.1");
  assert.equal(result.targetHasLinuxX64, false);
});

test("parseShasumsForFile は目的のファイルの checksum のみ返す", () => {
  const sha = "a".repeat(64);
  const sha2 = "b".repeat(64);
  const text = [
    `${sha}  node-v26.15.1-linux-x64.tar.gz`,
    `${sha2}  node-v26.15.1-linux-arm64.tar.gz`,
    `${"c".repeat(64)}  SHASUMS256.txt.sig`,
  ].join("\n");
  assert.equal(parseShasumsForFile(text, "node-v26.15.1-linux-x64.tar.gz"), sha);
  assert.equal(parseShasumsForFile(text, "node-v26.15.1-win-x64.zip"), null);
});