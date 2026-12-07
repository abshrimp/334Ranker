import argparse
import sys
import time
from urllib.parse import urlsplit
from playwright.sync_api import sync_playwright, Error as PlaywrightError
from x_search.errors import SessionError
from x_search.storage import atomic_json, validate_session


def main():
    parser = argparse.ArgumentParser(description='自分のローカル Chrome の X セッションを保存')
    parser.add_argument('--cdp', default='http://127.0.0.1:9222')
    parser.add_argument('--output', default='x_session.json')
    parser.add_argument('--extend-days', type=int, default=0)
    parser.add_argument('--timeout', type=int, default=10000)
    args = parser.parse_args()
    if args.extend_days < 0 or args.timeout <= 0:
        parser.error('--extend-days は 0 以上、--timeout は正の値にしてください。')
    try:
        url = urlsplit(args.cdp)
        if url.scheme not in ('http', 'ws', 'https', 'wss') or url.hostname not in ('localhost', '127.0.0.1', '::1') or url.username or url.password:
            parser.error('--cdp は自分のローカル Chrome の接続先に限定してください。')
        with sync_playwright() as p:
            browser = p.chromium.connect_over_cdp(args.cdp, timeout=args.timeout)
            if not browser.contexts:
                raise SessionError('Chrome のブラウザコンテキストが見つかりません。')
            context = browser.contexts[0]
            cookies = context.cookies('https://x.com')
            state = validate_session({'cookies': cookies, 'origins': []})
            if args.extend_days:
                for c in cookies:
                    if c.get('expires', -1) == -1:
                        c['expires'] = time.time() + args.extend_days * 86400
            atomic_json(args.output, state)
            print(f'保存しました: {args.output}（{len(cookies)} Cookie）')
            # The browser belongs to the user; stop Playwright, not Chrome.
        return 0
    except KeyboardInterrupt:
        print('中断しました。', file=sys.stderr)
        return 130
    except SessionError as exc:
        print(f'エラー: {exc}', file=sys.stderr)
    except (PlaywrightError, OSError, ValueError):
        print('エラー: ローカル Chrome への接続または保存に失敗しました。Chrome の起動設定と保存先を確認してください。', file=sys.stderr)
    return 1


if __name__ == '__main__':
    sys.exit(main())
