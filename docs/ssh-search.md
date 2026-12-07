# SSH 検索

GitHub Actions の macOS ランナーで集計・画像生成・投稿を実行し、検索だけ Linux VM に委譲するオプションです。既存の NDJSON を SSH でストリーミングするため、途中経過・検索開始時刻・完了判定は維持されます。VM に HTTP サーバーは不要です。接続失敗時はローカルにフォールバックしません。アクセス拒否・レート制限時の既存の停止条件も変更しません。

## VM

取得専用の非特権ユーザーを推奨します。以下はそのユーザーで実行する例です。既存の環境で取得できている場合は、その Python 環境とセッションを使用できます。

    git clone https://github.com/abshrimp/334Ranker.git ~/334Ranker
    cd ~/334Ranker
    python3 -m venv .venv
    .venv/bin/python -m pip install -e ./x_search pytest
    .venv/bin/python -m patchright install chrome

必要な OS 依存パッケージ・Chrome は VM に合わせて準備してください。既存の有効な検索セッションを安全に VM の ~/334Ranker/x_session.json に保存し、chmod 600 を実行します。必要なら x_search の README に従って手動ログインします。

Mac で接続専用鍵を生成します。

    ssh-keygen -t ed25519 -f ~/.ssh/334ranker_actions -N ''

VM の ~/.ssh/authorized_keys に、生成した公開鍵を次の形式で追加します。パスは実際の絶対パスに置き換えます。公開鍵の末尾コメントは任意です。

    restrict,command="/home/ranker/334Ranker/.venv/bin/python /home/ranker/334Ranker/x_search/scripts/ssh_collect.py --session /home/ranker/334Ranker/x_session.json" ssh-ed25519 AAAA... 334ranker-actions

VM のコマンドは固定し、クライアントからパスや任意コマンドを指定できないようにしています。既定は headless です。既存の VM が仮想ディスプレイを必要とする場合は、管理者が固定コマンドを xvfb-run -a で起動し、末尾に --headed を追加できます。VM の時計を NTP で同期してください。定時取得前に外部 NTP で UTC を校正し、単調時計に反映します。外部 NTP に到達できない場合は timedatectl の NTPSynchronized が yes の場合のみ OS 時刻を使用します。Actions は NTP が使えない場合に HTTPS Date を補助に用い、利用できなければ VM に時刻管理を委ねます。OS の時計を書き換える権限は不要です。VM 側のコードは Actions 側と互換なコミットに更新してください。専用鍵には一般のログイン鍵を使わないでください。SSH ポートへの接続には VM のネットワーク設定が必要です。

## Optional: direct Google Chrome (CDP, without Playwright at runtime)

Use a dedicated existing Chrome profile that you signed into manually and are authorized to use. Do not use this backend to bypass account restrictions. On login failure, API error, challenge, or access denial it stops without retry or fallback. Close all Chrome windows using that profile before collecting.

On the VM:

    cd ~/334Ranker/x_search
    .venv/bin/python -m pip install 'websocket-client>=1.8,<2'
    # Optional local smoke test (Xvfb installed, profile already signed in):
    xvfb-run -a .venv/bin/python -m scripts.collect --chrome-profile "$HOME/.334ranker-chrome" --query '"334"' --max-scroll 0 --ranker

For SSH, replace only the fixed command of the existing dedicated key in authorized_keys (adjust paths to your VM):

    restrict,command="/usr/bin/xvfb-run -a /home/ubuntu/334Ranker/x_search/.venv/bin/python /home/ubuntu/334Ranker/x_search/scripts/ssh_collect.py --chrome-profile /home/ubuntu/.334ranker-chrome --headed" ssh-ed25519 AAAA... 334ranker-actions

No change to GitHub secrets or workflow variables is required. Chrome runs headed on Xvfb with a random loopback-only CDP port; do not expose the port. No session JSON is needed in this mode. The profile must not be in use by another browser. No screenshots and no Playwright/Patchright runtime calls in CDP mode. Startup/CDP connection failures before navigating to X are retried up to READ_ATTEMPTS; account, access and search failures are never retried. Live early/final searches reuse one browser, tab and WebSocket. Legacy session mode skips the early snapshot. The existing local/SSH session-file backend remains available. Use the same profile only for the authorized account, and do not attempt collection while the account is restricted.

## GitHub Actions

Repository Settings > Secrets and variables > Actions:

| 種別 | 名前 | 内容 |
|---|---|---|
| Variable | X_SEARCH_BACKEND | ssh（設定前は local） |
| Variable | X_SEARCH_SSH_PORT | 22（任意） |
| Secret | X_SEARCH_SSH_HOST | VM の公開 DNS 名または IP |
| Secret | X_SEARCH_SSH_USER | VM の専用ユーザー |
| Secret | X_SEARCH_SSH_PRIVATE_KEY | 専用秘密鍵ファイルの内容 |
| Secret | X_SEARCH_SSH_KNOWN_HOSTS | 独立した経路で検証済みの VM ホスト公開鍵（known_hosts 形式） |

ホスト鍵は VM の /etc/ssh/ssh_host_ed25519_key.pub と既存の信頼済み SSH 接続等で確認してください。非標準ポートでは known_hosts のホスト欄を [host]:port にします。未検証の ssh-keyscan 出力だけを信頼しないでください。

例（Mac の GitHub CLI、リポジトリルートから）:

    gh secret set X_SEARCH_SSH_PRIVATE_KEY < ~/.ssh/334ranker_actions
    gh secret set X_SEARCH_SSH_KNOWN_HOSTS < /path/to/verified_known_hosts
    gh secret set X_SEARCH_SSH_HOST
    gh secret set X_SEARCH_SSH_USER
    gh variable set X_SEARCH_BACKEND --body ssh

SSH モードでは X_SEARCH_SESSION_JSON は不要です。VM に Buffer や D1 の認証情報を配置する必要もありません。既存の投稿関連の Secrets はそのまま維持してください。

## 確認

Collect 334 の workflow_dispatch で mode=test、test_publish=false、終了済みの対象日を指定します。ログに Backend: ssh、検索開始・進捗・完了が出ること、JSON/PNG の Artifact が生成されることを確認します。本番運用前に VM からの切断・失敗時に順位投稿が抑止されることも確認してください。

SSH ではローカルのスクリーンショット Artifact を生成しません。VM は単一セッションの同時実行をロックし、リモートプロセスの最大実行時間を 65 分に制限します。接続断後に VM のプロセスが残る場合もタイムアウトで終了します。従来の方式へ戻すには X_SEARCH_BACKEND を local に戻します。
