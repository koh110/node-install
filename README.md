# node-install

公式 tarball から Node.js ランタイム（`/usr/local`）を install / 更新する。

## ファイル

- `insall.sh`:  pins 済み version を install。公式 `SHASUMS256.txt` の SHA256 を検証してから `sudo tar` で `/usr/local` へ展開。`SUDO_PASSWORD` が設定されていれば非対話 `sudo -S`、なければ対話 `sudo`。
- `node-security.mjs`: セキュリティリリースの検知・更新（auto）。
- `test-node-security.mjs`: `node-security.mjs` のテスト（`node --test test-node-security.mjs`）。

## セキュリティリリース検知・自動更新

Hermes cron job `node-security-check`（毎日 09:30 JST）が `~/.hermes/scripts/node/node-security-auto.sh` 経由で `node-security.mjs auto` を実行する。

- 判定基準: 公式 `https://nodejs.org/dist/index.json`。
- 導入版と同じラインで `security=true` のリリースが導入版より newer に存在する場合のみ自動更新対象。更新先はライン内最新 stable。
- security 以外の newer release は report のみ（自動では更新しない）。
- fail-closed（報告のみ・変更なし）: ラインが index に無い（EOL 除去の可能性）、linux-x64 以外の arch、repo が dirty、HEAD が origin/master と diverged、sudo 境界なし。
- ライン移行（v26→v27 等）は自動では行わない（human judgment）。
- 更新時: `insall.sh` の version + checksum を一緒に bump → install → 実 binary を read-back 検証 → master へ commit + push。install 失敗時は `insall.sh` を復元。
- exit code: 0 = 成功または no action、1 = fail-closed（human judgment 要）、2 = 実行エラー。

### sudo 境界（无人更新には必須）

`/usr/local/bin` が root 所有のため、无人 install には次のいずれかが必要:

1. `~/.hermes/secrets/node-install-sudo.env` に `SUDO_PASSWORD=*** を置く（shim が source する）。
2. 実行ユーザーの NOPASSWD sudoers rule（script が `sudo -n` を試す）。

どちらもない場合は検知・報告は通常どおり動作し、install のみ fail-closed で報告される。

### 手動操作

```bash
node node-security.mjs plan            # 検知・報告（read-only）
node node-security.mjs auto --dry-run  # 更新計画（実行しない）
bash insall.sh                         # 手動 install（対話 sudo）
```