# node-install

公式 tarball から Node.js ランタイム（`/usr/local`）を install / 更新する。

## ファイル

- `insall.sh`:  pins 済み version を install。公式 `SHASUMS256.txt` の SHA256 を検証してから `sudo tar` で `/usr/local` へ展開。`SUDO_PASSWORD` が設定されていれば非対話 `sudo -S`、なければ対話 `sudo`。
- `node-security.mjs`: セキュリティリリースの検知・更新（auto）。
- `test-node-security.mjs`: `node-security.mjs` のテスト（`node --test test-node-security.mjs`）。

## セキュリティリリース検知（GitHub Actions）

GitHub Actions workflow `.github/workflows/node-security-check.yml` が毎日（09:30 JST）実行される。`workflow_dispatch` で手動実行も可能（テスト用に `pinned-version` override input あり）。

- 判定基準: 公式 `https://nodejs.org/dist/index.json`。`insall.sh` の pinned version と同ラインの最新 stable を比較する。
- `security-update-available` → bump PR を作成（branch `node-security/bump-v<target>`）: `insall.sh` の `nodejs_version` / `nodejs_checksum` を target に更新。同一 target の bump PR が open なら重複作成しない（冪等）。target が変わったら古い bump PR を superseded として close。
- `up-to-date` / `newer-non-security` → open な bump PR があり pinned が target 以上なら自動 close（適用済み扱い）。
- `line-not-found`（EOL の可能性）→ log のみ（bump 先なし・human judgment 要）。
- 検知エンジンは `node-security.mjs plan`（workflow が `--installed-version` に insall.sh の pinned を渡す）。ローカルでも `node node-security.mjs plan` で直接実行可能。
- exit code: 0 = 検知完了（no action 含む）、2 = 実行エラー（workflow step が fail して可視化）。

## install（手動）

1. bump PR を review + merge（`insall.sh` の `nodejs_version` / `nodejs_checksum` が target に更新される）
2. `bash insall.sh` を実行（公式 SHASUMS256.txt 検証 + 対話 sudo install）

## 无人更新（auto mode・オプション）

`node-security.mjs auto` は无人 install もできるが、sudo 境界が必要:

1. `~/.hermes/secrets/node-install-sudo.env` に `SUDO_PASSWORD=*** を置く（shim `node-security-auto.sh` が source する）。
2. 実行ユーザーの NOPASSWD sudoers rule（script が `sudo -n` を試す）。

更新時: `insall.sh` の version + checksum を一緒に bump → install → 実 binary を read-back 検証 → master へ commit + push。install 失敗時は `insall.sh` を復元。境界なし・dirty repo・diverged HEAD・linux-x64 以外は fail-closed（報告のみ・変更なし）。exit code: 0 = 成功または no action、1 = fail-closed、2 = エラー。