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

GitHub Actions で検索・集計・画像生成・Buffer による投稿・Cloudflare への保存を自動化します。検索はローカルまたは SSH 接続先の Linux VM で実行できます。

### 集計ルール

- 03:34:00.000–03:34:59.999 の、本文が「334」と完全一致する投稿が対象（リポストを除く）。
- Snowflake ID から投稿時刻をミリ秒単位で復元。同一ユーザーの最後の有効投稿を採用し、同時刻は同順位（1、1、3位など）。
- 上位30位、0.334秒の記録、334位を画像に掲載（該当者・同順位を含む）。

### 実行スケジュール

| 時刻（JST） | 処理 |
| --- | --- |
| 03:00 | Actions 起動予定 |
| 03:32 | 観測開始通知 |
| 03:32:03 | ブラウザ準備（SSH/CDP） |
| 03:34:03 | 速報検索（複数ページ） |
| 03:35:01 | 本検索 |
| 検索完了後 | 順位確定・優勝者引用・画像生成・投稿・保存 |

SSH/CDP では Chrome を一度だけ起動し、速報と本検索を同じタブで実行します。速報は本検索と同じスクロール上限・終了判定を使用し、本検索の予定時刻の1秒前を目安に打ち切ります。投稿 ID で統合し、本検索に現れなかった投稿も集計し、1位であれば自動引用の対象とします。ローカル・旧セッション方式では速報を省略し、03:33:01 にブラウザ準備を開始します。

時刻は NTP で検証・補正します。Actions は HTTPS の時刻情報を補助に使い、取得できなければ VM に時刻管理を委任します。VM でも信頼できる時刻源がない場合は停止します。OS の時計は変更しません。

## セットアップ

### 1. 保存先

Node.js 22.13 以上、Cloudflare アカウント（R2 有効化済み）が必要です。

```bash
git clone https://github.com/abshrimp/334Ranker.git
cd 334Ranker/worker
npx --yes wrangler@4 login
npx --yes wrangler@4 d1 create 334-results
npx --yes wrangler@4 r2 bucket create 334-results
```

作成した D1 の ID を worker/wrangler.jsonc に設定します。

```bash
npx --yes wrangler@4 d1 migrations apply 334-results --remote
npx --yes wrangler@4 deploy
npx --yes wrangler@4 secret put RESULT_SERVER_TOKEN
```

既存環境ではリソースを再作成せず、マイグレーションとデプロイを実行してください。受信トークンは Worker と Actions で共通にします。

### 2. GitHub Actions

Settings → Secrets and variables → Actions に登録します。

| Secret | 用途 |
| --- | --- |
| `RESULT_SERVER_URL` | Worker の HTTPS URL |
| `RESULT_SERVER_TOKEN` | 受信・重複投稿防止用トークン |
| `BUFFER_API_KEY` | Buffer API キー（投稿時） |
| `X_SEARCH_SESSION_JSON` | ローカル検索用セッション（local のみ） |
| `X_SEARCH_OAUTH_CONSUMER_KEY` / `X_SEARCH_OAUTH_CONSUMER_SECRET` | Android予備検索用OAuthアプリ認証情報（任意） |
| `X_SEARCH_OAUTH_TOKEN` / `X_SEARCH_OAUTH_TOKEN_SECRET` | Android予備検索用OAuthユーザー認証情報（任意） |

投稿する場合は Buffer に X を連携し、[API キー](https://publish.buffer.com/settings/api) と [組織・チャンネル ID](https://developers.buffer.com/guides/getting-started.html) を取得します。Variables に `BUFFER_ORGANIZATION_ID`、`BUFFER_CHANNEL_ID`、`PUBLISH_ENABLED=true` を設定してください。

### 3. 検索環境

| 方式 | 設定・手順 |
| --- | --- |
| SSH / CDP | `X_SEARCH_BACKEND=ssh`。[VM のセットアップ](docs/ssh-search.md) |
| ローカル（既定） | `X_SEARCH_BACKEND=local`。[セッションの作成](x_search/README.md#セッション方式patchright) |

SSH 方式では Linux VM で検索し、Actions（macOS）で集計・画像生成・投稿・保存を行います。CDP 方式の Chrome は画面表示ありで起動し、Xvfb を利用します。

ローカル方式はリポジトリのルートからセッションを Secret に登録します。

```bash
gh secret set X_SEARCH_SESSION_JSON < x_search/x_session.json
```

認証情報や専用 Chrome プロファイルを公開・コミットしないでください。

### 4. 動作確認

[Actions → Collect 334](https://github.com/abshrimp/334Ranker/actions/workflows/collect.yml) の Run workflow から実行します。

| 入力 | 内容 |
| --- | --- |
| mode | test（再集計）、live（手動）、scheduled（外部定期実行） |
| day | YYYY-MM-DD。空欄は対象タイムゾーンの当日 |
| `test_publish` | テストでの実投稿（既定 false） |
| `recovery_run_id` | 復旧元の実行 ID |
| `recovery_run_attempt` | 復旧元の実行回数（既定 1） |
| `recovery_backup` | バックアップ成果物から復旧（既定 false） |

当日テストは 03:35:01 以降に実行できます。テストは本番と分離され、実投稿には明示的な許可が必要です。過去の速報・定時処理は再現しません。ローカルのテストのみ、画面表示ありのブラウザと診断 PNG を使用します（保持1日）。

## 定期実行

内蔵 cron は毎日 03:00 JST（18:00 UTC）に起動予定です。`TARGET_TIMEZONE` / `TARGET_TIME` を変えても cron は自動変更されません。

外部スケジューラーを使う場合は、[cron-job.org](https://cron-job.org/) などで観測通知より十分早く次の POST を実行します。確認後、`BUILTIN_CRON_ENABLED=false` に設定します。

```text
https://api.github.com/repos/abshrimp/334Ranker/actions/workflows/collect.yml/dispatches
```

| Header | 値 |
| --- | --- |
| Authorization | `Bearer <GitHub PAT>` |
| Accept | application/vnd.github+json |
| Content-Type | application/json |
| X-GitHub-Api-Version | 2022-11-28 |

```json
{"ref":"main","inputs":{"mode":"scheduled"}}
```

PAT は対象リポジトリに限定し、Actions の読み書き権限を付与します。scheduled では day・復旧 ID を指定できません。起動受付は実行時刻や成功を保証しません。

## 設定

必要な項目を GitHub Actions Variables で上書きします。

| Variable | 既定値 | 用途 |
| --- | --- | --- |
| `BUILTIN_CRON_ENABLED` | true | 内蔵 cron |
| `PUBLISH_ENABLED` | false | 本番投稿 |
| `ALLOW_MANUAL_PUBLISH` | false | 手動 live の投稿許可 |
| `BUFFER_ORGANIZATION_ID` / `BUFFER_CHANNEL_ID` | 未設定 | 投稿先 |
| `TARGET_TIME` | 03:34:00.000 | 基準時刻 |
| `TARGET_TIMEZONE` | Asia/Tokyo | タイムゾーン |
| KEYWORD | 334 | 集計本文 |
| `SEARCH_END_OFFSET_MS` | 59999 | 集計終了（ms） |
| `EARLY_SEARCH_WAIT_MS` | 3000 | 速報開始（ms、0で無効） |
| `SEARCH_WAIT_MS` | 61000 | 本検索開始（ms） |
| `CLOCK_MAX_ERROR_MS` | 500 | 時刻補正の警告・精度基準（ms） |
| `X_SEARCH_BACKEND` | local | local / ssh |
| `X_SEARCH_SSH_PORT` | 22 | SSH ポート |
| `X_SEARCH_PREPARE_BEFORE_SECONDS` | 120 | 検索前の準備時間（秒） |
| `X_SEARCH_MAX_SCROLL` | 100 | 最大スクロール数（安全上限。終端未確認なら集計不完全） |
| `X_SEARCH_SCROLL_WAIT_MS` | 2500 | スクロール間隔（ms） |
| `TOP_N` | 30 | 画像掲載順位 |
| `SPECIAL_RESULT_MS` | 334 | 特別掲載の記録（ms） |
| `SPECIAL_RANK` | 334 | 特別掲載順位 |
| `NEAR_RESULT_MS` | 10 | 近接記録の色分け閾値（ms、未満） |
| `IMAGE_SCALE` | 3 | 画像倍率 |
| `ARTIFACT_RETENTION_DAYS` | 30 | 成果物保持日数 |

<details>
<summary>投稿文・通知</summary>

| Variable | 既定値 |
| --- | --- |
| `WINNER_TEXT` | Today's winner ({date}) |
| `TOP_TEXT` | Today's top {top} |
| `TEST_POST_PREFIX` | [TEST] |
| `OBSERVATION_BEFORE_SECONDS` | 120（0で無効） |
| `OBSERVATION_TEXT` | 334観測中 ({date}) |
| `ERROR_TEXT` | 本日の334集計結果を正常に投稿できませんでした。 |

</details>

<details>
<summary>再試行・タイムアウト</summary>

| Variable | 既定値 | 単位 |
| --- | --- | --- |
| `READ_ATTEMPTS` / `MEDIA_ATTEMPTS` / `RENDER_ATTEMPTS` / `SETUP_ATTEMPTS` | 3 | 回 |
| `DELIVERY_ATTEMPTS` | 4 | 回 |
| `RETRY_BASE_MS` / `RETRY_MAX_DELAY_MS` | 1000 / 10000 | ms |
| `HTTP_TIMEOUT_MS` / `AVATAR_TIMEOUT_MS` / `RENDER_TIMEOUT_MS` | 20000 / 5000 / 120000 | ms |
| `JOB_TIMEOUT_MINUTES` | 120 | 分 |
| `SETUP_TIMEOUT_MINUTES` | 12 | 分 |
| `PIPELINE_TIMEOUT_MINUTES` | 65 | 分 |
| `RECOVERY_TIMEOUT_MINUTES` | 15 | 分 |
| `ARTIFACT_TIMEOUT_MINUTES` | 5 | 分 |

</details>

設定の詳細は [collect.yml](.github/workflows/collect.yml)、[settings.mjs](src/settings.mjs)、[.env.example](.env.example) を参照してください。`SEARCH_WAIT_MS` は `SEARCH_END_OFFSET_MS` より大きく設定します。タイムゾーン変更時は日付キーの衝突や夏時間に注意してください。

## 保存・運用

| 保存先 | 内容 |
| --- | --- |
| Actions Artifacts | JSON / CSV / PNG |
| Cloudflare D1 | 集計結果・順位・フライング投稿・投稿状態・重複防止予約 |
| Cloudflare R2 | JSON / CSV / PNG |

フライングは基準時刻の1秒前の秒境界（`since_time`）から基準時刻直前までの投稿（既定では 03:33:59.000〜03:33:59.999）を、負の `elapsed_ms` として `flying_posts`（テストは `test_flying_posts`）および結果JSONの `flyingPosts` に保存します。通常順位・参加人数・優勝判定・ランキングCSVには含めません。同一ユーザーの複数投稿も投稿ID単位で保存します。

本番とテストは D1 のテーブルおよび R2 のパスで分離します。Worker 更新時はマイグレーションを適用してからデプロイします。

### 投稿と障害対応

- 本番投稿は `PUBLISH_ENABLED=true` が必要。手動 live には `ALLOW_MANUAL_PUBLISH=true` も必要です。テストは `test_publish=true` で独立して許可します。
- 同率1位の引用は順次送信し、画像生成と並行します。`WINNER_TEXT` の `{date}` は対象日、`{username}` はスクリーンネーム（不明時はユーザーID）に置換します。画像投稿は引用処理の終了後です。Buffer の送信完了と X の投稿 ID を確認します。
- 途中結果も保存しますが、検索完了が確認できなければランキングを公開しません。CDP の起動障害は再試行します。ブラウザ検索の起動・通信などの障害時は、OAuth認証情報があれば同じ検索条件でAndroid検索に切り替えます（Actions側で実行）。401 / 403 / 429・セキュリティチャレンジ・時計検証失敗・終端未確認によるスクロール打ち切り時は切り替えません。最終検索で新規投稿が3回連続で増えない場合、360秒のスクロール期限またはスクロール上限に達して終端を確認できない場合は不完全として扱います。取得済み投稿はIDで統合し、取得元にかかわらず1位の投稿を自動引用の対象とします。両方式とも未完了なら全取得結果を暫定結果として保存・受信サーバーへ送信し、画像には Provisional と表示します。確定ランキング・優勝引用は公開せず、既存のエラー通知処理に委ねます。
- Buffer のチャンネル・投稿状態確認は一時的な障害時に最大3回試行します。投稿作成は再送せず、成否不明時は `review_required` とします。引用失敗の段階と機密情報を除いた理由をログ・JSONに記録します。401 / 403 / 429 は後続投稿も抑止します。
- 画像投稿が確認できない場合は、復旧後にエラー通知を試みます。通知・引用・画像投稿の重複を D1 で防止します。

観測通知は基準時刻前のみ送信し、失敗しても集計を継続します。検索インデックスの遅延、削除、取得上限や起動遅延により、全投稿の取得・定刻実行は保証されません。

### 復旧

Actions の手動実行で `recovery_run_id` と `recovery_run_attempt` を指定します。バックアップの場合は `recovery_backup=true` にします。

手動復旧では公開投稿を行いません。自動復旧では完全な当日結果・投稿許可・重複防止条件を満たす場合のみ未実施の画像投稿を試みます。優勝者引用は再実行しません。

## 開発

Node.js 22.13+、Python 3.10+ が必要です。画像生成には macOS / Swift（AppKit・CoreText）を使用します。

```bash
python3 -m venv .venv
source .venv/bin/activate
python -m pip install -e './x_search[cdp]' pytest playwright
python -m playwright install chromium
python -m patchright install chrome
python -m pytest x_search/tests
bash scripts/setup-renderer.sh
npm test
```

macOS 以外ではネイティブ描画テストをスキップします。画像は Apple Color Emoji・Noto Sans JP 等を使い、ブラウザなしで描画します。

ローカル実行は .env.example を .env にコピーし、必要な値を設定します。

```bash
node --env-file=.env scripts/collect.mjs --test YYYY-MM-DD
node scripts/render.mjs results/YYYY-MM-DD.json
node --env-file=.env scripts/finalize.mjs results/YYYY-MM-DD.json
```

| パス | 内容 |
| --- | --- |
| src/ | 集計・検索連携・投稿・保存 |
| x_search/ | Python の検索モジュール |
| scripts/ | 実行・Swift 描画 |
| worker/ | Cloudflare 保存 API |
| test/ | 自動テスト |
| .github/workflows/ | Actions |

## 334Ranker について

334Ranker の元祖は [@334Ranker](https://x.com/334Ranker) です。@334Ranker の稼働終了後、334 投稿の文化を引き継ぎ、競技として確立させた本家が [@334_Ranker](https://x.com/334_Ranker) です。@334_Ranker 凍結後、様々な 334 集計 Bot が乱立しましたが、[@Rank334](https://x.com/Rank334) が最後まで生き延び、実質的な3代目となっています。

## ライセンス

[MIT License](LICENSE)

### 公式APIによるアーリー補完（任意・有料）

`X_OFFICIAL_SEARCH_ENABLED=true`（Variables）と `X_BEARER_TOKEN`（Secrets）を設定すると、SSHのアーリー取得直後に Recent Search の補完処理を開始します。対象時刻の秒（既定03:34:00.000〜00.999 JST）のみを指定し、終了時刻の10秒後以降に検索します。取得済みの有効参加者の短い識別子（同長ならユーザーID）を短い順に512文字まで `-from:` で追加し、収まらないユーザーは取得後にもIDで除外します。30件/ページ、`next_token` がなくなるまで継続（安全上限 `X_OFFICIAL_SEARCH_MAX_PAGES`、既定3、1〜100）。一時的な通信障害・タイムアウト・HTTP 500 / 502 / 503 / 504 のみ、ページ単位で `READ_ATTEMPTS`（既定3試行）まで再試行します。`Retry-After` と既存の待機上限を尊重し、認証・アクセス制限・残高不足・429・不正レスポンスは再試行しません。再試行で追加課金が生じる可能性があります。ユーザー情報拡張なし。検索計画、ページごとの試行・HTTP状態・取得件数、統合とプロフィール補完の進捗をログに出します（認証情報・カーソル・検索クエリ全文は出しません）。補完と最終ブラウザ検索は並行実行でき、最終集計前に統合します。アーリーがない再実行・ローカル検索では補完しません。ページ上限やエラーで補完が不完全な場合は警告を記録し、正常に取得・検証できたページの投稿を採用します。VMまたはAndroidの最終検索が完了していれば公開を継続します。公式APIのみで得た投稿も1位であれば自動引用の対象とします。ユーザー情報は最終VM検索結果から再利用し、不足する公式API参加者のみ FxTwitter v2 のユーザーID指定プロフィール取得で補完します（表示名・スクリーンネーム・アイコン）。ユーザー単位で重複取得を防ぎ、取得できない場合は利用可能な情報またはIDを表示して集計を継続します。
