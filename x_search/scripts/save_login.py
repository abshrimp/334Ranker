import argparse
import sys
from playwright.sync_api import sync_playwright, Error as PlaywrightError
from x_search.errors import SessionError
from x_search.storage import atomic_json, validate_session


def main():
    parser = argparse.ArgumentParser(description='X に手動ログインしてセッションを保存')
    parser.add_argument('--output', default='x_session.json')
    parser.add_argument('--timeout', type=int, default=60000)
    args = parser.parse_args()
    if args.timeout <= 0:
        parser.error('--timeout は正の値にしてください。')
    try:
        with sync_playwright() as p:
            browser = p.chromium.launch(headless=False, timeout=args.timeout)
            try:
                context = browser.new_context(viewport={'width': 1280, 'height': 900},
                                              locale='ja-JP', timezone_id='Asia/Tokyo')
                page = context.new_page()
                response = page.goto('https://x.com/login', wait_until='domcontentloaded', timeout=args.timeout)
                if response and response.status >= 400:
                    raise SessionError(f'ログインページが HTTP {response.status} を返しました。')
                print('ブラウザで X に手動でログインしてください。')
                print('タイムラインが表示されたら、このターミナルで Enter を押してください。')
                input()
                state = validate_session(context.storage_state())
                atomic_json(args.output, state)
                print(f'保存しました: {args.output}')
            finally:
                try:
                    browser.close()
                except PlaywrightError:
                    print('警告: ブラウザの終了処理に失敗しました。', file=sys.stderr)
        return 0
    except (KeyboardInterrupt, EOFError):
        print('ログイン保存を中断しました。', file=sys.stderr)
        return 130
    except SessionError as exc:
        print(f'エラー: {exc}', file=sys.stderr)
    except (PlaywrightError, OSError, ValueError):
        print('エラー: ログイン画面の起動または保存に失敗しました。Chromium と保存先を確認してください。', file=sys.stderr)
    return 1


if __name__ == '__main__':
    sys.exit(main())
