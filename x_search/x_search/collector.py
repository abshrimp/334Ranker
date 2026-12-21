import asyncio
import logging
import json
import random
import shutil
import tempfile
import time
from pathlib import Path
from contextlib import asynccontextmanager
from uuid import uuid4
from urllib.parse import quote, urlsplit
from patchright.async_api import async_playwright, Error as PatchrightError, TimeoutError as PatchrightTimeout
from .clock import now_ms
from .config import CollectorConfig, wait_with_jitter, scroll_with_jitter, scroll_pause_ms
from .errors import AccessError, ChallengeError, CollectionError, ResponseError, SessionError, TransientError, ScrollGuard
from .parser import parse_search_timeline, timeline_instructions, pagination_status
from .storage import load_session, has_valid_session_cookie

log = logging.getLogger(__name__)


def check_status(status):
    if status == 401:
        raise SessionError('HTTP 401: 再ログインしてください。')
    if status in (403, 429):
        raise AccessError(f'HTTP {status}: アクセス制限のため停止しました。自動再試行しません。')
    if status in (408, 500, 502, 503, 504):
        raise TransientError(f'HTTP {status}: 一時的な通信エラー。')
    if status >= 400:
        raise ResponseError(f'HTTP {status}: 予期しない応答。')


def is_challenge(response):
    return response is not None and response.headers.get('cf-mitigated', '').lower() == 'challenge'


async def observe_challenge(capture, on_status=None, *, sleep=None):
    """Passive test diagnostics only: no clicks, reloads, or search retries."""
    sleep = sleep or asyncio.sleep
    if on_status is not None:
        on_status('challenge-observing')
    for elapsed in (5, 10, 15):
        await sleep(5)
        await capture(f'challenge-{elapsed:02d}s')


def is_login_url(url):
    path = urlsplit(url).path.rstrip('/')
    return path in ('/login', '/i/flow/login', '/account/access') or path.startswith('/i/flow/')


def is_transient_browser_error(exc):
    return isinstance(exc, PatchrightTimeout) or any(s in str(exc) for s in (
        'ERR_CONNECTION_RESET', 'ERR_CONNECTION_TIMED_OUT', 'ERR_TIMED_OUT',
        'ERR_NETWORK_CHANGED', 'ERR_INTERNET_DISCONNECTED', 'ERR_CONNECTION_CLOSED',
        'ERR_NAME_NOT_RESOLVED',
    ))


async def wait_for_start(start_at_ms, *, now=None, sleep=None):
    now = now or (lambda: now_ms())
    sleep = sleep or asyncio.sleep
    while True:
        remaining = start_at_ms - now()
        if remaining <= 0:
            return
        await sleep(min(remaining / 1000, 1.0))


async def prepare_session(page, config, on_status=None):
    """Use the normal signed-in home page, without issuing a search."""
    if on_status is not None:
        on_status('login-check')
    response = await page.goto('https://x.com/home', wait_until='domcontentloaded', timeout=config.timeout_ms)
    if response:
        if is_challenge(response):
            raise ChallengeError(f'HTTP {response.status}: Cloudflare のセキュリティ検証を検出しました。')
        check_status(response.status)
    if is_login_url(page.url):
        raise SessionError('ログインまたはアカウント確認画面に移動しました。', detail='browser-login-required' if urlsplit(page.url).path.rstrip('/') in ('/login', '/i/flow/login') else 'account-verification')
    try:
        await page.get_by_test_id('SideNav_AccountSwitcher_Button').wait_for(state='visible', timeout=config.timeout_ms)
    except PatchrightTimeout as exc:
        if is_login_url(page.url):
            raise SessionError('ログインまたはアカウント確認画面に移動しました。', detail='browser-login-required' if urlsplit(page.url).path.rstrip('/') in ('/login', '/i/flow/login') else 'account-verification') from exc
        raise TransientError('ログイン済みの画面を確認できませんでした。') from exc
    if is_login_url(page.url):
        raise SessionError('ログインまたはアカウント確認画面に移動しました。', detail='browser-login-required' if urlsplit(page.url).path.rstrip('/') in ('/login', '/i/flow/login') else 'account-verification')
    if on_status is not None:
        on_status('browser-ready')
    if config.start_at_ms is not None and config.start_at_ms > now_ms():
        if on_status is not None:
            on_status('waiting-for-start')
        await wait_for_start(config.start_at_ms)
    if is_login_url(page.url):
        raise SessionError('待機中にログイン状態が失効しました。', detail='browser-login-required' if urlsplit(page.url).path.rstrip('/') in ('/login', '/i/flow/login') else 'account-verification')


async def apply_storage_state(context, state, *, overwrite=False):
    """launch_persistent_context has no storage_state option; restore it manually."""
    cookies = state.get('cookies') or []
    if cookies:
        await context.add_cookies(cookies)
    origins = {}
    for origin in state.get('origins') or []:
        if isinstance(origin, dict) and isinstance(origin.get('origin'), str):
            items = {i['name']: i['value'] for i in origin.get('localStorage') or []
                     if isinstance(i, dict) and isinstance(i.get('name'), str) and isinstance(i.get('value'), str)}
            if items:
                origins[origin['origin']] = items
    if origins:
        # On explicit reinjection, replace existing keys once per origin/tab.
        # Later navigation must not overwrite localStorage changes made by the site.
        if overwrite:
            marker = json.dumps('x-search-reinject-' + uuid4().hex)
            restore = (
                ' if (sessionStorage.getItem(' + marker + ')) return;'
                ' for (const [k, v] of Object.entries(s)) localStorage.setItem(k, v);'
                ' sessionStorage.setItem(' + marker + ', "1");')
        else:
            restore = (' for (const [k, v] of Object.entries(s))'
                       ' if (localStorage.getItem(k) === null) localStorage.setItem(k, v);')
        await context.add_init_script(
            '(() => { const s = ' + json.dumps(origins) + '[location.origin];'
            ' if (!s) return; try {' + restore + ' } catch (e) {} })();')


async def capture_search_page(page, directory, name, on_status=None):
    if not directory or page is None:
        return
    try:
        url = urlsplit(page.url)
        # Do not capture login, account verification, DMs or any other pages.
        if url.hostname != 'x.com' or url.path.rstrip('/') != '/search':
            if on_status is not None:
                on_status('screenshot-skipped')
            return
        dest = Path(directory)
        dest.mkdir(parents=True, exist_ok=True)
        # Mask account/sidebar, message drawer, all tweet content and input fields.
        # Keep the search layout and error messages visible.
        masks = [page.locator(selector) for selector in (
            'header', '[data-testid="sidebarColumn"]', '[data-testid="DMDrawer"]',
            'article', '[data-testid="cellInnerDiv"]:has([data-testid="tweet"])',
            'input', 'textarea', '[contenteditable="true"]', '[role="dialog"]',
            '[data-testid="SideNav_AccountSwitcher_Button"]',
            '[data-testid="UserCell"]', '[data-testid="toast"]',
        )]
        await page.screenshot(path=str(dest / (name + '.png')), mask=masks,
                              mask_color='#777777', timeout=5000, animations='disabled')
        if on_status is not None:
            on_status('screenshot-saved')
    except Exception:
        # Diagnostic capture must not change the search outcome.
        if on_status is not None:
            on_status('screenshot-skipped')


@asynccontextmanager
async def profile_directory(config):
    if config.profile_dir is None:
        path = tempfile.mkdtemp(prefix='x-search-profile-')
        try:
            yield path
        finally:
            shutil.rmtree(path, ignore_errors=True)
        return

    # flock is supported by the Linux/macOS runners. Keep the lock file in place:
    # unlinking it would let a second process lock a different inode.
    import fcntl
    path = Path(config.profile_dir).expanduser().resolve()
    path.mkdir(mode=0o700, parents=True, exist_ok=True)
    with (path / '.x-search.lock').open('a') as lock:
        deadline = time.monotonic() + config.profile_lock_timeout_sec
        while True:
            try:
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
                break
            except BlockingIOError:
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    raise TransientError('永続プロファイルのロック取得がタイムアウトしました。')
                await asyncio.sleep(min(remaining, 0.1))
        # Closing the file releases the lock even on errors or cancellation.
        yield str(path)


async def _attempt(p, config, state, on_progress=None, on_status=None):
    if on_status is not None:
        on_status('browser-start')
    async with profile_directory(config) as profile_dir:
        return await _attempt_in_profile(p, config, state, profile_dir, on_progress, on_status)


async def _attempt_in_profile(p, config, state, profile_dir, on_progress=None, on_status=None):
    collected = {}
    pending = set()
    failures = []
    received = 0
    exhausted = False
    response_lock = asyncio.Lock()
    context = None
    page = None
    listening = False
    capture_prefix = f'{time.time_ns()}-{uuid4().hex[:8]}' if config.screenshot_dir else None

    async def capture(stage):
        if capture_prefix is not None:
            await capture_search_page(page, config.screenshot_dir, f'{capture_prefix}-{stage}', on_status)

    async def handle_response(resp):
        async with response_lock:
            await process_response(resp)

    async def process_response(resp):
        nonlocal received, exhausted
        try:
            check_status(resp.status)
            try:
                data = await asyncio.wait_for(resp.json(), config.response_timeout_ms / 1000)
            except asyncio.TimeoutError as exc:
                raise TransientError('検索レスポンスの読み込みがタイムアウトしました。') from exc
            except PatchrightError as exc:
                if is_transient_browser_error(exc):
                    raise TransientError('検索レスポンスの取得中に一時的な通信エラーが発生しました。') from exc
                raise ResponseError('検索レスポンスを読み込めません。') from exc
            except ValueError as exc:
                raise ResponseError('検索レスポンスを JSON として読み込めません。') from exc
            if isinstance(data, dict) and data.get('errors'):
                raise ResponseError('検索 API がエラーを返しました。ログイン状態・アクセス制限を確認してください。')
            if timeline_instructions(data) is None:
                raise ResponseError('検索レスポンスの構造が想定と異なります。')
            received += 1
            for tweet in parse_search_timeline(data):
                if tweet.get('id_str'):
                    collected[tweet['id_str']] = tweet
            status = pagination_status(timeline_instructions(data))
            if status is not None:
                exhausted = status
            if on_progress is not None:
                on_progress(list(collected.values()), received, exhausted)
        except CollectionError as exc:
            failures.append(exc)
        except Exception:
            failures.append(ResponseError('検索レスポンスの処理中に予期しないエラーが発生しました。'))

    def on_response(resp):
        url = urlsplit(resp.url)
        if url.hostname == 'x.com' and config.endpoint_keyword in url.path:
            if on_status is not None:
                on_status('http-response', source='search-timeline', httpStatus=resp.status)
            try:
                if is_challenge(resp):
                    raise ChallengeError(f'HTTP {resp.status}: Cloudflare のセキュリティ検証を検出しました。')
                check_status(resp.status)
            except CollectionError as exc:
                failures.append(exc)
                return
            task = asyncio.create_task(handle_response(resp))
            pending.add(task)
            task.add_done_callback(pending.discard)

    def check_failures():
        if failures:
            # Permanent failures take priority over retryable ones.
            raise next((e for e in failures if not isinstance(e, TransientError)), failures[0])
        if is_login_url(page.url):
            raise SessionError('ログインまたはアカウント確認画面に移動しました。手動で確認してください。', detail='browser-login-required' if urlsplit(page.url).path.rstrip('/') in ('/login', '/i/flow/login') else 'account-verification')

    try:
        context = await p.chromium.launch_persistent_context(
            user_data_dir=profile_dir,
            channel='chrome',
            headless=config.headless,
            no_viewport=True,
            timeout=config.timeout_ms,
            **config.extra_context_args,
        )
        if config.profile_dir is None:
            await apply_storage_state(context, state)
        else:
            if config.force_storage_state or not has_valid_session_cookie(await context.cookies()):
                await apply_storage_state(context, load_session(config.session_path), overwrite=config.force_storage_state)
            if on_status is not None:
                on_status('session-validated')
        page = context.pages[0] if context.pages else await context.new_page()
        page.set_default_timeout(config.timeout_ms)
        if config.start_at_ms is not None or config.verify_home_before_search:
            await prepare_session(page, config, on_status)
        page.on('response', on_response)
        listening = True
        url = f'https://x.com/search?q={quote(config.query)}&src=typed_query&f=live'
        if on_status is not None:
            on_status('page-open', startedAtMs=now_ms())
        response = await page.goto(url, wait_until='domcontentloaded', timeout=config.timeout_ms)
        if response and on_status is not None:
            on_status('http-response', source='navigation', httpStatus=response.status)
        await capture('01-navigation')
        if is_challenge(response):
            raise ChallengeError(f'HTTP {response.status}: Cloudflare のセキュリティ検証を検出しました。')
        check_failures()
        if response:
            check_status(response.status)
        await page.wait_for_timeout(wait_with_jitter(config.initial_wait_ms, config.initial_wait_jitter_ms))
        await capture('02-initial')
        check_failures()
        guard = ScrollGuard(len(collected))
        for i in range(config.max_scroll):
            if (exhausted and not pending) or guard.reason():
                break
            pause = scroll_pause_ms(config, i)
            wait = None
            if pause:
                wait = wait_with_jitter(config.scroll_wait_ms, config.scroll_wait_jitter_ms)
                if time.monotonic() + (pause + wait) / 1000 >= guard.deadline:
                    break
                await page.wait_for_timeout(pause)
                check_failures()
                if (exhausted and not pending) or guard.reason() or time.monotonic() + wait / 1000 >= guard.deadline:
                    break
            await page.mouse.wheel(0, scroll_with_jitter(config.scroll_px, config.scroll_px_jitter))
            await page.wait_for_timeout(wait if wait is not None else wait_with_jitter(config.scroll_wait_ms, config.scroll_wait_jitter_ms))
            await capture(f'03-scroll-{i + 1:03d}')
            check_failures()
            guard.observe(len(collected), bool(pending))
            log.debug('スクロール %d/%d: %d 件', i + 1, config.max_scroll, len(collected))
            if on_status is not None:
                on_status('scroll', current=i + 1, total=config.max_scroll, count=len(collected))
        # Stop accepting responses, but finish every response already observed.
        page.remove_listener('response', on_response)
        listening = False
        if pending:
            await asyncio.gather(*tuple(pending))
        check_failures()
        if not received:
            raise TransientError('SearchTimeline の正常な応答を受信できませんでした。')
        guard.require_complete(exhausted)
        await capture('04-finished')
        return list(collected.values())
    except ChallengeError:
        # Stop accepting and parsing search data even if the browser navigates.
        if listening:
            page.remove_listener('response', on_response)
            listening = False
        tasks = tuple(pending)
        for task in tasks:
            task.cancel()
        if tasks:
            await asyncio.gather(*tasks, return_exceptions=True)
        if config.screenshot_dir and page is not None:
            await capture('challenge-00s')
            await observe_challenge(capture, on_status)
        raise
    except CollectionError:
        await capture('05-error')
        raise
    except PatchrightError as exc:
        await capture('05-error')
        if page is not None:
            check_failures()
        if is_transient_browser_error(exc):
            raise TransientError('ブラウザ操作中に一時的な通信エラーまたはタイムアウトが発生しました。') from exc
        raise CollectionError('ブラウザ操作に失敗しました。Chrome の導入・設定・起動状態を確認してください。') from exc
    finally:
        if listening:
            try:
                page.remove_listener('response', on_response)
            except Exception:
                log.warning('レスポンス監視の解除に失敗しました。')
        tasks = tuple(pending)
        for task in tasks:
            task.cancel()
        if tasks:
            await asyncio.gather(*tasks, return_exceptions=True)
        for resource in (context,):
            if resource is not None:
                try:
                    await asyncio.wait_for(resource.close(), config.timeout_ms / 1000)
                except (PatchrightError, asyncio.TimeoutError):
                    log.warning('ブラウザリソースの終了処理に失敗しました。')


async def collect(config: CollectorConfig, on_progress=None, on_status=None) -> list[dict]:
    state = None
    if config.profile_dir is None:
        state = load_session(config.session_path)
        if on_status is not None:
            on_status('session-validated')
    async with async_playwright() as p:
        delay = config.retry_base_sec
        for attempt in range(config.max_retries + 1):
            try:
                if on_progress is not None:
                    on_progress([], 0, False)
                if on_status is not None:
                    on_status('attempt', current=attempt + 1, total=config.max_retries + 1)
                return await _attempt(p, config, state, on_progress, on_status)
            except TransientError as exc:
                if attempt >= config.max_retries:
                    raise TransientError(f'{exc} リトライ上限に達しました。') from exc
                pause = min(config.retry_max_sec, delay * random.uniform(1, 1.25))
                log.warning('%s %.1f 秒後に再試行 (%d/%d)', exc, pause, attempt + 1, config.max_retries)
                if on_status is not None:
                    on_status('retry', seconds=round(pause, 1))
                await asyncio.sleep(pause)
                delay = min(config.retry_max_sec, delay * 2)
