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

334Ranker は、X（Twitter）に投稿された「334」を自動集計し、既定では 03:34:00（JST）からの経過時間で順位を決定するシステムです。GitHub Actions で収集・集計・ランキング画像の生成を行い、結果の保存と X への投稿を自動化します。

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
| 03:34:00.000–03:34:59.999 | 集計対象 |
| 03:35:01 | 検索開始予定 |
| 検索完了後 | 順位確定、優勝者引用と画像生成を並行実行、画像投稿、結果保存 |

本文が `334` と完全一致する投稿を対象とし、リポストを除外します。取得できた投稿のうち同一ユーザーの最後の有効投稿を採用し、同じ経過時間には同順位を割り当てます（例：1、1、3位）。検索開始側に余裕を設けますが、基準時刻より前の投稿は集計しません。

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

受信トークンは `openssl rand -hex 32` などで生成し、同じ値を Worker と GitHub Actions の `RESULT_SERVER_TOKEN` に設定します。既存環境の更新時はデータベース・バケットを再作成せず、マイグレーションの適用とデプロイを行ってください。

### 2. GitHub Actions の設定

リポジトリの **Settings → Secrets and variables → Actions** を開きます。

| Secret | 用途 |
| --- | --- |
| `X_SEARCH_SESSION_JSON` | Playwright のログイン済み storage state JSON（検索時に必須） |
| `BUFFER_API_KEY` | Buffer の個人 API キー（投稿時に必要） |
| `RESULT_SERVER_URL` | 保存先 Worker の HTTPS URL（末尾の `/` は任意） |
| `RESULT_SERVER_TOKEN` | Worker と共通の受信トークン |

`RESULT_SERVER_URL` と `RESULT_SERVER_TOKEN` は結果転送および重複投稿防止に使用します。テストの結果転送にも必要です。本番投稿を行う場合は Variables の `PUBLISH_ENABLED=true` を設定します。

投稿は Buffer の公式 API のみを使用します。Buffer に投稿先の X アカウントを連携し、[API キー設定](https://publish.buffer.com/settings/api) でキーを作成してください。API キーは Secret、組織 ID と X チャンネル ID は Variables に設定します。[Quick Start](https://developers.buffer.com/guides/getting-started.html) の account / channels クエリで ID を確認できます。投稿モードは shareNow（即時投稿）です。同率1位が複数いる場合は全員を個別の引用投稿の対象とします。Buffer の Twitter `retweet` メタデータに元投稿 ID と `WINNER_TEXT` を指定し、優勝者ごとの予約（`winner_claims`）で重複を防止します。引用投稿は同じチャンネルで順次送信しますが、画像生成は並行で行います。最終画像投稿と結果サーバーへの保存は引用処理終了後に行い、全員の投稿状態を結果 JSON に記録します。旧方式の日付単位の優勝者予約が残っている日は重複防止のため新規引用を抑止します。PNG（5 MiB 以下）は Buffer に直接アップロードし、送信完了と X の投稿 ID を確認してから成功と記録します。アップロード応答が `ready` でなければ投稿しません。完了を確認できない場合は `review_required` と取得できた Buffer 投稿 ID を保存し、同じ投稿の作成を自動再試行しません。引用の入力形式は [TwitterPostMetadataInput](https://developers.buffer.com/types/TwitterPostMetadataInput.html) / [RetweetMetadataInput](https://developers.buffer.com/types/RetweetMetadataInput.html) に準拠しています。実際の投稿可否はアカウント状態や [API・投稿上限](https://developers.buffer.com/guides/api-limits.html) に依存します。

#### 検索用セッションの設定

検索は Python / Playwright の [`x_search`](x_search/README.md) を使用します。リポジトリのルート（`334Ranker/`）で次のコマンドを実行し、自分の X アカウントに手動でログインしてください。Python 3.10 以上と GitHub CLI（`gh`）が必要です。

```bash
python3 -m venv .venv
source .venv/bin/activate
python -m pip install -e ./x_search
python -m playwright install chromium
(cd x_search && python -m scripts.save_login --output ../x_session.json)
gh secret set X_SEARCH_SESSION_JSON < x_session.json
```

GitHub Actions では Python・Chromium を自動セットアップし、Secret から一時セッションファイルを作成します。セッションが失効した場合は再ログインして Secret を更新してください。認証情報はコミット・公開しないでください。

旧 OAuth / 端末関連の検索用 Secrets と `PAGE_COUNT` / `MAX_PAGES` は不要です。スクロール回数と待機時間は `X_SEARCH_MAX_SCROLL` / `X_SEARCH_SCROLL_WAIT_MS` で設定します。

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

当日のテストは検索開始予定時刻（既定 03:35:01 JST）以降に実行できます。それより前は完了済みの過去日を明示してください。テスト結果は本番とは別のテーブル・R2 パスに保存されます。`test_publish=true` を指定すると `PUBLISH_ENABLED` に関係なく実投稿を許可します。通知・画像等の投稿にはテスト接頭辞が付きますが、観測開始通知はテストでは送信しません。検索の完了・投稿資格・API の正常応答等は別途必要です。

## 定期実行

GitHub Actions の内蔵 cron は毎日 03:00 JST（前日の 18:00 UTC）に起動を予定します。`TARGET_TIMEZONE` や `TARGET_TIME` を変更しても cron 自体は自動変更されません。起動時刻も変更する場合は内蔵 cron を無効にし、外部スケジューラーを対象タイムゾーンの観測通知予定時刻より十分前に設定してください。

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

外部起動の動作確認後に内蔵 cron を無効化してください。無効化は集計ジョブをスキップする設定であり、schedule イベントの実行履歴は残る場合があります。API の成功は起動受付を示すものであり、ランナーの即時割当や集計の成功を保証するものではありません。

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
| `SEARCH_WAIT_MS` | `61000` | 基準時刻から検索開始までの時間（ms） |
| `KEYWORD` | `334` | 集計対象の本文 |
| `TOP_N` | `30` | 画像掲載の上位順位 |
| `SPECIAL_RESULT_MS` | `334` | 特別掲載の経過時間（ms） |
| `SPECIAL_RANK` | `334` | 特別掲載の順位 |
| `NEAR_RESULT_MS` | `10` | 近接記録の色分け閾値（ms、未満） |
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

その他の設定は [collect.yml](.github/workflows/collect.yml) と [settings.mjs](src/settings.mjs) を参照してください。`SEARCH_WAIT_MS` は `SEARCH_END_OFFSET_MS` より大きく設定します。タイムゾーンは対象日、集計時刻、投稿日付の判定に適用します。夏時間で基準時刻が存在しない、または二重に存在する日はエラーになります。保存済みの日付キーは変更されないため、運用途中でタイムゾーンを変更する場合は過去の予約・結果との日付衝突に注意してください。

内蔵 cron と外部 scheduled 実行では `PUBLISH_ENABLED=true` で投稿します。手動 live 実行には `ALLOW_MANUAL_PUBLISH=true` も必要です。観測開始通知もこの条件に従い、テスト・過去日の再集計・復旧では投稿しません。指定時刻にランナーが間に合わなかった場合は基準時刻前のみ即時送信し、基準時刻以降は省略します。スケジューラーは通知予定時刻より十分前に起動してください。Buffer の即時投稿のため X への反映時刻は保証されません。D1 の `observation_claims` で日付単位の重複を防止し、通知の失敗は検索やランキング投稿を妨げません。

## データ保存

| 保存先 | 内容 |
| --- | --- |
| GitHub Actions Artifacts | JSON / CSV / PNG |
| Cloudflare D1 | 集計結果・順位・投稿状態・投稿予約 |
| Cloudflare R2 | JSON / CSV / PNG |

D1 は本番用の `results`、`rankings`、`posts`、`claims` と、対応する `test_` テーブルに分離しています。追加の投稿予約は `winner_claims`（日付・ユーザー・実行スコープ）、`observation_claims`（本番の日付）、`error_claims`（日付・実行スコープ）に保存します。`posts` / `test_posts` は優勝者の集約状態とランキング画像の状態を保存し、優勝者別の詳細は `detail_json` に含まれます。観測通知の結果はレポート、エラー通知の結果は Actions 成果物に記録します。R2 は `live/` と `test/` を分け、日付・実行ID・内容のハッシュ単位で保存します。時刻差はミリ秒で保存し、投稿時刻は Snowflake ID から復元できます。

Worker の更新は `worker/` でマイグレーションを適用してからデプロイします。

```bash
cd worker
npx --yes wrangler@4 d1 migrations apply 334-results --remote
npx --yes wrangler@4 deploy
```

## 運用と復旧

検索は X の最新順タブを開いて行い、取得済みの投稿を逐次レポートに保存します。最大スクロール回数に達しても検索終了が確認できない場合や、取得エラーで途中終了した場合は部分結果を保存し、ランキングの公開投稿を行いません。画像投稿が確認できなかった場合（検索・画像生成・投稿の失敗、結果なし等）は、Actions の復旧ステップ後に Buffer でテキストのみのエラー通知を試みます。通知文は Variables の `ERROR_TEXT` で変更できます。通知は D1 の `error_claims` による日付単位（テストは実行単位）の予約で重複を防止し、レポートで画像投稿が `posted` または `already-claimed` の場合、または D1 に当日の本番画像投稿成功が記録されている場合は抑止します。単なる予約済みや送信結果不明の状態すべてを抑止するわけではありません。通常の投稿許可設定に従い、明示的な復旧実行やキャンセル時には通知しません。通知結果は `error-notification.json` として成果物に保存します。Buffer や受信サーバー自体が利用不能な場合は通知できないことがあります。検索・メディアアップロード・結果転送の一時的な通信障害には再試行を行い、認証拒否やレート制限は再試行しません。優勝者投稿で HTTP 401/403/429 が返った場合は後続の優勝者引用と画像投稿を抑止します。エラー通知は独立した処理です。公開投稿は D1 の予約によって重複を防止します。

画像生成・結果転送の復旧には、Actions の手動実行で `recovery_run_id` と `recovery_run_attempt` を指定します。バックアップ成果物を使用する場合は `recovery_backup` を有効にします。明示的な復旧実行では公開投稿を行いません。自動復旧では、当日の完全な集計結果があり投稿許可・予約条件を満たす場合のみ未実施の画像投稿を試みることがあります。既に最終処理を完了したレポートの自動復旧や優勝者引用の自動再実行は行いません。

検索インデックスの反映遅延、取得上限、X の仕様変更、ランナーの起動遅延により、全投稿の取得や正確な実行時刻は保証されません。

## 開発

Node.js 22.13 以上、Python 3.10 以上、Playwright Chromium が必要です。画像生成には macOS と Swift（AppKit / CoreText / ImageIO、Xcode または Command Line Tools）、フォントの導入スクリプトには Homebrew が必要です。PNG を直接生成し、Apple Color Emoji と Noto Sans JP 等のフォント（未導入時は代替フォント）を使います。長い名前は列幅で省略します。画像生成にブラウザは不要です。ローカルで任意のフォントファイルを使う場合は環境変数 `RANKING_FONT_PATH` を指定してください。これは Actions Variables には直接接続されていません。

```bash
python3 -m venv .venv
source .venv/bin/activate
python -m pip install -e ./x_search pytest
python -m playwright install chromium
python -m pytest x_search/tests
bash scripts/setup-renderer.sh
npm test
```

macOS 以外ではネイティブ PNG 生成テストをスキップします。ローカル実行では `.env.example` を `.env` にコピーして編集し、Node.js の `--env-file` で明示的に読み込ませてください（自動読み込みは行いません）。認証情報のコミットは禁止です。

```bash
cp .env.example .env
```

検索用セッションは前述の手順で作成します。ローカル実行では `X_SEARCH_SESSION_PATH`（既定 `x_session.json`、実行時のカレントディレクトリ基準）を指定できます。別の Python 環境を使う場合は `X_SEARCH_PYTHON`（既定 `python3`）に実行ファイルを指定してください。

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
