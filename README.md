# 334 Actions v0.1.0

GitHub Actions で検索し、時刻差で順位付け、HTML を PNG に変換し、任意で X への投稿と別サーバーへの保存を行います。X の内部 GraphQL は明示的に許可された接続のみ使用してください。アクセス拒否時に停止し、ブラウザ検知回避や Cookie チャレンジの再送は行いません。公式有料 API は使用しません。

## 実行フロー

- GitHub Actions の cron は `0 18 * * *` (03:00 JST)。単一の macOS 26 (Apple Silicon) ジョブで環境準備を行い、検索予定の `PREPARE_BEFORE_MS` 前 (既定03:33:01 JST) に定義取得を開始し、検索直前に `TARGET_TIME + SEARCH_WAIT_MS` (既定 03:35:01.000) まで待機。起動・準備が遅れた場合は即時に開始して遅延をログに残します。GitHub のスケジュールには遅延があり、正確な起動・実行時刻は保証されません。
- Query ID と Feature 値は毎回、Playwright の新規 Chrome コンテキストで検索用アカウントの認証済みセッションを利用し、通常のページ読み込みを行い、document.scripts と初期 Feature 状態（必要に応じて inline literal）を読み取り、現在の公開 main.js を Node.js で静的解析します。ブラウザ子プロセスには検索用 auth_token / ct0 のみを渡し、投稿用・受信サーバー用の認証情報は渡しません。セッションは永続化せず、アクセス拒否・ログイン要求時は停止します。アクセス拒否・チャレンジ・定義不足時は停止し、別手段への自動切替は行いません。必要な定義が足りない場合は停止します。現在の操作メタデータに宣言された Feature のうち真偽値を取得できないものは `false` で補完し、補完したキーをログに出力します。取得できた実際の真偽値を優先します。Field Toggle は既知の検索用設定値を優先し、未知の項目は `false` で補完してログに記録します。SearchTimeline は GET パラメータ、CreateTweet は POST 本文の `fieldToggles` に指定します。CreateTweet の追加 Field Toggle の実通信は未検証です。不正な定義は引き続き拒否します。
- 検索クエリは `"334" since_time:<開始時刻の秒切り捨て> -filter:retweets`。検索の下限は既定 03:33:59.990 を秒単位に切り捨てた 03:33:59 です。開始オフセットは検索の取りこぼし対策専用であり、集計対象は `TARGET_TIME`（既定 03:34:00.000）から `TARGET_TIME + SEARCH_END_OFFSET_MS`（既定 03:34:59.999）まで（両端を含む）です。ミリ秒の境界は Snowflake ID から復元してローカルで判定し、基準時刻より前の投稿は参加者数・順位・保存対象から除外します。検索開始が遅れても上限は固定です。
- 本文の完全一致、リポスト除外、投稿 ID 重複除外、ユーザー ID ごとの最も遅い有効投稿の選択（同一ミリ秒なら投稿 ID が大きい方）を行います。`abs(投稿時刻−基準時刻)` の昇順。同距離は同順位 (1, 2, 2, 4)。同順位の表示順は早い時刻、次に ID 昇順。引用対象が同率 1 位なら先頭の 1 件。
- ページネーションが正常終了した時点の集計で 1 位を決定し、`Today's winner` と投稿 URL を含む投稿を作成。検索インデックスの遅延・検索漏れは残り、真の 1 位を保証するものではありません。
- 同じ macOS ジョブ内で、追加のランナー起動や中間 Artifacts 転送を行わず、HTML を描画して PNG を生成し、`Today's top 30` と画像付き投稿を作成します。添付 HTML の列幅・行高・同順位・メダル・0.334 秒/334 位特別行の仕様を採用し、提供された CSS を `templates/ranking.css` に反映。投稿元クライアントが SearchTimeline で取得できないため、画像は Rank / アイコン / Name / ID（@ユーザー名、取得不能時は —）/ Result [sec] の順に表示します。元の Source 列は画像から除外し、アバター失敗時は元HTML同様に画像要素を残します。
- 検索途中で拒否されたり上限に達したりした場合、部分結果を保存しますが投稿しません。検索失敗時は HTTP ステータス、GraphQL の数値エラーコード、レスポンス形式の異常等を分類し、ログと結果 JSON に記録します。認証情報やレスポンス本文は記録しません。優勝者の投稿失敗後も、有効な集計があれば画像付き投稿を独立して試みます。ただし X の 401 / 403 / 429 では以後の X 投稿を停止します。公開投稿の自動再送はせず、同日・同種別の予約により重複を防ぎます。PNG の生成・保存は継続します。
- JSON / CSV / HTML / PNG を Artifacts に保存。設定されていれば JSON / CSV / PNG を HTTPS で別サーバーへ転送します。

## 外部 cron（cron-job.org）

GitHub の定期実行は `BUILTIN_CRON_ENABLED`（既定 true）で切り替えます。false の場合は schedule イベントの収集ジョブだけがスキップされ、手動テストと外部起動は引き続き利用できます。

1. GitHub の fine-grained personal access token を作成し、対象をこのリポジトリだけに限定し、Repository permissions の Actions を Read and write に設定します。有効期限を設定し、期限前に更新してください。トークンをコード・URL・公開ログに記載しないでください。
2. cron-job.org で毎日 03:00、タイムゾーン Asia/Tokyo、HTTP POST のジョブを作成します。
3. URL: `https://api.github.com/repos/abshrimp/334Ranker/actions/workflows/collect.yml/dispatches`
4. Advanced のヘッダーに `Authorization: Bearer <GitHub PAT>`、`Accept: application/vnd.github+json`、`Content-Type: application/json`、`X-GitHub-Api-Version: 2022-11-28` を設定します。
5. Request body を以下の JSON に設定します（PR を main にマージしてから運用してください）。

```json
{"ref":"main","inputs":{"mode":"scheduled"}}
```

`scheduled` は当日の本番集計で、day と recovery_run_id は空欄にします。公開投稿は `PUBLISH_ENABLED=true` の場合のみ有効で、`ALLOW_MANUAL_PUBLISH` は不要です。手動の live と test の投稿条件は従来どおりです。

切り替え前に API 受付と Actions の実行結果を確認してください。テスト用の API 本文は `{"ref":"main","inputs":{"mode":"test","test_publish":false}}` です。外部ジョブを有効にしたら、二重起動を避けるため GitHub 側を無効にします。

```bash
gh variable set BUILTIN_CRON_ENABLED --body false
# GitHub の定期実行に戻す場合は先に外部ジョブを停止する
gh variable set BUILTIN_CRON_ENABLED --body true
```

API の成功は起動受付を示すだけで、収集や投稿の成功・ランナーの即時割当を保証しません。Actions の結果を確認してください。重複起動は直列化され、同日の公開投稿は D1 の予約で重複を防ぎますが、収集そのものは複数回実行され得ます。

## 手軽な取得テスト（手動実行）

GitHub の `Actions → Collect 334 → Run workflow` を開き、`mode: test`（初期選択）のまま実行します。`day` は空欄で構いません。日本時間の前日を自動選択します。例えば 2026-12-07 02:00 JST の実行では 2026-12-06 の 03:34:00.000〜03:34:59.999（両端を含む）を集計します。検索の開始側に余裕を設けても、それ以前の投稿は集計しません。基準時刻・開始オフセット・終了オフセット・待機オフセットは本番と共通の環境変数に従います。`SEARCH_WAIT_MS` は `SEARCH_END_OFFSET_MS` より大きく設定してください。既存の GitHub Actions Variables に旧値が設定されている場合は更新が必要です。

- 定義の取得・検索・ページネーション・集計・macOS 上の PNG 生成・Artifacts 保存は通常と同じ処理です。ただし過去の時間窓を指定し、予定時刻までの待機は行いません。
- `day` に `YYYY-MM-DD` を入力すれば別の日を指定できます。空欄時の遡及日数は `TEST_DAYS_AGO`（既定1）で調整できます。対象時間窓が未終了ならエラーにして停止します。
- `test_publish` は既定で OFF。ON にすると、本番の `PUBLISH_ENABLED` の設定とは独立して、実際に X に優勝者の引用ポストと画像付きポストを行います。初期文面は `[TEST] Today's winner` / `[TEST] Today's top 30`。投稿する X アカウントは本番と同じ投稿用 Secrets です（検索用とは分離）。`TEST_POST_PREFIX` で接頭辞を変更できます。
- 投稿の ON/OFF にかかわらず、同じ受信サーバーへ `/test/results/日付` で転送し、Cloudflare D1 の `test_results` に格納します。本番結果・本番投稿予約とは分離します。受信サーバー未設定時はローカル結果を残し、転送失敗として扱います。
- テスト投稿の予約は `test_claims` に日付・GitHub run ID（attempt を含まない）・種別で記録。同じ workflow の Re-run では再投稿せず、明示的な新規 Run workflow では同じ日付でも投稿テストが可能です。テスト結果は run ID と attempt ごとに保存します。
- 手動復旧や単独 `finalize.mjs` は画像生成と結果転送のみで、公開投稿はしません。JSON の `mode` / `testPublishRequested` と Job Summary で実行種別を確認できます。
- 本番 cron と外部定期実行（`mode: scheduled`）は内部で `mode: live` として動きます。手動で通常実行する場合は `mode: live` を選んでください。収集ジョブは共通の concurrency グループで直列化します。
- 過去の投稿は検索インデックスが更新されている可能性があり、リアルタイムの検索反映速度や当日の取得結果の再現性を保証するテストではありません。過去日の検索可能範囲は X 側に依存します。

ローカルの場合（事前に認証情報を設定）:

```sh
RESULT_DIR=test-results node collect.mjs --test
RESULT_DIR=test-results node collect.mjs --test 2026-12-06
# 明示的に実投稿も試す場合（受信サーバー設定必須）
TEST_PUBLISH_ENABLED=true RESULT_DIR=test-results node collect.mjs --test 2026-12-06
```

## GitHub の設定

`Settings → Secrets and variables → Actions` で、以下の Variables と Secrets を設定します。未設定の Variables は表の既定値になります。`PUBLISH_ENABLED` は既定で false、手動実行の初期選択は test（投稿は既定 OFF、転送はテスト専用テーブル）。live の手動投稿も既定で無効。投稿の二重実行防止のため、受信サーバーの設定が必須です。

| Variables | 既定値 | 意味 |
|---|---|---|
| TEST_POST_PREFIX | `[TEST] ` | テスト投稿の文面に付ける接頭辞 |
| TEST_DAYS_AGO | 1 | 手動テストで day が空欄の場合の JST 基準遡及日数 |
| TARGET_TIME | 03:34:00.000 | 基準時刻 JST |
| SEARCH_START_OFFSET_MS | -10 | 検索クエリの開始側の余裕（順位判定には不使用） |
| SEARCH_WAIT_MS | 61000 | 基準時刻から検索開始までの待機オフセット |
| SEARCH_END_OFFSET_MS | 59999 | 基準時刻から集計対象の終了までのオフセット（両端を含む） |
| PREPARE_BEFORE_MS | 120000 | 検索開始の何 ms 前に最新定義を取得するか |
| METADATA_TIMEOUT_MS | 20000 | ページ読み込み・定義待機それぞれの上限 (ms) |
| METADATA_ATTEMPTS | 3 | Query ID が見つからない場合の定義取得回数（1〜5） |
| KEYWORD | 334 | 完全一致する本文 |
| TOP_N | 30 | 画像の上位順位数（同順位を含む） |
| SPECIAL_RESULT_MS | 334 | 特別掲載の時刻差（符号付き） |
| SPECIAL_RANK | 334 | 特別掲載順位 |
| NEAR_RESULT_MS | 10 | 元HTMLの符号付き時間差による強調表示しきい値（未満） |
| PAGE_COUNT | 20 | 1 ページの要求件数 |
| MAX_PAGES | 30 | 最大取得ページ数 |
| HTTP_TIMEOUT_MS | 20000 | 検索・投稿・転送のタイムアウト |
| READ_ATTEMPTS | 3 | 読み取り処理の一時障害時の最大試行回数 |
| MEDIA_ATTEMPTS | 3 | 公開投稿前のメディアアップロード一時障害時の最大試行回数 |
| RENDER_ATTEMPTS | 3 | PNG 生成の最大試行回数 |
| DELIVERY_ATTEMPTS | 4 | 同じ結果の転送の最大試行回数 |
| RETRY_BASE_MS | 1000 | 指数バックオフの初期待機 |
| RETRY_MAX_DELAY_MS | 10000 | バックオフの上限（Retry-After が長い場合は停止） |
| RENDER_TIMEOUT_MS | 120000 | 一回のローカル描画タイムアウト |
| SETUP_ATTEMPTS | 3 | 依存関係セットアップの最大試行回数 |
| JOB_TIMEOUT_MINUTES | 120 | ジョブ全体の上限（復旧・Artifacts用の時間も確保） |
| PIPELINE_TIMEOUT_MINUTES | 65 | 待機・検索・投稿・画像生成の上限 |
| SETUP_TIMEOUT_MINUTES | 12 | レンダラー準備の上限 |
| RECOVERY_TIMEOUT_MINUTES | 15 | 復旧処理の上限 |
| ARTIFACT_TIMEOUT_MINUTES | 5 | 一回の成果物アップロードの上限 |
| AVATAR_TIMEOUT_MS | 5000 | アバター取得タイムアウト |
| IMAGE_SCALE | 3 | PNG の解像度倍率 |
| ARTIFACT_RETENTION_DAYS | 30 | Artifacts 保持日数 |
| RESULT_SERVER_URL | 空 | HTTPS 受信サーバーのベース URL |
| BUILTIN_CRON_ENABLED | true | GitHub schedule の収集ジョブを有効化（外部・手動は影響なし） |
| PUBLISH_ENABLED | false | X への投稿を有効化 |
| ALLOW_MANUAL_PUBLISH | false | 手動 live 実行時にも投稿を許可 |
| WINNER_TEXT | Today's winner | 優勝者投稿文 |
| TOP_TEXT | Today's top {top} | ランキング投稿文 |
| X_MEDIA_UPLOAD_URL | https://upload.x.com/i/media/upload.json | 許可された画像アップロード URL |
| MEDIA_CHUNK_BYTES | 1048576 | APPEND の分割サイズ（バイト、最大5242880） |

Cron の式は GitHub の仕様上、実行時の環境変数では変えられません。`BUILTIN_CRON_ENABLED=false` で定期収集ジョブをスキップできます。`.github/workflows/collect.yml` の `schedule` を変更してください。基準時刻を変える場合は起動時刻も調整してください。GitHub Actions は標準 macOS 26 (`macos-26`) の単一ジョブで検索から画像投稿・結果転送まで行います。Google Chrome はローカル HTML の描画にのみ使用します。X へのアクセスは Node.js HTTP クライアントで行います。標準ランナーは公開リポジトリでは無料ですが、非公開リポジトリは無料枠の消費に注意してください。外部サーバーの費用は別です。

Secrets:

| Secret | 用途 |
|---|---|
| `X_WEB_BEARER` | 共通の Web API Bearer |
| `X_SEARCH_AUTH_TOKEN` / `X_SEARCH_CSRF_TOKEN` | 検索用アカウントの同一セッションの認証情報 |
| `X_POST_AUTH_TOKEN` / `X_POST_CSRF_TOKEN` | 投稿用アカウントの同一セッションの認証情報（画像アップロード含む） |
| `RESULT_SERVER_TOKEN` | 受信サーバー認証 |

旧 `X_AUTH_TOKEN` / `X_CSRF_TOKEN` は検索専用の互換設定です。新しい検索用の2項目が両方未設定の場合に限り使用します。投稿用は必ず明示的に設定し、同一アカウントで運用する場合も同じ値を投稿用 Secrets に登録してください。投稿設定が不足・不正な場合、検索・集計・転送は継続しますが、投稿は停止し実行失敗として記録します。投稿拒否やレート制限を受けても他方のアカウントで再試行しません。以前共有された認証情報は含めていません。漏洩済みセッションは無効化し、許可された新しい認証情報を使用してください。受信サーバーに X の認証情報を送信しません。

## ローカル

Node.js 22 以上。集計は Node.js 標準機能のみ。公開定義取得と画像生成には別途 Python / Playwright / Chrome が必要。`npm test`。`node collect.mjs YYYY-MM-DD`。現在時刻以前の対象日を指定したときは、当日の検索予定時刻を上限に検索します。過去日の live 投稿は無効です。test の明示的な投稿許可時に限り過去日の投稿テストができます。

HTML・PNG の単独生成（Python 3 / Playwright）:

```sh
python3 -m pip install -r requirements-render.txt
```

```sh
CHROMIUM_PATH=chromium TOP_N=30 IMAGE_SCALE=3 node render.mjs results/2026-12-07.json
# アバターのネットワーク取得なし
node render.mjs results/2026-12-07.json --no-avatars
# macOS の例
CHROMIUM_PATH='/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' node render.mjs results/2026-12-07.json
```

`RESULT_DIR` は出力先のローカル環境変数。入力 JSON は本バージョンのランキング形式 (`rank`, `elapsedMs`, `displayName`, `username`, `avatar`, `source`) を利用します。HTML はエスケープ済みで、ネットワークを遮断した Chromium 内で表だけをキャプチャします。元の HTML の CSS、DOM、文字の折り返しと 3 倍の解像度を維持します。

ローカルの処理を分割する場合:

```sh
node collect.mjs --collect-only YYYY-MM-DD
node finalize.mjs results/YYYY-MM-DD.json
```

`finalize.mjs` は画像生成後、当日・完全ページネーション・投稿許可・非空の集計・明示的なアクセス拒否なしの条件を満たす場合だけ画像付き投稿を試みます。レンダリング失敗時も設定済みの受信サーバーへの JSON/CSV 転送を試みます。

HAR/JSON のオフライン集計（認証情報を読み出し・送信しない）:

```sh
node import.mjs YYYY-MM-DD search.har
node render.mjs results/YYYY-MM-DD.json
```

オフライン集計も同じ基準時刻、開始オフセット、検索予定時刻の上限、絶対時間差の順位を適用します。`IMPORT_RENDER=true` で同時に画像生成できます。本文が含まれない HAR では集計できません。オフライン集計からの投稿は行いません。

### 元画像との一致

- macOS の標準 `Apple Color Emoji` を順位アイコン・名前等のフォールバックに指定。GitHub Actions では `REQUIRE_APPLE_EMOJI=true` を設定し、実際の描画フォントを Chromium DevTools Protocol の `CSS.getPlatformFontsForNode` で確認します。Apple Color Emoji を使用できない場合はレンダリングを停止します。Linux ローカル実行では既定で代替絵文字を許容します。
- macOS 上での実行は未検証。Apple フォントファイルは同梱・配布しません。

- `RANKING_FONT_PATH`: 元の `NotoSansJP-Bold.woff` がある場合に指定（未指定時は Noto Sans JP / Noto Sans CJK JP のローカルフォントで代替）。フォントは画像生成時のブラウザ内だけに読み込ませ、成果物に同梱しません。
- `HTML2CANVAS_PATH`: 元の html2canvas の JavaScript ファイルがある場合に指定。未指定時は Chromium の要素スクリーンショットを使用します。指定時は同じ html2canvas の `scale` オプションで描画します。
- `PYTHON_PATH`: Python 実行ファイル（既定 `python3`）。
- 元の WOFF、html2canvas の正確な版、元ブラウザ/OSのフォントと描画結果が未提供なので、旧画像との完全なピクセル一致は未検証です。

```sh
RANKING_FONT_PATH=/path/to/NotoSansJP-Bold.woff \
HTML2CANVAS_PATH=/path/to/html2canvas.js \
node render.mjs results/2026-12-07.json
```

通常の30行がすべて29pxなら、CSSの表のサイズは589×929px、出力は1767×2787pxです。長い名前等が折り返される場合は元のCSSと同じく高さが伸びます。

## Cloudflare Workers / D1 / R2（推奨の保存先）

セルフホストは不要です。`worker/` に Worker 本体、D1 マイグレーション、Wrangler 設定を同梱しています。既存の Actions 側の `RESULT_SERVER_URL` と `RESULT_SERVER_TOKEN` はそのまま利用できます。

### 初回デプロイ

Cloudflare のアカウントで Workers・D1・R2 を利用可能にしてください（R2 の有効化に支払い情報の登録が必要な場合があります）。Node.js 22 以上を使い、次を実行します。

```sh
cd worker
npx --yes wrangler@4 login
npx --yes wrangler@4 d1 create 334-results
npx --yes wrangler@4 r2 bucket create 334-results
```

D1 作成時に表示される `database_id` を `worker/wrangler.jsonc` 内の `REPLACE_WITH_D1_DATABASE_ID` と置き換えます。既存の同名リソースがある場合は再作成せず、対象の ID とバケット名を確認してください。

```sh
npx --yes wrangler@4 d1 migrations apply 334-results --remote
npx --yes wrangler@4 deploy
npx --yes wrangler@4 secret put RESULT_SERVER_TOKEN
```

トークンには十分長いランダム値を設定します（生成例 `openssl rand -hex 32`）。GitHub Actions の Secret にも同じ値を登録します。初回 deploy から Secret 設定までは Worker は 503 を返すため、認証なしで保存できる状態にはなりません。X の認証情報は Worker に登録しないでください。R2 の公開アクセスも有効にする必要はありません。

GitHub リポジトリの Settings → Secrets and variables → Actions に以下を設定します。

| 種別 | 名前 | 値 |
|---|---|---|
| Variable | RESULT_SERVER_URL | デプロイ時に表示される HTTPS の workers.dev URL（末尾パスなし） |
| Secret | RESULT_SERVER_TOKEN | Worker の Secret と同じ値 |

認証付き疎通確認（実際のトークンを履歴やログに残さないよう、端末の環境変数等で安全に読み込むこと）:

```sh
curl --fail-with-body -H "Authorization: Bearer $RESULT_SERVER_TOKEN" \
  "$RESULT_SERVER_URL/health"
```

`{"ok":true}` なら Worker から D1 と R2 の読み取りができています。次に Actions の手動実行で `mode=test`、`test_publish=false` を選び、テスト結果の保存を確認します。更新時は `worker/` でマイグレーション適用後に再度 `wrangler deploy` します。

### D1 のテーブル

| 本番 | テスト | 内容 |
|---|---|---|
| results | test_results | 日付・実行ID・参加者数・検索完了状態・R2キー・受信日時 |
| rankings | test_rankings | 参加者単位の順位・投稿ID・ユーザーID・符号付き時間差（時刻・絶対時間差は復元可能） |
| posts | test_posts | winner / top の投稿状態・投稿ID・詳細 |
| claims | test_claims | 投稿の重複防止予約（テストは実行スコープ別） |

本番データ・テストデータは同じ D1 データベース内の別テーブルに格納します。画像の BLOB は D1 の行サイズ制限を避けて R2 に保存し、D1 にはキーを格納します。JSON・CSV も R2 に保存します。新規の JSON/CSV（ローカル Artifacts を含む）では `distanceMs` / `distance_ms` と `timeJst` / `time_jst` を省略します。絶対時間差は `abs(elapsedMs)`、投稿時刻は Snowflake の投稿 ID から復元できます。既存の R2 スナップショットは変更しません。更新時は先に Worker をデプロイしてから新しい収集処理を実行してください。

```text
334-results (R2)
  live/YYYY-MM-DD/<runId>/<sha256>/report.json
  live/YYYY-MM-DD/<runId>/<sha256>/ranking.csv
  live/YYYY-MM-DD/<runId>/<sha256>/ranking.png
  test/YYYY-MM-DD/<runId>/<sha256>/report.json
  test/YYYY-MM-DD/<runId>/<sha256>/ranking.csv
  test/YYYY-MM-DD/<runId>/<sha256>/ranking.png
```

画像が未生成の場合 PNG は存在しません。集計結果の確認例:

```sh
npx --yes wrangler@4 d1 execute 334-results --remote \
  --command "SELECT day, run_id, participants, complete, png_key FROM test_results ORDER BY received_at DESC LIMIT 10;"
```

### API と障害時の動作

- `GET /health`: 認証付きの D1 / R2 疎通確認。
- `PUT /results/YYYY-MM-DD` / `PUT /test/results/YYYY-MM-DD`: `{runId, report, csv, png}`。PNG は Base64 または null。パスと report.mode が不一致の場合は拒否。
- `POST /claims/YYYY-MM-DD/{winner|top}`: `{runId}`。本番の同日同種予約は 409。
- `POST /test/claims/YYYY-MM-DD/{winner|top}`: `{runId, claimScope}`。同一テストスコープの同種予約は 409。本番予約とは独立。
- Bearer 認証を必須とし、入力上限（`MAX_BODY_BYTES`、既定・最大20,000,000 bytes）とランキング上限5000件を検証します。Xの認証情報は受信しません。
- R2 の保存成功後に D1 の結果・順位・投稿状態を単一のバッチで確定します。途中失敗時は 503 を返し、既存の転送再試行が機能します。D1 の途中書き込みはロールバックされます。
- 同一 day/run_id の同一ペイロードは 200、内容が異なる場合は 409。競合する内容はダイジェスト別の R2 キーを使うため既存の結果を上書きしません。
- R2 と D1 をまたぐ単一トランザクションはありません。R2 成功後の D1 失敗や競合時に、D1 から参照されないオブジェクトが残る場合があります。同一ペイロード再送で復旧できます。孤立オブジェクトの自動削除は未実装です。
- 旧 `receiver.mjs` はローカル互換テスト用に残しています。本番では起動不要です。旧保存データの移行は自動では行いません。
- 無料プランには CPU、D1/R2 の利用量制限があります。実データでの Worker のCPU時間、最大画像サイズ、Cloudflare 本番環境での通し実行は未検証です。

## 制約と検証

検索・投稿・画像アップロードは実際の X との通信未検証。提供 HAR には CreateTweet のリクエストとメディア metadata の通信はありますが、画像バイナリのアップロード通信そのものがありません。追加提供された画像アップロード通信に基づき INIT (202 JSON) → APPEND (204、本文なし) → FINALIZE (201 JSON、original_md5) に変更しました。提供された通信は JPEG のため PNG での実通信、複数セグメントの実通信は未検証です。リンクを含む投稿が引用表示されるかも未検証です。HTTP 拒否時は停止します。検索用アカウントと投稿用アカウントの Feature 値の差は未検証です。認証済みページへの Actions からのアクセスも未検証です。GitHub の実行遅延、検索反映遅延、検索漏れ、取得上限に留意してください。


## 検証結果

- Node.js のテスト (`npm test`)（定義取得、境界判定、途中保存、再試行、アクセス拒否時の停止、投稿の独立性、レンダリング障害、転送処理）。
- Worker API の互換性、本番・テストの8テーブル分離、競合予約、R2/D1障害、再送を Node.js の SQLite 実体と R2 モックで検証（Cloudflare ランタイム自体は未検証）。
- Linux の Chromium で 1767 × 2787 px のサンプル画像生成に成功。
- macOS ランナー・Apple Color Emoji の実描画、GitHub Actions 実行、実際の X 検索と投稿は未検証。
- バージョンは開発中 `0.1.0` に固定します。


## 障害時の運用（v0.1.0）

- 03:00 JST 起動、単一 macOS 26 ジョブ。ジョブ上限120分、検索から投稿までのステップは65分、復旧15分（変更可）。GitHub のスケジュール・ランナー障害、タイムアウト、強制キャンセルは保証対象外です。
- 公開定義と検索の読み取りは、ネットワーク障害または HTTP 500/502/503/504 の場合のみ、設定回数まで再試行します。401/403/429、未知の定義、認証の問題は回避しません。
- 検索前および各ページ取得後に JSON/CSV を一時ファイルから rename して保存します。プロセスの中断時も同一ランナー内では復旧可能です。完全な検索結果ではないときは画像を生成・保存しても公開投稿しません。検索インデックスの全件性は保証されません。
- 優勝者投稿と画像投稿の予約は独立。画像アップロードの一時障害は公開投稿前に再試行し、公開投稿の予約はアップロード成功後に取得します。CreateTweet の失敗や成否不明な応答は自動再送しません。認証拒否・レート制限を受けた場合も停止します。
- レンダリングは再試行し、最終試行はアバターなしで描画（2回以上の設定時）。Apple Color Emoji の検証は緩めません。配色や寸法を別のテンプレートへ切り替えません。
- 結果転送は同一ペイロードで再試行。同じ実行IDに異なるスナップショットを上書きしません。Cloudflare Worker への転送にも同じ再試行を使います。
- `always()` で最終 Artifacts を保存し、アップロード失敗時は `-backup` を付けて別名で再試行。Job Summary で各ステージの状態を確認できます。
- `workflow_dispatch` の `recovery_run_id` / `recovery_run_attempt` に以前の実行ID・試行番号を入力すると、その Artifacts から画像・転送を復旧できます。バックアップを使う場合は `recovery_backup` を有効にしてください。手動復旧では誤投稿を防ぐため公開投稿はしません。正常に完了した通常実行を自動再送しません。
- 部分結果、レンダリング失敗、認証拒否、メディア失敗、投稿成否不明、保存失敗などは Job Summary と JSON に記録します。受信サーバーが利用不能なら、重複防止の予約ができないため公開投稿は行いません。
- macOS/GitHub上での実行や実際のX通信は未検証です。フォント欠落や外部サービス長期停止時の画像投稿までの完走は保証できません。

### HAR 予備定義

認証済みページと現在の main.js を正常に取得したにもかかわらず、対象の Query ID が存在しない場合に限り、最新定義の取得を `METADATA_ATTEMPTS` 回試行します。全回失敗した操作のみ、2026-12-06 UTC の HAR に記録された HTTP 200 の Query ID・Features の組を `src/har-definitions.mjs` から使用し、使用した操作と採取時刻を記録します。認証エラー、アクセス拒否、レート制限、複数 ID の競合、不正な定義の場合はフォールバックしません。古い定義の有効性は保証されず、API へのアクセス拒否を回避する目的では使用しません。HAR 本体や認証情報はリポジトリに保存しません。
