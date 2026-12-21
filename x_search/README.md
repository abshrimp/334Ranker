# x-search

X の検索画面から SearchTimeline のレスポンスを取得し、JSON に変換する Python モジュールです。Google Chrome の直接起動（CDP）と Patchright のセッション方式に対応します。

Python 3.10 以上が必要です。以下は x_search/ 内で実行します。

## Chrome 直接起動（CDP）

```bash
python3 -m venv .venv
source .venv/bin/activate
pip install -e '.[cdp]'
```

Google Chrome を用意し、専用プロファイルで手動ログインします（Linux の例）。

```bash
google-chrome --user-data-dir="$HOME/.334ranker-chrome" https://x.com/login
```

ログイン後に Chrome を正常終了し、検索します。

```bash
xvfb-run -a python -m scripts.collect \
  --chrome-profile "$HOME/.334ranker-chrome" \
  --query '"334"' --max-scroll 20 --output tweets.json
```

ディスプレイがある環境では xvfb-run は不要です。CDP 方式は headed 固定で、Playwright / Patchright を実行時に使いません。Chrome 自身がログイン状態を管理するため、セッション JSON は不要です。SSH での運用は [SSH 検索](../docs/ssh-search.md) を参照してください。

## セッション方式（Patchright）

```bash
python3 -m venv .venv
source .venv/bin/activate
pip install -e . playwright
python -m playwright install chromium
python -m patchright install chrome
python -m scripts.save_login --output x_session.json
```

ブラウザで手動ログインし、ターミナルで Enter を押すとセッションを保存します。

既存の専用 Chrome から保存する場合は、ループバックの CDP に接続して python -m scripts.extract_cookies `--output` `x_session.json` を実行します（既定の接続先 http://127.0.0.1:9222）。自分のブラウザ・アカウントのみを使用してください。

```bash
python -m scripts.collect \
  --query '"334"' --session x_session.json \
  --headless --max-scroll 20 --output tweets.json
```

セッション失効時は手動で再ログインしてください。認証ファイル、プロファイル、CDP ポートを公開しないでください。

### 永続プロファイル（Linux / macOS）

`--profile-dir ../.x-search-profiles/live` を指定すると、試行終了後も専用の
Patchright プロファイルを保持します。テストでは別のディレクトリを指定してください。
有効期限内の X ログイン Cookie が存在すれば JSON の読み込み・注入を省略します
（サーバー側の有効性は保証できません）。Cookie がない場合はセッション JSON を読み込みます。
再ログインして JSON を更新した場合は `--force-storage-state` で各試行に再注入してください。
Cookie と JSON 内の localStorage キーを更新します。既存の全ブラウザデータは削除しません。
排他ロックはタイムアウトで一時エラーとなり、既存のリトライ制御に従います。
未指定の場合は従来どおり、一時プロファイルを使用します。
両バックエンド共通の jitter はサーバー負荷分散のための追加待機であり、検知回避や操作偽装の目的ではありません。
X の非 API 自動化に関するルールは変わらず、凍結回避を保証するものではありません。

## CLI

python -m scripts.collect または x-search コマンドを使用します。全オプションは `--help` で確認できます。

| オプション | 既定値 | 内容 |
| --- | --- | --- |
| `--query` | 必須 | X の検索条件 |
| `--session` | `x_session.json` | セッション方式 |
| `--profile-dir` | 未指定 | Patchright 専用永続プロファイル |
| `--profile-lock-timeout` | 30 | 排他ロック待機（秒、0〜3600） |
| `--force-storage-state` | false | セッション JSON を再注入 |
| `--initial-wait-jitter` / `--scroll-wait-jitter` | 2000 / 1000 | 追加待機の上限（ms、0〜60000） |
| `--scroll-px-jitter` | 150 | スクロール量を減らす最大幅（px、0〜1000。0で固定） |
| `--first-scroll-jitter` | 0 | 初回スクロール前の追加待機上限（ms、0〜60000） |
| `--scroll-batch-size` | 10 | バッチ休止の間隔（回、1〜200） |
| `--scroll-batch-pause` | 0 | バッチ間の固定追加休止（ms、0〜60000） |
| `--verify-home-before-search` | false | 予定のないローカル検索前にログイン確認（CDPは常時確認） |
| `--chrome-profile` | 未指定 | CDP 専用プロファイル |
| `--chrome-binary` | google-chrome | Chrome 実行ファイル |
| `--headless` | false | セッション方式のみ |
| `--max-scroll` | 100 | スクロール安全上限（最終検索の終端未確認なら失敗） |
| `--scroll-wait` / `--scroll-px` | 2500 / 3000 | 待機 ms / スクロール px |
| `--initial-wait` | 5000 | 初回待機 ms |
| `--timeout` / `--response-timeout` | 60000 / 15000 | タイムアウト ms |
| `--max-retries` | 2 | 追加試行回数 |
| `--retry-base` / `--retry-max` | 2 / 15 | 再試行間隔（秒） |
| `--start-at-ms` | 未指定 | 本検索開始時刻（UNIX ms） |
| `--early-at-ms` | 未指定 | 速報開始時刻（UNIX ms、CDPのみ、本検索直前までスクロール） |
| `--output` | - | JSON 出力先 |
| `--ranker` | false | NDJSON 連携モード |
| `--verbose` | false | 詳細ログ |
| `--screenshot-dir` | 未指定 | 診断 PNG（セッション方式のみ） |

## Python API

```python
import asyncio
from x_search import CollectorConfig, collect

tweets = asyncio.run(collect(CollectorConfig(
    query='"334"',
    session_path="x_session.json",
    headless=True,
)))
```

collect はセッション方式の非同期 API です。CDP は x_search.cdp_collector.collect_cdp を使用します。

## 出力と連携

通常は UTF-8 の JSON 配列を返します。主な項目は id_str、full_text、user_id_str、retweeted、user（名前・ユーザー名・アバター等）、反応数、メンション情報です。時刻判定・順位付けは本体が行います。

`--ranker` は NDJSON を返します。

| type | 内容 |
| --- | --- |
| status | 起動・時刻・進捗・エラー |
| early | 速報投稿と応答数 |
| progress | 途中の投稿・応答数 |
| final | 最終投稿・応答数・exhausted（検索終了確認） |

本体は final と正常終了の両方を確認し、検索完了が確認できなければ公開しません。通常 CLI の成功は検索の完全性を保証しません。標準出力はデータ専用、ログは標準エラー出力です。

## エラー処理

| 状況 | 動作 |
| --- | --- |
| Chrome / CDP 起動障害 | 上限付き再試行 |
| セッション方式の一時的通信障害 | 上限付き再試行 |
| 認証失敗・アクセス拒否・レート制限・検証画面 | 停止 |
| JSON / API 応答異常 | 停止 |
| 終端未確認（3回連続で増加なし・360秒・スクロール上限） | 最終検索は失敗、速報は途中結果を保持 |

CDP の再試行は検索開始前の起動処理に限定します。検索失敗時は部分結果を最終結果として扱いません。JSON ファイルは正常時のみ置換し、終了コードは 0（成功）、1（失敗）、2（引数不正）、130（中断）です。

X の利用規約・アクセス制限・プライバシーに従って使用してください。仕様変更、検索インデックスの反映遅延、取得上限により全投稿を取得できない場合があります。

## テスト

```bash
pip install pytest
python -m pytest -q
```

ユニットテストにログインセッションは不要です。全体の設定・運用は [334Ranker README](../README.md) を参照してください。
