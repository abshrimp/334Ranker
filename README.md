<h1 align="center">334Ranker</h1>

<p align="center">毎日 3:34 の「334」を、ミリ秒単位でランキング。</p>

<p align="center">
  <img alt="Version 0.1.0" src="https://img.shields.io/badge/version-0.1.0-blue">
  <a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-green"></a>
  <a href="https://github.com/abshrimp/334Ranker/actions/workflows/collect.yml"><img alt="Collect 334" src="https://github.com/abshrimp/334Ranker/actions/workflows/collect.yml/badge.svg"></a>
</p>

<p align="center">
  <a href="#セットアップ">セットアップ</a> ·
  <a href="#定期実行">定期実行</a> ·
  <a href="#設定">設定</a> ·
  <a href="#開発">開発</a>
</p>

## 概要

334Ranker は、X（Twitter）に投稿された「334」を自動集計し、03:34:00（JST）からの経過時間で順位を決定するシステムです（既定設定）。

GitHub Actions で検索から集計、画像生成、投稿、結果保存までを自動化します。

- Python / Playwright の [`x_search`](x_search/README.md) による最新順検索
- Snowflake ID によるミリ秒単位の時刻判定
- 上位30位と、該当者がいる場合は0.334秒・334位を掲載したランキング画像（同順位を含む）
- 観測開始通知、優勝者とランキング画像の自動投稿
- Cloudflare D1 / R2 による結果保存
- 外部スケジューラー、テスト実行、障害時の復旧に対応

### 実行スケジュール

以下は既定設定（日本標準時・`Asia/Tokyo`）での時刻です。

| 時刻 | 処理 |
| --- | --- |
| 03:00 | GitHub Actions の起動予定 |
| 03:32 | 観測開始通知（既定） |
| 03:33:01 | Chromium 起動・ログイン状態確認（既定） |
| 03:34:00.000–03:34:59.999 | 集計対象 |
| 03:35:01 | 準備済みブラウザで検索開始予定 |
| 検索完了後 | 順位確定、優勝者引用と画像生成を並行実行、画像投稿、結果保存 |

- 本文が `334` と完全一致する投稿のみを対象とし、リポストは除外します。
- 同一ユーザーの最後の有効投稿を採用します。
- 同じ経過時間には同順位を割り当てます（例：1、1、3位）。
- 検索開始側に余裕を設けますが、基準時刻より前の投稿は集計しません。

## セットアップ

### 1. 保存先の準備

Cloudflare Workers、D1、R2 を利用します。Node.js 22.13 以上と Cloudflare アカウント（R2 を有効化済み）が必要です。初回はリポジトリを取得し、以下を実行します。

```bash
git clone https://github.com/abshrimp/334Ranker.git
cd 334Ranker/worker
npx --yes wrangler@4 login
npx --yes wrangler@4 d1 create 334-results
npx --yes wrangler@4 r2 bucket create 334-results
```

`worker/wrangler.jsonc` の `database_id` を作成した D1 の ID に設定します。既存のリソースがある場合は再作成せず、その ID と名前を指定してください。

```bash
npx --yes wrangler@4 d1 migrations apply 334-results --remote
npx --yes wrangler@4 deploy
npx --yes wrangler@4 secret put RESULT_SERVER_TOKEN
```

受信トークンは `openssl rand -hex 32` などで生成し、Worker と GitHub Actions の `RESULT_SERVER_TOKEN` に同じ値を設定します。

既存環境では D1・R2 を再作成せず、マイグレーションとデプロイのみを行います。

### 2. GitHub Actions の設定

リポジトリの **Settings → Secrets and variables → Actions** を開きます。

| Secret | 用途 |
| --- | --- |
| `X_SEARCH_SESSION_JSON` | Playwright のログイン済み storage state JSON（local 検索時のみ必須） |
| `BUFFER_API_KEY` | Buffer の個人 API キー（投稿時に必要） |
| `RESULT_SERVER_URL` | 保存先 Worker の HTTPS URL（末尾の `/` は任意） |
| `RESULT_SERVER_TOKEN` | Worker と共通の受信トークン |

`RESULT_SERVER_URL` と `RESULT_SERVER_TOKEN` は結果転送（テストを含む）と重複投稿防止に必要です。

本番投稿を行う場合は Variables の `PUBLISH_ENABLED=true` を設定します。

#### 投稿先の設定

投稿には Buffer の公式 API を使用します。

1. Buffer に X アカウントを連携します。
2. [API キー設定](https://publish.buffer.com/settings/api) でキーを作成し、`BUFFER_API_KEY` に登録します。
3. [Quick Start](https://developers.buffer.com/guides/getting-started.html) の account / channels クエリで組織 ID・チャンネル ID を取得し、Variables に登録します。

<details>
<summary>投稿の仕様</summary>

- 投稿モードは shareNow（即時投稿）です。
- 同率1位は全員を個別に引用し、`winner_claims` で重複を防止します。旧方式の日付単位の予約が残っている場合は新規引用を抑止します。
- 引用は順次送信し、画像生成は並行実行します。引用終了後に画像投稿・結果保存を行い、全員の投稿状態を JSON に記録します。
- PNG（5 MiB 以下）は Buffer に直接アップロードします。`ready` でなければ投稿せず、送信完了と X の投稿 ID を確認して成功と記録します。
- 投稿完了が不明な場合は `review_required` と取得できた Buffer 投稿 ID を保存し、同じ投稿を自動再作成しません。

引用には元投稿 ID と `WINNER_TEXT` を指定した Twitter `retweet` メタデータを使用します。

API 仕様：[TwitterPostMetadataInput](https://developers.buffer.com/types/TwitterPostMetadataInput.html) / [RetweetMetadataInput](https://developers.buffer.com/types/RetweetMetadataInput.html) / [API・投稿上限](https://developers.buffer.com/guides/api-limits.html)。投稿可否はアカウント状態や上限に依存します。

</details>

#### VM で検索する場合（SSH）

`X_SEARCH_BACKEND=ssh` を設定すると検索のみ Linux VM で実行し、集計・Swift による Apple Color Emoji 画像生成・投稿・保存は macOS の GitHub Actions で継続します。設定は [SSH 検索のセットアップ](docs/ssh-search.md) を参照してください。既定は `local` です。

#### 検索用セッションの設定（local）

検索には Python / Playwright の [`x_search`](x_search/README.md) を使用します。

Python 3.10 以上と GitHub CLI（`gh`）を用意し、リポジトリのルート（`334Ranker/`）で以下を実行します。ログインは手動で行います。

```bash
python3 -m venv .venv
source .venv/bin/activate
python -m pip install -e ./x_search
python -m playwright install chromium
(cd x_search && python -m scripts.save_login --output ../x_session.json)
gh secret set X_SEARCH_SESSION_JSON < x_session.json
```

GitHub Actions は Python・Chromium を自動セットアップし、Secret から一時セッションファイルを作成します。

セッションが失効した場合は再ログインして Secret を更新してください。認証情報のコミット・公開は禁止です。

旧 OAuth・端末関連の検索用 Secrets と `PAGE_COUNT` / `MAX_PAGES` は不要です。

通常実行では検索開始の120秒前（既定）に Chromium を起動し、X のホーム画面でログイン状態を確認します。同じブラウザで予定時刻まで待機し、検索を開始します。準備が遅れた場合は準備完了後に開始します。テスト・過去日の再集計では時刻待機を行いません。

検索のスクロール回数と待機時間は `X_SEARCH_MAX_SCROLL` / `X_SEARCH_SCROLL_WAIT_MS` で設定します。

### 3. 動作確認

[Actions → Collect 334](https://github.com/abshrimp/334Ranker/actions/workflows/collect.yml) から `Run workflow` を選択します。

| 入力 | 動作 |
| --- | --- |
| `mode: test` | 集計済み時間帯の再検索（既定は対象タイムゾーンの当日） |
| `mode: live` | 通常の手動集計（既定は対象タイムゾーンの当日） |
| `mode: scheduled` | 当日の外部定期実行（対象日・復旧 ID は指定不可） |
| `day` | 対象日を指定（空欄は対象タイムゾーンの当日、scheduled は空欄） |
| `test_publish` | テスト時の実投稿を許可（既定は false） |
| `recovery_run_id` | 復旧対象の Actions 実行 ID（任意） |
| `recovery_run_attempt` | 復旧対象の実行回数（既定 `1`） |
| `recovery_backup` | バックアップ成果物から復旧（既定 false） |

- 当日のテストは 03:35:01 JST（既定）以降に実行できます。それ以前は過去日を指定してください。
- テスト結果は本番とは別のテーブル・R2 パスに保存します。
- `test_publish=true` で `PUBLISH_ENABLED` に関係なく実投稿を許可します。投稿にはテスト接頭辞を付け、観測開始通知は送信しません。
- 実投稿には検索完了・投稿資格・正常な API 応答が必要です。

### Actions の検索診断

`mode: test` では Chromium を画面表示ありで起動します。検索ページの遷移直後・初回待機後・各スクロール後・終了時・エラー時に診断 PNG を保存します。

Actions の Artifacts に `x-search-screenshots-<run-id>-<attempt>` として保存されます（保持1日）。検索画面のみを対象とし、アカウント表示や投稿等はマスクします。認証情報や個人情報が残る可能性があるため、成果物の共有には注意してください。ブラウザ起動前の失敗などでは画像は保存されません。

Cloudflare の検証画面（`cf-mitigated: challenge`）を検出した場合は、通常の403と区別します。テストでは15秒間、5秒ごとに診断画像を保存します。検証画面に対する操作・検索の再開・再試行は行いません。

本番実行はヘッドレスのままで、スクリーンショットは保存しません。

## 定期実行

内蔵 cron は毎日 03:00 JST（前日の 18:00 UTC）に起動予定です。

`TARGET_TIMEZONE` / `TARGET_TIME` を変更しても cron は自動変更されません。起動時刻を変更する場合は内蔵 cron を無効にし、観測通知予定時刻より十分前に外部スケジューラーを起動してください。

```bash
gh variable set BUILTIN_CRON_ENABLED --body false
```

### cron-job.org

[cron-job.org](https://cron-job.org/) で毎日 03:00、タイムゾーン `Asia/Tokyo` の HTTP POST ジョブを設定します。

GitHub の fine-grained personal access token は対象リポジトリのみに限定し、Actions の Read and write 権限を付与してください。

**URL**

```text
https://api.github.com/repos/abshrimp/334Ranker/actions/workflows/collect.yml/dispatches
```

**Headers**

| 名前 | 値 |
| --- | --- |
| Authorization | `Bearer <GitHub PAT>` |
| Accept | `application/vnd.github+json` |
| Content-Type | `application/json` |
| X-GitHub-Api-Version | `2022-11-28` |

**Body**

```json
{
  "ref": "main",
  "inputs": {
    "mode": "scheduled"
  }
}
```

外部起動の動作確認後に内蔵 cron を無効化してください。無効化後も schedule イベントの履歴は残る場合があります。

API の成功は起動受付のみを示し、ランナーの即時割当や集計成功を保証しません。

## 設定

通常は既定値のまま運用できます。必要な項目だけ GitHub Actions Variables で上書きしてください。

| Variable | 既定値 | 用途 |
| --- | --- | --- |
| `BUILTIN_CRON_ENABLED` | `true` | 内蔵 cron の有効化 |
| `PUBLISH_ENABLED` | `false` | 本番投稿 |
| `BUFFER_ORGANIZATION_ID` | 未設定 | Buffer 組織 ID |
| `BUFFER_CHANNEL_ID` | 未設定 | 投稿先 X チャンネル ID |
| `ALLOW_MANUAL_PUBLISH` | `false` | 手動 live 実行での投稿許可 |
| `TARGET_TIME` | `03:34:00.000` | 対象タイムゾーンでの基準時刻 |
| `TARGET_TIMEZONE` | `Asia/Tokyo` | IANA タイムゾーン（例：`UTC`、`America/New_York`） |
| `SEARCH_START_OFFSET_MS` | `-10` | 検索開始側の余裕（ms、検索条件は秒単位に切り下げ） |
| `SEARCH_END_OFFSET_MS` | `59999` | 基準時刻から集計終了までの時間（ms、終了時刻を含む） |
| `CLOCK_MAX_ERROR_MS` | `500` | ライブ実行時の許容時刻誤差（ms、通信の不確かさ込み） |
| `EARLY_SEARCH_WAIT_MS` | `3000` | ライブ速報検索開始のオフセット（ms）。初回ページのみ、`0` は無効。過去日テストでは省略。 |
| `SEARCH_WAIT_MS` | `61000` | 基準時刻から検索開始までの時間（ms） |
| `KEYWORD` | `334` | 集計対象の本文 |
| `TOP_N` | `30` | 画像掲載の上位順位 |
| `SPECIAL_RESULT_MS` | `334` | 特別掲載の経過時間（ms） |
| `SPECIAL_RANK` | `334` | 特別掲載の順位 |
| `NEAR_RESULT_MS` | `10` | 近接記録の色分け閾値（ms、未満） |
| `X_SEARCH_BACKEND` | `local` | 検索実行先（`local` / `ssh`） |
| `X_SEARCH_SSH_PORT` | `22` | SSH 接続ポート（ssh のみ） |
| `X_SEARCH_PREPARE_BEFORE_SECONDS` | `120` | 検索開始の何秒前にブラウザを準備するか（`0` は事前待機なし） |
| `X_SEARCH_MAX_SCROLL` | `30` | 最大スクロール回数 |
| `X_SEARCH_SCROLL_WAIT_MS` | `2500` | スクロール後の待機時間（ms） |
| `WINNER_TEXT` | `Today's winner` | 優勝者引用のコメント |
| `TOP_TEXT` | `Today's top {top}` | 画像投稿文・画像タイトル（`{top}` は TOP_N） |
| `TEST_POST_PREFIX` | `[TEST] ` | テスト投稿の接頭辞 |
| `OBSERVATION_BEFORE_SECONDS` | `120` | 観測開始通知を基準時刻の何秒前に送信するか（`0` で無効） |
| `OBSERVATION_TEXT` | `334観測中 ({date})` | 観測開始通知文（`{date}` は YYYY/MM/DD 形式の対象日） |
| `ERROR_TEXT` | 本日の334集計結果を正常に投稿できませんでした。 | 画像投稿未完了時の通知文（`{date}` は YYYY-MM-DD 形式の対象日） |
| `IMAGE_SCALE` | `3` | PNG の解像度倍率 |
| `ARTIFACT_RETENTION_DAYS` | `30` | 成果物の保持日数（リポジトリの上限内） |

<details>
<summary>タイムアウト・再試行の設定</summary>

| Variable | 既定値 | 用途 |
| --- | --- | --- |
| `HTTP_TIMEOUT_MS` | `20000` | 検索のブラウザ操作・応答読み込み、Buffer・結果受信の HTTP タイムアウト（ms、エラー通知は固定20秒） |
| `AVATAR_TIMEOUT_MS` | `5000` | アバター取得のタイムアウト（ms） |
| `RENDER_TIMEOUT_MS` | `120000` | Swift 描画のタイムアウト（ms） |
| `READ_ATTEMPTS` | `3` | 検索の最大試行回数 |
| `MEDIA_ATTEMPTS` | `3` | メディアアップロードの最大試行回数 |
| `RENDER_ATTEMPTS` | `3` | 画像生成の最大試行回数 |
| `DELIVERY_ATTEMPTS` | `4` | 結果転送の最大試行回数 |
| `RETRY_BASE_MS` | `1000` | 再試行の初期待機時間（ms） |
| `RETRY_MAX_DELAY_MS` | `10000` | 再試行の最大待機時間（ms） |
| `SETUP_ATTEMPTS` | `3` | フォント導入の最大試行回数 |
| `JOB_TIMEOUT_MINUTES` | `120` | ジョブ全体の上限（分） |
| `SETUP_TIMEOUT_MINUTES` | `12` | 描画準備の上限（分） |
| `PIPELINE_TIMEOUT_MINUTES` | `65` | 集計・投稿・転送の上限（分、待機時間を含む） |
| `RECOVERY_TIMEOUT_MINUTES` | `15` | 復旧処理の上限（分） |
| `ARTIFACT_TIMEOUT_MINUTES` | `5` | 成果物アップロードの各試行の上限（分） |

</details>

その他の設定は [collect.yml](.github/workflows/collect.yml) と [settings.mjs](src/settings.mjs) を参照してください。

- `SEARCH_WAIT_MS` は `SEARCH_END_OFFSET_MS` より大きく設定します。
- タイムゾーンは対象日・集計時刻・投稿日付の判定に適用します。
- 夏時間で基準時刻が存在しない、または重複する日はエラーになります。
- 運用中にタイムゾーンを変更する場合は、保存済みの日付キーとの衝突に注意してください。

### 投稿条件

- 内蔵 cron・外部 scheduled：`PUBLISH_ENABLED=true`
- 手動 live：上記に加え `ALLOW_MANUAL_PUBLISH=true`
- 観測開始通知：同じ許可条件に従い、テスト・過去日・復旧では送信しません。

観測開始通知は予定時刻に間に合わなかった場合も、基準時刻前なら即時送信し、それ以降は省略します。

`observation_claims` で日付単位の重複を防止します。通知失敗は検索・ランキング投稿を妨げません。Buffer による X への反映時刻は保証されません。

## データ保存

| 保存先 | 内容 |
| --- | --- |
| GitHub Actions Artifacts | JSON / CSV / PNG |
| Cloudflare D1 | 集計結果・順位・投稿状態・投稿予約 |
| Cloudflare R2 | JSON / CSV / PNG |

### D1

本番用の `results`・`rankings`・`posts`・`claims` と、対応する `test_` テーブルに分離しています。

| 予約テーブル | 単位 |
| --- | --- |
| `winner_claims` | 日付・ユーザー・実行スコープ |
| `observation_claims` | 本番の日付 |
| `error_claims` | 日付・実行スコープ |

`posts` / `test_posts` には優勝者の集約状態と画像投稿状態、`detail_json` には優勝者別の詳細を保存します。観測通知はレポート、エラー通知は Actions 成果物に記録します。

### R2

`live/` と `test/` を分離し、日付・実行 ID・内容のハッシュ単位で保存します。

時刻差はミリ秒単位で保存し、投稿時刻は Snowflake ID から復元できます。

Worker の更新は `worker/` でマイグレーションを適用してからデプロイします。

```bash
cd worker
npx --yes wrangler@4 d1 migrations apply 334-results --remote
npx --yes wrangler@4 deploy
```

## 運用と復旧

### 検索・投稿の失敗

- 取得済みの投稿は逐次レポートに保存します。
- スクロール上限や取得エラーで検索が未完了の場合、部分結果を保存し、ランキングを公開しません。
- 一時的な検索・メディアアップロード・結果転送の障害は再試行します。認証拒否・レート制限は再試行しません。
- 優勝者投稿で HTTP 401 / 403 / 429 が返った場合、後続の引用・画像投稿を抑止します。

### エラー通知

画像投稿を確認できなかった場合は、復旧ステップ後に Buffer でテキスト通知を試みます。通知文は `ERROR_TEXT` で変更できます。

- `error_claims` で日付単位（テストは実行単位）の重複を防止します。
- 画像投稿が `posted` / `already-claimed`、または D1 に当日の本番投稿成功が記録されている場合は通知しません。単なる予約・送信結果不明だけでは抑止しません。
- 投稿許可設定に従い、明示的な復旧・キャンセル時は通知しません。
- 通知結果は `error-notification.json` に保存します。

エラー通知は独立処理です。Buffer・受信サーバーが利用できない場合は通知できないことがあります。公開投稿の重複は D1 の予約で防止します。

### 復旧手順

Actions の手動実行で `recovery_run_id` と `recovery_run_attempt` を指定します。バックアップ成果物を使う場合は `recovery_backup` を有効にします。

- 明示的な復旧では公開投稿を行いません。
- 自動復旧では、当日の完全な集計結果と投稿許可・予約条件を満たす場合のみ、未実施の画像投稿を試みます。
- 最終処理済みのレポートや優勝者引用は自動再実行しません。

検索インデックスの反映遅延、取得上限、X の仕様変更、ランナーの起動遅延により、全投稿の取得や正確な実行時刻は保証されません。

## 開発

### 必要な環境

- Node.js 22.13 以上
- Python 3.10 以上・Playwright Chromium（検索）
- macOS・Swift（AppKit / CoreText / ImageIO、Xcode または Command Line Tools。画像生成）
- Homebrew（フォント導入）

画像はブラウザを使わず PNG を直接生成します。Apple Color Emoji・Noto Sans JP 等を使用し、長い名前は列幅で省略します。

任意のフォントはローカル環境変数 `RANKING_FONT_PATH` で指定できます（Actions Variables には未接続）。

### セットアップ・テスト

```bash
python3 -m venv .venv
source .venv/bin/activate
python -m pip install -e ./x_search pytest
python -m playwright install chromium
python -m pytest x_search/tests
bash scripts/setup-renderer.sh
npm test
```

macOS 以外ではネイティブ PNG 生成テストをスキップします。

### ローカル実行

`.env.example` を `.env` にコピーして編集します。Node.js の `--env-file` で明示的に読み込ませてください（自動読み込みなし）。認証情報のコミットは禁止です。

```bash
cp .env.example .env
```

検索用セッションは前述の手順で作成します。

| ローカル環境変数 | 既定値 | 用途 |
| --- | --- | --- |
| `X_SEARCH_SESSION_PATH` | `x_session.json` | セッションのパス（実行ディレクトリ基準） |
| `X_SEARCH_PYTHON` | `python3` | Python 実行ファイル |

```bash
# 過去日の集計テスト（認証情報は環境変数で設定）
node --env-file=.env scripts/collect.mjs --test YYYY-MM-DD

# 保存済み結果から画像を生成
node scripts/render.mjs results/YYYY-MM-DD.json

# 画像生成と結果転送のみ
node --env-file=.env scripts/finalize.mjs results/YYYY-MM-DD.json
```

| パス | 内容 |
| --- | --- |
| `src/` | 検索連携・集計・描画・投稿・転送 |
| `x_search/` | Python / Playwright による検索モジュール |
| `scripts/` | 実行用プログラム・画像生成・セットアップ・実行結果の要約 |
| `worker/` | Cloudflare の保存 API とマイグレーション |
| `test/` | 自動テスト |
| `.github/workflows/` | GitHub Actions |

## 334Ranker について

334Ranker の元祖は [@334Ranker](https://x.com/334Ranker) です。@334Ranker の稼働終了後、334 投稿の文化を引き継ぎ、競技として確立させた本家が [@334_Ranker](https://x.com/334_Ranker) です。@334_Ranker 凍結後、様々な 334 集計 Bot が乱立しましたが、[@Rank334](https://x.com/Rank334) が最後まで生き延び、実質的な3代目となっています。

## ライセンス

[MIT License](LICENSE)

### 速報検索

ライブ実行では既定で対象時刻の3秒後に速報検索（初回ページのみ、再試行なし）を行い、通常の検索結果と投稿IDで統合します。最終検索の完了が確認できるまで結果を投稿しません。速報検索の失敗時は自動で次の検索に進みません。最終検索に現れなかった投稿は順位集計に含めますが、優勝者であっても自動引用投稿しません。SSH/CDP バックエンドでは Chrome・SSH・CDP 接続を維持したまま速報と本検索を行います。ローカルおよび従来のセッションファイル方式では速報を省略します。Chrome 起動時の一時的失敗のみ設定された上限まで再試行し、検索開始後の認証・アクセス・応答エラーでは停止します。過去の速報は復元できません。検索インデックスの遅延や削除により取得できない投稿があります。

### 時刻同期の確認

ライブ実行では Actions と VM それぞれの外部 NTP 時刻との差を測定し、信頼できる補正値を単調時計に反映します。CLOCK_MAX_ERROR_MS（既定 500ms）は補正前の警告基準および NTP 推定の不確かさの上限で、時計のずれそのものを理由に停止しません。Actions の NTP が利用できない場合は HTTPS Date を粗い時刻の補助に使い、両方が利用できない場合は SSH を早めに開始して VM に定時処理を委ねます。VM は外部 NTP が利用できない場合に OS の NTPSynchronized を確認し、同期済みならシステム時刻を使用します（誤差の実測ではありません）。VM の時刻源が一致しない、または同期済みの時計も信頼できる NTP もない場合は停止します。OS 時刻の変更や sudo は不要です。過去日リプレイでは時刻検証を省略します。
