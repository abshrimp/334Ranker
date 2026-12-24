# SSH 検索

Linux VM で検索し、macOS の GitHub Actions で集計・画像生成・投稿・保存を行います。HTTP サーバーは不要です。

## VM の準備

非特権ユーザーで実行します。Google Chrome、Python 3.10+、Xvfb、xauth を用意してください（Ubuntu の例）。

```bash
sudo apt install -y python3-venv xvfb xauth
git clone https://github.com/abshrimp/334Ranker.git ~/334Ranker
cd ~/334Ranker/x_search
python3 -m venv .venv
.venv/bin/python -m pip install -e '.[cdp]'
```

既存環境では clone・venv の作成を省略します。専用 Chrome プロファイルで手動ログインし、ブラウザを正常終了してください。詳細は [x_search README](../x_search/README.md#chrome-直接起動cdp) を参照してください。

## SSH 鍵

Mac などの管理端末で専用鍵を作成します。

```bash
ssh-keygen -t ed25519 -f ~/.ssh/334ranker_actions -N ''
```

VM の `~/.ssh/authorized_keys` に、固定コマンド付き公開鍵を追加します。以下はユーザー ubuntu の例です。パスと公開鍵は実環境に合わせてください。

```text
restrict,command="/usr/bin/xvfb-run -a /home/ubuntu/334Ranker/x_search/.venv/bin/python /home/ubuntu/334Ranker/x_search/scripts/ssh_collect.py --chrome-profile /home/ubuntu/.334ranker-chrome --headed" ssh-ed25519 AAAA... 334ranker-actions
```

専用鍵に任意コマンドの実行権限を付与しないでください。VM の SSH ポートへの接続を許可し、ホスト鍵は信頼済み接続を通じて検証します。非標準ポートの `known_hosts` は `[host]:port` 形式です。

<details>
<summary>旧セッション方式（Patchright）</summary>

[x_search README](../x_search/README.md#セッション方式patchright) に従いセッションを準備し、固定コマンドを以下に変更します。

```text
restrict,command="/home/ubuntu/334Ranker/x_search/.venv/bin/python /home/ubuntu/334Ranker/x_search/scripts/ssh_collect.py --session /home/ubuntu/334Ranker/x_search/x_session.json" ssh-ed25519 AAAA... 334ranker-actions
```

この方式は既定で headless です。画面表示が必要なら xvfb-run -a と --headed を追加します。速報検索には対応しません。

</details>

## GitHub Actions

| 種別 | 名前 | 値 |
| --- | --- | --- |
| Variable | `X_SEARCH_BACKEND` | ssh |
| Variable | `X_SEARCH_SSH_PORT` | 22（任意） |
| Variable | `X_SEARCH_INITIAL_WAIT_JITTER_MS` | 2000（本検索の初期待機への追加 ms 上限、0〜60000） |
| Variable | `X_SEARCH_SCROLL_WAIT_JITTER_MS` | 1000（各スクロールへの追加待機 ms 上限、0〜60000） |
| Variable | `X_SEARCH_SCROLL_PX_JITTER` | 150（スクロール量の減少幅上限 px、0〜1000） |
| Variable | `X_SEARCH_FIRST_SCROLL_JITTER_MS` | 0（最初のスクロール前の追加待機上限 ms、0〜60000） |
| Variable | `X_SEARCH_SCROLL_BATCH_SIZE` | 10（バッチ間休止の間隔、1〜200回） |
| Variable | `X_SEARCH_SCROLL_BATCH_PAUSE_MS` | 0（バッチ間休止 ms、0〜60000） |
| Secret | `X_SEARCH_SSH_HOST` | VM の DNS 名 / IP |
| Secret | `X_SEARCH_SSH_USER` | VM のユーザー |
| Secret | `X_SEARCH_SSH_PRIVATE_KEY` | 専用秘密鍵 |
| Secret | `X_SEARCH_SSH_KNOWN_HOSTS` | 検証済みホスト鍵 |

```bash
gh secret set X_SEARCH_SSH_PRIVATE_KEY < ~/.ssh/334ranker_actions
gh secret set X_SEARCH_SSH_KNOWN_HOSTS < /path/to/verified_known_hosts
gh secret set X_SEARCH_SSH_HOST
gh secret set X_SEARCH_SSH_USER
gh variable set X_SEARCH_BACKEND --body ssh
```

`X_SEARCH_SESSION_JSON` は不要です。Buffer・Cloudflare の認証情報は Actions にのみ配置します。

## 確認・運用

VM での単体確認：

```bash
cd ~/334Ranker/x_search
xvfb-run -a .venv/bin/python -m scripts.collect \
  --chrome-profile "$HOME/.334ranker-chrome" \
  --query '"334"' --max-scroll 0 --ranker
```

Actions の Collect 334 を mode=test・`test_publish`=false・終了済みの対象日で実行し、検索ログと成果物を確認します。

- CDP は headed 固定、ループバック接続のみ。プロファイルを他の Chrome と共有しません。
- Chrome 起動・接続障害は上限付きで再試行。認証失敗、アクセス制限、検索エラーでは停止します。ローカルへの自動切り替えはありません。
- ログイン確認では従来のアカウントボタンに加え、HTTPS の x.com/home または /search 上のホーム・通知リンクと twid / ct0 Cookie の存在（値は取得・記録しない）を組み合わせて判定します。検索直前にログイン済み DOM が見つからなければ最大5秒、250ms間隔で再確認します。明示的な認証・アクセス制限は待たず停止します。
- 速報・本検索は一度の SSH 接続と Chrome 起動で実行します。SSH 接続を基準時刻の5〜12秒前（既定 03:33:48〜03:33:55 JST）からランダムに予定し、速報は03:34:03（既定）と準備完了の遅い方で開始します。本検索の1秒前以降は速報を省略します。時刻は設定・実行遅延により変動します。テストでは速報を省略します。
- NTP の補正値を単調時計に反映します。外部 NTP が利用できない場合は VM の OS 同期状態を確認し、信頼できる時刻源がなければ停止します。
- 同時実行をロックし、VM の処理時間は最大65分。SSH/CDP のセッション異常時は、専用 Chrome プロファイル内の `.ranker-session-*` (権限 0700) にページ情報 `page.json` とスクリーンショット `page.png` を保存します。Actions には保存の成否のみ出力します。画像には個人情報が含まれる場合があるため、VM 上でのみ確認し、不要になったら削除してください。

Actions と VM のコードは互換性のあるバージョンに更新してください。ローカル方式に戻す場合は `X_SEARCH_BACKEND=local` と有効なセッション Secret が必要です。


待機 jitter は負荷分散を目的とする追加待機で、0 の場合は従来動作です。
スクロール量は減少方向にのみ変動し、0 で固定となります。速報の締切を超えるスクロールは行いません。
新しい Actions は設定が 0 でも引数を送信するため、次回の実行前に VM 側の `ssh_collect.py` と collector を更新してください。

### 速報取得の診断

- CDP の速報初回応答待機は本検索の HTTP タイムアウトと独立して30秒（ただし本検索の1秒前まで）です。アクセス制限やログイン異常の停止条件は変更しません。
- 速報が失敗・途中終了した場合、Actions に `Early network` として、対象リクエスト・応答・完了・失敗・その他の GraphQL 通信・loader 不一致の件数、最初の通信までの時間、許可リスト内の通信失敗理由を出力します。URL や認証情報、投稿内容は出力しません。
- 時間に余裕がある場合のみ、専用 Chrome プロファイル内の `.ranker-early-*`（権限0700）に `page.json` と `page.png` を保存します。各 CDP 診断コマンドは最大500msです。個人情報を含む可能性があるため VM 内のみで確認し、不要になったら削除してください。
- 新しい診断イベントを受け取れるよう、Actions 側を更新してから VM 側を更新してください。

Cloudflare のセキュリティチャレンジを検知した場合は、再試行せずに終了します。診断画像と最小限のページ情報は VM の専用 Chrome プロファイル配下の `.ranker-challenge-*` にのみ保存されます。Actions には送信しません。
