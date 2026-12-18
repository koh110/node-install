# node-install

公式 tarball から Node.js ランタイム（`/usr/local`）を install / 更新する。

## ファイル

- `insall.sh`: pins 済み version を install。公式 `SHASUMS256.txt` の SHA256 を検証してから `sudo tar` で `/usr/local` へ展開（対話 sudo）。
- `node-security.mjs`: セキュリティリリースの検知（plan）。
- `test-node-security.mjs`: `node-security.mjs` のテスト（`node --test test-node-security.mjs`）。

## セキュリティリリース検知（GitHub Actions）

GitHub Actions workflow `.github/workflows/node-security-check.yml` が毎日（09:30 JST）実行される。`workflow_dispatch` で手動実行も可能（テスト用に `pinned-version` override input あり）。

- 判定基準: 公式 `https://nodejs.org/dist/index.json`。`insall.sh` の pinned version と同ラインの最新 stable を比較する。
- `security-update-available` → bump PR を作成（branch `node-security/bump-v<target>`）: `insall.sh` の `nodejs_version` / `nodejs_checksum` を target に更新。同一 target の bump PR が open なら重複作成しない（冪等）。target が変わったら古い bump PR を superseded として close。
- `up-to-date` / `newer-non-security` → open な bump PR があり pinned が target 以上なら自動 close（適用済み扱い）。
- `line-not-found`（EOL の可能性）→ log のみ（bump 先なし・human judgment 要）。
- 検知エンジンは `node-security.mjs plan`。基準は `insall.sh` にコミットされている `nodejs_version`（ホストの node binary は参照しない）。workflow は `--pinned-version` に pinned を渡す。ローカルでも `node node-security.mjs plan`（insall.sh を読む）で直接実行可能。
- exit code: 0 = 検知完了（no action 含む）、2 = 実行エラー（workflow step が fail して可視化）。

## install（手動）

1. bump PR を review + merge（`insall.sh` の `nodejs_version` / `nodejs_checksum` が target に更新される）
2. `bash insall.sh` を実行（公式 SHASUMS256.txt 検証 + 対話 sudo install）