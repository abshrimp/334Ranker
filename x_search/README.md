# x-search

Playwright で X (Twitter) の検索ページを開き、SearchTimeline のレスポンスを取得して
指定形式の JSON 配列を返すモジュール。

## セットアップ

```bash
python -m venv .venv
source .venv/bin/activate
pip install -e .
playwright install chromium
```

Python 3.10 以上が必要です。コマンドはルート（`x_search/`）で実行してください。
Windows PowerShell では仮想環境の有効化に `.\.venv\Scripts\Activate.ps1` を使用します。

## x_session.json の作り方

X にログイン済みの Playwright の storage state を `x_session.json` として保存します。
以下のいずれかの方法を使用してください。

### 方法1: Playwright で手動ログイン

```bash
python -m scripts.save_login --output x_session.json
```

1. ブラウザが開くので、自分の X アカウントに手動でログインします。
2. タイムラインが表示されたら、コマンドを実行したターミナルで Enter を押します。
3. `x_session.json` が保存され、ブラウザが閉じます。

`--output` で保存先を変更できます（デフォルト: `x_session.json`）。`--timeout` はログイン画面の読み込みタイムアウト（ms、既定値 60000）です。

### 方法2: 自分の専用 Chrome のセッションを保存

1. 専用プロファイルを使用して Chrome をデバッグポート付きで起動します（macOS の例）。

   ```bash
   /Applications/Google\ Chrome.app/Contents/MacOS/Google\ Chrome \
     --remote-debugging-port=9222 \
     --user-data-dir="$HOME/chrome-x-profile"
   ```

2. 起動した Chrome で自分の X アカウントにログインします。
3. 別のターミナルで、`x_search/` から以下を実行します。

   ```bash
   python -m scripts.extract_cookies --output x_session.json
   ```

| オプション | 説明 | デフォルト |
| --- | --- | --- |
| `--cdp` | Chrome の CDP 接続先 | `http://127.0.0.1:9222` |
| `--output` | storage state の保存先 | `x_session.json` |
| `--extend-days` | セッション Cookie に設定する保存上の有効日数。0 は変更しない | `0` |
| `--timeout` | CDP 接続タイムアウト（ms） | `10000` |

CDP 接続はループバックアドレスのみ許可します。保存後も Chrome は閉じません。
この方法で保存するのは X の Cookie のみで、ローカルストレージなどは含まれません。
`--extend-days` は保存する Cookie の期限を設定するものであり、X 側の認証セッションの有効期限を延長できるとは限りません。

### その他: Playwright codegen を使う方法

```bash
playwright codegen --save-storage=x_session.json https://x.com/
```

自分の X アカウントにログインし、ログイン完了後にブラウザを閉じてください。

### セッションファイルの管理

- `x_session.json` はログイン認証情報を含むため、他人に渡したり Git にコミットしたりしないでください。
- 自分が管理するブラウザ・アカウントでのみ使用し、Chrome のデバッグポートを外部に公開しないでください。作業後はデバッグ用 Chrome を終了してください。
- セッションが失効した場合は再ログインしてファイルを作り直してください。
- このリポジトリにはセッションファイルを含めていません。

## CLI での使い方

次の例では、指定した時間範囲で `334` を含む投稿を検索し、リポストを除外する検索クエリを使用します。

```bash
python -m scripts.collect \
  --query '"334" since_time:1796582040 until_time:1796582100 -filter:retweets' \
  --session x_session.json \
  --headless \
  --max-scroll 20 \
  --output 334_all_tweets.json
```

`pip install -e .` の実行後は、`python -m scripts.collect` の代わりに `x-search` コマンドも使用できます。
検索条件と時間範囲（UNIX 秒）は目的に応じて変更してください。

### CLI オプション

| オプション | 説明 | デフォルト |
| --- | --- | --- |
| `--query` | X の検索クエリ | 必須 |
| `--session` | Playwright の storage state のパス | `x_session.json` |
| `--headless` | ブラウザを非表示で起動 | 未指定時は表示 |
| `--max-scroll` | スクロール回数 | `10` |
| `--scroll-wait` | スクロールごとの待機時間（ms） | `2500` |
| `--scroll-px` | 1 回のスクロール量（px） | `3000` |
| `--output` | JSON の出力先。`-` は標準出力 | `-` |
| `--max-retries` | 一時的障害発生時の追加試行回数 | `2` |
| `--retry-base` | 初回リトライの基準待機時間（秒） | `2` |
| `--retry-max` | リトライ待機時間の上限（秒） | `15` |
| `--timeout` | ブラウザ操作タイムアウト（ms） | `60000` |
| `--response-timeout` | 検索レスポンスの JSON 読み込みタイムアウト（ms） | `15000` |
| `--initial-wait` | 初回ページ読み込み後の待機（ms） | `5000` |
| `--verbose` | スクロール進捗などのデバッグログを stderr に表示 | 未指定時は無効 |
| `--screenshot-dir` | 検索画面の診断 PNG 保存先（個人情報の一部をマスク） | 未指定時は保存なし |
| `--start-at-ms` | UNIX ミリ秒で検索開始時刻を指定。ホーム画面でログインを確認して待機 | 未指定時は即時検索 |
| `--ranker` | 334Ranker 連携用の NDJSON を標準出力に出力 | 未指定時は無効 |

```bash
python -m scripts.collect --help
```

## Python モジュールとしての使い方

```python
import asyncio
from x_search import CollectorConfig, collect

config = CollectorConfig(
    query='"334" since_time:1796582040 until_time:1796582100 -filter:retweets',
    session_path="x_session.json",
    headless=True,
    max_scroll=20,
)
tweets = asyncio.run(collect(config))
print(len(tweets))
```

`collect()` は非同期関数で、投稿 ID (`id_str`) で重複を除いた辞書のリストを返します。
`CollectorConfig` では CLI の設定に加え、`timeout_ms`（60000）、`initial_wait_ms`（5000）、
`endpoint_keyword`（`SearchTimeline`）、`extra_context_args`（追加のブラウザコンテキスト設定）を指定できます。
Python API の `headless` のデフォルトは `True` です（CLI のデフォルトとは異なります）。

## エラーハンドリングとリトライ

| 状況 | 動作 |
| --- | --- |
| タイムアウト・一時的通信障害・HTTP 408 / 500 / 502 / 503 / 504・正常応答なし | 収集全体を再試行 |
| HTTP 401・ログイン画面への遷移・認証 Cookie の欠落や期限切れ | 停止し、再ログインが必要 |
| HTTP 403 / 429・その他の HTTP エラー・JSON 形式不正・API エラー | 停止（自動再試行なし） |

再試行には上限付き指数バックオフ（ランダムな揺らぎ付き）を使用します。既定は初回 + 最大2回です。

### 結果・セッションの保存

- 受信済みの非同期レスポンス処理を完了してから結果を返します。失敗時は進行中の処理をキャンセルし、ブラウザを閉じます。
- 失敗した試行の途中結果は破棄し、成功した試行の結果のみを返します。正常な応答があり、抽出可能な投稿が0件の場合は `[]` を返しますが、検索結果の完全性は保証しません。
- JSON ファイルは同じディレクトリ内の一時ファイルに書き込み、成功時に置換します。失敗時に既存の出力ファイルを上書きしません。標準出力には JSON のみ、ログやエラーは標準エラー出力に出力します。
- ログイン保存・Cookie 保存でも形式と認証 Cookie の期限を確認し、保存に失敗した場合は既存のファイルを維持します。Cookie があってもサーバー側の認証が有効とは限りません。ログイン操作自体は自動再試行しません。
- CLI の終了コード：`0` 成功、`1` 処理失敗、`2` 引数不正、`130` 中断。

```bash
python -m scripts.collect --query '"334"' --headless \
  --max-retries 2 --retry-base 2 --retry-max 15 \
  --output 334_all_tweets.json --verbose
```

Python API では `max_retries`, `retry_base_sec`, `retry_max_sec`, `response_timeout_ms` を `CollectorConfig` に指定できます。処理エラーは `x_search.errors.CollectionError` とその派生例外（`SessionError`, `AccessError`, `TransientError`, `ResponseError`）で扱えます。

## 出力形式

通常の CLI は UTF-8 の JSON 配列を出力します。各要素には以下の項目が含まれます。

- 投稿情報: `id_str`, `full_text`, `conversation_id_str`, `display_text_range`, `is_quote_status`, `user_id_str`, `retweeted`（リポスト判定）
- 反応数: `favorite_count`, `retweet_count`, `reply_count`, `quote_count`, `bookmark_count`, `views_count`
- メンション: `user_mentions`（`screen_name`, `name`, `id_str`, `indices`）
- 投稿者情報: `user`（`name`, `screen_name`, `avatar_image_url`, `protected`, `profile_bio_description`, `followers`, `following`, `media_tweets`, `tweets`）

レスポンスに存在しない項目は通常 `null` になります。メンションが存在しない場合は空配列になります。

### レスポンス例（収集後の JSON）

以下は架空のデータです。実在の投稿やアカウントとは無関係です。

CLI は1件でも JSON 配列を返します。投稿 ID と `views_count` は文字列です。画像 URL は例示専用の `.invalid` ドメインを使用しています。

```json
[
  {
    "id_str": "1000000000000000001",
    "full_text": "334",
    "retweeted": false,
    "conversation_id_str": "1000000000000000001",
    "display_text_range": [0, 3],
    "is_quote_status": false,
    "user_id_str": "1000000000000000002",
    "favorite_count": 3,
    "retweet_count": 1,
    "reply_count": 2,
    "quote_count": 1,
    "bookmark_count": 4,
    "views_count": "120",
    "user_mentions": [],
    "user": {
      "name": "サンプルユーザー",
      "screen_name": "example_user",
      "avatar_image_url": "https://example.invalid/avatar.png",
      "protected": false,
      "profile_bio_description": "これは架空のプロフィールです。",
      "followers": 100,
      "following": 50,
      "media_tweets": 10,
      "tweets": 300
    }
  }
]
```

## 334Ranker との連携

本体の `src/x-search.mjs` は CLI を `--ranker` 付きで起動し、NDJSON（1行に1つの JSON オブジェクト）を受け取ります。

| フィールド | 内容 |
| --- | --- |
| `type` | `progress` / `final`（検索データ） |
| `tweets` | 取得済み投稿 |
| `pages` | 処理した検索応答数 |
| `exhausted` | 検索終了の確認状態 |

別途 `type: status` のイベントで起動・ログイン確認・待機・試行・スクロール・再試行・エラー種別を通知します。
`--start-at-ms` 指定時は同じブラウザでログイン済みのホーム画面を確認し、予定時刻まで待機して検索します。認証情報や生のレスポンスはログに出力しません。

途中経過は未完了扱いです。最後のイベントとプロセスの正常終了の両方を確認して結果を確定します。

通常の CLI / Python API は検索終了が未確認でも取得済み投稿を返す場合があります。
334Ranker は検索終了が未確認ならランキングを公開しません。

設定・運用方法は [本体の README](../README.md) を参照してください。

## ディレクトリ構成

```text
x_search/
├── pyproject.toml
├── README.md
├── .gitignore
├── x_search/
│   ├── __init__.py
│   ├── config.py
│   ├── parser.py
│   ├── collector.py
│   ├── errors.py
│   └── storage.py
├── scripts/
│   ├── __init__.py
│   ├── collect.py
│   ├── save_login.py
│   └── extract_cookies.py
└── tests/
    ├── test_parser.py
    ├── test_pagination.py
    └── test_robustness.py
```

- `x_search/config.py`: 収集設定のデータクラス
- `x_search/parser.py`: SearchTimeline の JSON から投稿情報を抽出
- `x_search/collector.py`: ブラウザの起動、レスポンスの取得、スクロール、重複排除
- `x_search/errors.py`: エラー種別の定義
- `x_search/storage.py`: セッションの検証、安全な JSON 保存
- `scripts/collect.py`: CLI の引数処理と JSON 出力
- `scripts/save_login.py`: 手動ログイン後の storage state 保存
- `scripts/extract_cookies.py`: CDP 経由で専用 Chrome の X Cookie を storage state 形式で保存
- `tests/test_parser.py`: パーサーの基本動作のテスト
- `tests/test_pagination.py`: 検索終了判定・リポスト判定のテスト
- `tests/test_robustness.py`: エラー判定、リトライ、セッション検証、JSON 保存のテスト

## テスト

```bash
python -m pip install pytest
python -m pytest -q
```

ユニットテストでは X のログインセッションやネットワーク接続は不要です。

## 注意事項

- Cloudflare の検証画面は `cf-mitigated: challenge` で識別し、通常の HTTP エラーとは区別して停止します。診断 PNG が有効な場合のみ15秒間の追加観察を行います。

- X の検索結果や内部レスポンスの仕様変更、ログイン状態などによって収集できない場合があります。
- スクロール回数は取得件数や全投稿の取得を保証するものではありません。
- 現在の実装は投稿の時刻を出力せず、順位付けも行いません。検索結果の収集部分のみを実装しています。
- X の利用規約、アクセス制限およびプライバシーに配慮して使用してください。
- `.gitignore` ではセッションファイルと `*.json` を除外しています。
