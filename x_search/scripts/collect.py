import argparse
import asyncio
import json
import logging
import re
import sys
from x_search import CollectorConfig, collect
from x_search.errors import CollectionError
from x_search.storage import atomic_json


def main():
    parser = argparse.ArgumentParser(description='X search timeline collector')
    parser.add_argument('--query', required=True)
    parser.add_argument('--session', default='x_session.json')
    parser.add_argument('--chrome-profile', help='Existing, manually signed-in dedicated Chrome profile; direct CDP backend')
    parser.add_argument('--profile-dir', help='Dedicated persistent Patchright profile (opt-in)')
    parser.add_argument('--profile-lock-timeout', type=int, default=30)
    parser.add_argument('--force-storage-state', action='store_true')
    parser.add_argument('--initial-wait-jitter', type=int, default=CollectorConfig.initial_wait_jitter_ms)
    parser.add_argument('--scroll-wait-jitter', type=int, default=CollectorConfig.scroll_wait_jitter_ms)
    parser.add_argument('--scroll-px-jitter', type=int, default=CollectorConfig.scroll_px_jitter)
    parser.add_argument('--first-scroll-jitter', type=int, default=CollectorConfig.first_scroll_jitter_ms)
    parser.add_argument('--scroll-batch-size', type=int, default=CollectorConfig.scroll_batch_size)
    parser.add_argument('--scroll-batch-pause', type=int, default=CollectorConfig.scroll_batch_pause_ms)
    parser.add_argument('--verify-home-before-search', action='store_true')
    parser.add_argument('--chrome-binary', default='google-chrome')
    parser.add_argument('--headless', action='store_true')
    parser.add_argument('--max-scroll', type=int, default=100)
    parser.add_argument('--scroll-wait', type=int, default=2500)
    parser.add_argument('--scroll-px', type=int, default=3000)
    parser.add_argument('--output', default='-')
    parser.add_argument('--max-retries', type=int, default=2)
    parser.add_argument('--retry-base', type=float, default=2.0)
    parser.add_argument('--retry-max', type=float, default=15.0)
    parser.add_argument('--timeout', type=int, default=60000)
    parser.add_argument('--response-timeout', type=int, default=15000)
    parser.add_argument('--initial-wait', type=int, default=5000)
    parser.add_argument('--verbose', action='store_true')
    parser.add_argument('--screenshot-dir', help='Save redacted search-page diagnostic PNGs (optional)')
    parser.add_argument('--start-at-ms', type=int, help='Prepare login and wait until this UNIX timestamp (milliseconds) before searching')
    parser.add_argument('--early-at-ms', type=int, help='Early paginated snapshot, direct CDP only')
    parser.add_argument('--ranker', action='store_true', help='Emit NDJSON progress and final status for 334Ranker')
    args = parser.parse_args()
    if args.chrome_profile and (args.profile_dir is not None or args.force_storage_state or args.profile_lock_timeout != 30):
        parser.error('Persistent Patchright profile options are not supported by CDP.')
    logging.basicConfig(level=logging.DEBUG if args.verbose else logging.INFO,
                        format='%(levelname)s: %(message)s', stream=sys.stderr)
    def status(code, **fields):
        if args.ranker:
            print(json.dumps({'type': 'status', 'code': code, **fields}, allow_nan=False), flush=True)

    try:
        config = CollectorConfig(query=args.query, session_path=args.session,
            headless=args.headless, max_scroll=args.max_scroll, scroll_wait_ms=args.scroll_wait,
            scroll_px=args.scroll_px, max_retries=args.max_retries, retry_base_sec=args.retry_base,
            retry_max_sec=args.retry_max, timeout_ms=args.timeout,
            response_timeout_ms=args.response_timeout, initial_wait_ms=args.initial_wait, start_at_ms=args.start_at_ms, screenshot_dir=args.screenshot_dir, early_at_ms=args.early_at_ms,
            profile_dir=args.profile_dir, profile_lock_timeout_sec=args.profile_lock_timeout,
            force_storage_state=args.force_storage_state, initial_wait_jitter_ms=args.initial_wait_jitter,
            scroll_wait_jitter_ms=args.scroll_wait_jitter, scroll_px_jitter=args.scroll_px_jitter, first_scroll_jitter_ms=args.first_scroll_jitter,
            scroll_batch_size=args.scroll_batch_size, scroll_batch_pause_ms=args.scroll_batch_pause,
            verify_home_before_search=args.verify_home_before_search)
    except ValueError as exc:
        parser.error(str(exc))
    try:
        from pathlib import Path
        if args.output != '-' and Path(args.output).resolve() == Path(args.session).resolve():
            raise CollectionError('出力先にセッションファイルを指定できません。')
        if args.ranker and args.output != '-':
            raise CollectionError('--ranker は標準出力専用です。')
        pages, exhausted = 0, False
        def progress(rows, count, complete):
            nonlocal pages, exhausted
            pages, exhausted = count, complete
            print(json.dumps({'type': 'progress', 'tweets': rows, 'pages': count, 'exhausted': False}, ensure_ascii=False, allow_nan=False), flush=True)
        def early_snapshot(rows, count):
            if args.ranker:
                print(json.dumps({'type':'early','tweets':rows,'pages':count}, ensure_ascii=False, allow_nan=False), flush=True)
        if args.chrome_profile:
            if args.screenshot_dir:
                raise CollectionError('CDP backend does not support diagnostic screenshots.')
            from x_search.cdp_collector import collect_cdp
            tweets = collect_cdp(config, args.chrome_profile, args.chrome_binary,
                                 on_progress=progress if args.ranker else None,
                                 on_status=status if args.ranker else None, on_early=early_snapshot)
        else:
            if args.early_at_ms is not None:
                status('early-skipped', detail='unsupported-backend')
            tweets = asyncio.run(collect(config, on_progress=progress if args.ranker else None,
                                         on_status=status if args.ranker else None))
        if args.ranker:
            print(json.dumps({'type': 'final', 'tweets': tweets, 'pages': pages, 'exhausted': exhausted}, ensure_ascii=False, allow_nan=False), flush=True)
        elif args.output == '-':
            print(json.dumps(tweets, ensure_ascii=False, indent=2, allow_nan=False))
        else:
            atomic_json(args.output, tweets)
            print(f'{len(tweets)} tweets -> {args.output}', file=sys.stderr)
        if not tweets:
            logging.warning('正常な検索応答でしたが、抽出可能な投稿は 0 件です。')
        return 0
    except KeyboardInterrupt:
        print('中断しました。', file=sys.stderr)
        return 130
    except CollectionError as exc:
        match = re.match(r'^HTTP (\d{3}):', str(exc))
        kind = {'SessionError': 'session-error', 'AccessError': 'access-error', 'ChallengeError': 'challenge-error', 'TransientError': 'transient-error', 'ResponseError': 'response-error', 'IncompleteSearchError': 'incomplete-search-error'}.get(type(exc).__name__, 'collection-error')
        detail = getattr(exc, 'detail', None)
        if type(exc).__name__ == 'ChromeStartupError':
            kind = 'startup-error'
        elif detail == 'profile-in-use':
            kind = 'profile-busy-error'
        status(kind, **({'httpStatus': int(match.group(1))} if match else {}), **({'detail': detail} if detail else {}))
        print(f'エラー: {exc}', file=sys.stderr)
    except (OSError, ValueError):
        status('output-error')
        print('エラー: ファイル出力または JSON 変換に失敗しました。', file=sys.stderr)
    except Exception:
        status('unexpected-error')
        print('エラー: 予期しない処理エラーが発生しました。設定と依存関係を確認してください。', file=sys.stderr)
    return 1


if __name__ == '__main__':
    sys.exit(main())
