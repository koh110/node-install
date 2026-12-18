# node-install

公式 tarball から Node.js ランタイム（`/usr/local`）を install / 更新する。

## ファイル

- `insall.sh`:  pins 済み version を install。公式 `SHASUMS256.txt` の SHA256 を検証してから `sudo tar` で `/usr/local` へ展開。`SUDO_PASSWORD` が設定されていれば非対話 `sudo -S`、なければ対話 `sudo`。
- `node-security.mjs`: セキュリティリリースの検知・更新（auto）。
- `test-node-security.mjs`: `node-security.mjs` のテスト（`node --test test-node-security.mjs`）。

## セキュリティリリース検知

Hermes cron job `node-security-check`（毎日 09:30 JST）が `~/.hermes/scripts/node/node-security-plan.sh` 経由で `node-security.mjs plan` を実行し、結果を Discord に報告する。

- 判定基準: 公式 `https://nodejs.org/dist/index.json`。
- 導入版と同じラインで `security=true` のリリースが導入版より newer に存在する場合、更新先（ライン内最新 stable）と checksum、手動 install 手順を報告する。
- security 以外の newer release は report のみ。
- ラインが index に無い（EOL 除去の可能性）、ライン移行（v26→v27 等）は自動では処理せず、報告して human judgment に委ねる。
- exit code: 0 = 検知完了（no action 含む）、2 = 実行エラー。

## install（手動）

install はユーザー側で手動行う:

```bash
# 検知報告の target version と checksum で insall.sh の
# nodejs_version / nodejs_checksum を更新してから:
bash insall.sh    # 公式 SHASUMS256.txt 検証 + 対話 sudo install
```

## 无人更新（auto mode・オプション）

`node-security.mjs auto` は无人 install もできるが、sudo 境界が必要:

1. `~/.hermes/secrets/node-install-sudo.env` に `SUDO_PASSWORD=*** を置く（shim `node-security-auto.sh` が source する）。
2. 実行ユーザーの NOPASSWD sudoers rule（script が `sudo -n` を試す）。

更新時: `insall.sh` の version + checksum を一緒に bump → install → 実 binary を read-back 検証 → master へ commit + push。install 失敗時は `insall.sh` を復元。境界なし・dirty repo・diverged HEAD・linux-x64 以外は fail-closed（報告のみ・変更なし）。exit code: 0 = 成功または no action、1 = fail-closed、2 = エラー。