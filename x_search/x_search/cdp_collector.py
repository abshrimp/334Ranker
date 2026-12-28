"""Direct Google Chrome / CDP collector. No Playwright or browser impersonation.

Use only a dedicated profile that the operator has already signed into normally.
Stop on login, access restrictions, challenges, or unrecognized responses.
"""
import base64
from collections import deque
import json
import os
from pathlib import Path
import subprocess
import socket
import shutil
import time
import tempfile
from urllib.parse import quote, urlsplit
from urllib.request import build_opener, ProxyHandler

from .clock import now_ms
from .config import wait_with_jitter, scroll_with_jitter, scroll_pause_ms
from .errors import AccessError, ChallengeError, CollectionError, ResponseError, SessionError, TransientError, ScrollGuard
from .parser import timeline_instructions, parse_search_timeline, pagination_status


class TimelineNotFound(ResponseError):
    """A search timeline returned 404 without an access challenge."""


def check_status(status, headers=None):
    if any(k.lower() == 'cf-mitigated' and str(v).lower() == 'challenge'
           for k, v in (headers or {}).items()):
        raise ChallengeError(f'HTTP {status}: security challenge; stopped')
    if status == 401:
        raise SessionError('HTTP 401: login required')
    if status in (403, 429):
        raise AccessError(f'HTTP {status}: access restricted; stopped')
    if status in (500, 502, 503, 504):
        raise TransientError(f'HTTP {status}: temporary response failure')
    if status >= 400:
        raise ResponseError(f'HTTP {status}: unexpected response; stopped')


def login_url(url):
    u = urlsplit(url)
    path = u.path.rstrip('/')
    return u.hostname == 'x.com' and (path in ('/login', '/account/access') or path.startswith('/i/flow/'))


def decode_body(body, *, include_cursor_only=False):
    try:
        raw = body['body']
        if body.get('base64Encoded'):
            raw = base64.b64decode(raw, validate=True).decode('utf-8')
        data = json.loads(raw)
    except (KeyError, TypeError, ValueError) as exc:
        raise ResponseError('Invalid search JSON') from exc
    if isinstance(data, dict) and data.get('errors'):
        raise ResponseError('Search API reported an error; check account and access status')
    instructions = timeline_instructions(data)
    if instructions is None:
        raise ResponseError('Unrecognized search response structure')
    rows = parse_search_timeline(data)
    exhausted = pagination_status(instructions)
    cursor_only = bool(instructions) and not rows and exhausted is False and all(
        isinstance(inst, dict) and (inst.get('type') or inst.get('__typename')) == 'TimelineReplaceEntry'
        and (inst.get('entry') or {}).get('content', {}).get('cursorType', (inst.get('entry') or {}).get('content', {}).get('cursor_type')) in ('Top', 'Bottom')
        for inst in instructions
    )
    return (rows, exhausted, cursor_only) if include_cursor_only else (rows, exhausted)


class CDP:
    def __init__(self, ws, timeout, timeout_error):
        self.ws = ws
        self.timeout = timeout
        self.timeout_error = timeout_error
        self.counter = 0
        self.events = deque()

    def receive(self, timeout):
        self.ws.settimeout(max(0.01, timeout))
        try:
            return json.loads(self.ws.recv())
        except self.timeout_error:
            return None
        except Exception as exc:
            raise CollectionError('Chrome CDP connection interrupted') from exc

    def call(self, method, params=None):
        self.counter += 1
        ident = self.counter
        try:
            self.ws.send(json.dumps({'id': ident, 'method': method, 'params': params or {}}))
        except Exception as exc:
            raise CollectionError('Chrome CDP connection interrupted') from exc
        end = time.monotonic() + self.timeout
        while time.monotonic() < end:
            item = self.receive(end - time.monotonic())
            if item is None:
                break
            if item.get('id') == ident:
                if 'error' in item:
                    raise ResponseError('Chrome CDP command failed: ' + method)
                return item.get('result', {})
            if 'method' in item:
                self.events.append(item)
        raise TransientError('Chrome CDP command timed out: ' + method)

    def next_event(self, timeout):
        if self.events:
            return self.events.popleft()
        return self.receive(timeout)

    def dispatch(self, **params):
        """Send an Input.dispatchMouseEvent command."""
        self.call('Input.dispatchMouseEvent', params)


class ChromeStartupError(TransientError):
    def __init__(self, detail):
        self.detail = detail
        super().__init__('Chrome startup failed: '+detail)


class ChromeConfigurationError(CollectionError):
    def __init__(self, detail):
        self.detail = detail
        super().__init__('Chrome configuration error: '+detail)


class ProfileBusy(CollectionError):
    detail = 'profile-in-use'


def check_profile_lock(profile):
    lock = profile/'SingletonLock'
    if not lock.is_symlink():
        if lock.exists():
            raise ProfileBusy('Unknown Chrome profile lock; inspect manually')
        return
    try:
        host, pid = os.readlink(lock).rsplit('-', 1)
        if host != socket.gethostname() or int(pid) <= 1:
            raise ValueError()
        os.kill(int(pid), 0)
    except ProcessLookupError:
        # Chrome itself can reclaim a stale local lock. Never unlink a lock here.
        return
    except (ValueError, OSError) as exc:
        raise ProfileBusy('Cannot verify Chrome profile lock') from exc
    raise ProfileBusy('Chrome profile is in use; close the browser first')


def page_target(profile, process, timeout):
    """Read Chrome's random loopback port, never connect to a remote debugger."""
    marker = profile / 'DevToolsActivePort'
    opener = build_opener(ProxyHandler({}))
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        if process.poll() is not None:
            raise ChromeStartupError('chrome-exited')
        try:
            port = int(marker.read_text().splitlines()[0])
            if not 1 <= port <= 65535:
                raise ValueError()
            with opener.open(f'http://127.0.0.1:{port}/json/list', timeout=1) as response:
                targets = json.load(response)
            for target in targets:
                ws = target.get('webSocketDebuggerUrl', '')
                u = urlsplit(ws)
                if (target.get('type') == 'page' and u.scheme == 'ws'
                    and u.hostname == '127.0.0.1' and u.port == port
                    and u.path.startswith('/devtools/page/') and not u.username and not u.password):
                    return ws
        except (OSError, ValueError, IndexError, TypeError):
            pass
        time.sleep(0.1)
    raise ChromeStartupError('startup-timeout')


class EarlyNetworkDiagnostic:
    """Observe request lifecycle without changing collection or access handling."""
    def __init__(self):
        self.started = time.monotonic()
        self.requests = set()
        self.responses = set()
        self.finished = set()
        self.failed = set()
        self.other_graphql = set()
        self.loader_mismatch = set()
        self.failure = 'none'
        self.first_request_ms = None
        self.first_response_ms = None

    def elapsed(self):
        return max(0, round((time.monotonic() - self.started) * 1000))

    def observe(self, method, p, endpoint, loader):
        rid = p.get('requestId')
        if not rid:
            return
        if method in ('Network.requestWillBeSent', 'Network.responseReceived'):
            key = 'request' if method == 'Network.requestWillBeSent' else 'response'
            url = urlsplit(p.get(key, {}).get('url', ''))
            if url.hostname not in ('x.com', 'api.x.com') or p.get('type') == 'Preflight':
                return
            if loader is not None and p.get('loaderId') != loader:
                if url.path.rsplit('/', 1)[-1] in (endpoint, 'SearchByRawQuery'):
                    self.loader_mismatch.add(rid)
                return
            if url.path.rsplit('/', 1)[-1] not in (endpoint, 'SearchByRawQuery'):
                if '/graphql/' in url.path:
                    self.other_graphql.add(rid)
                return
            if key == 'request':
                self.requests.add(rid)
                if self.first_request_ms is None:
                    self.first_request_ms = self.elapsed()
            else:
                self.responses.add(rid)
                if self.first_response_ms is None:
                    self.first_response_ms = self.elapsed()
        elif rid in self.requests or rid in self.responses:
            if method == 'Network.loadingFinished':
                self.finished.add(rid)
            elif method == 'Network.loadingFailed':
                self.failed.add(rid)
                # Do not export raw CDP error text, URL, headers or request IDs.
                error = p.get('errorText')
                known = {'net::ERR_TIMED_OUT', 'net::ERR_CONNECTION_RESET',
                         'net::ERR_CONNECTION_CLOSED', 'net::ERR_CONNECTION_TIMED_OUT',
                         'net::ERR_INTERNET_DISCONNECTED', 'net::ERR_NETWORK_CHANGED',
                         'net::ERR_ABORTED', 'net::ERR_NAME_NOT_RESOLVED',
                         'net::ERR_BLOCKED_BY_CLIENT'}
                self.failure = ('blocked' if p.get('blockedReason') else
                                error if error in known else 'other')

    def summary(self):
        return dict(requests=len(self.requests), responses=len(self.responses),
                    finished=len(self.finished), failed=len(self.failed),
                    otherGraphql=len(self.other_graphql),
                    loaderMismatch=len(self.loader_mismatch), failure=self.failure,
                    elapsedMs=self.elapsed(), firstRequestMs=self.first_request_ms,
                    firstResponseMs=self.first_response_ms)


class SearchEvents:
    def __init__(self, cdp, config, progress, status):
        self.cdp, self.config = cdp, config
        self.progress, self.status = progress, status
        self.pending = {}
        self.rows = {}
        self.pages = 0
        self.exhausted = False
        self.cursor_only = False
        self.searching = False
        self.main_frame = None
        self.loader = None
        self.first_only = False
        self.diagnostic = None

    def handle(self, event):
        method, p = event.get('method'), event.get('params', {})
        if self.diagnostic is not None:
            self.diagnostic.observe(method, p, self.config.endpoint_keyword, self.loader)
        if method == 'Page.frameNavigated':
            frame = p.get('frame', {})
            if not frame.get('parentId'):
                self.main_frame = frame.get('id')
                if login_url(frame.get('url', '')):
                    raise SessionError('Chrome moved to login or account verification', detail='browser-login-required' if urlsplit(frame.get('url', '')).path.rstrip('/') in ('/login', '/i/flow/login') else 'account-verification')
        elif method == 'Network.responseReceived':
            response = p.get('response', {})
            url = urlsplit(response.get('url', ''))
            is_document = p.get('type') == 'Document' and (self.main_frame is None or p.get('frameId') == self.main_frame)
            is_search = (
                self.searching
                and url.hostname in ('x.com', 'api.x.com')
                and url.path.rsplit('/', 1)[-1] in (self.config.endpoint_keyword, 'SearchByRawQuery')
                and p.get('type') != 'Preflight'
            )
            if not (is_document or is_search):
                return
            if is_document and url.hostname != 'x.com':
                raise SessionError('Unexpected main document origin; stopped')
            code = int(response['status'])
            if self.status:
                self.status('http-response', source='search-timeline' if is_search else 'navigation', httpStatus=code)
            try:
                check_status(code, response.get('headers'))
            except ResponseError as exc:
                if is_search and code == 404:
                    if self.first_only or (self.loader and p.get('loaderId') != self.loader):
                        return
                    raise TimelineNotFound(str(exc)) from exc
                raise
            except TransientError:
                # A frozen early snapshot ignores late temporary search failures only.
                # Account restrictions and challenges still propagate.
                if self.first_only and is_search:
                    return
                raise
            if is_search and (self.loader is None or p.get('loaderId') == self.loader) and not self.first_only:
                self.pending[p['requestId']] = time.monotonic()
        elif method == 'Network.loadingFailed' and p.get('requestId') in self.pending:
            del self.pending[p['requestId']]
            if not p.get('blockedReason') and p.get('errorText') in (
                'net::ERR_TIMED_OUT', 'net::ERR_CONNECTION_RESET',
                'net::ERR_CONNECTION_CLOSED', 'net::ERR_CONNECTION_TIMED_OUT',
                'net::ERR_INTERNET_DISCONNECTED', 'net::ERR_NETWORK_CHANGED',
            ):
                raise TransientError('Temporary search response loading failure')
            raise ResponseError('Search response did not finish loading')
        elif method == 'Network.loadingFinished' and p.get('requestId') in self.pending:
            del self.pending[p['requestId']]
            body = self.cdp.call('Network.getResponseBody', {'requestId': p['requestId']})
            rows, exhausted, self.cursor_only = decode_body(body, include_cursor_only=True)
            if self.first_only:
                return
            for row in rows:
                if row.get('id_str'):
                    self.rows[row['id_str']] = row
            self.pages += 1
            if exhausted is not None:
                self.exhausted = exhausted
            if self.progress:
                self.progress(list(self.rows.values()), self.pages, self.exhausted)

    def pump(self, seconds):
        end = time.monotonic() + max(0, seconds)
        while self.cdp.events or time.monotonic() < end:
            if any(time.monotonic()-t > self.config.response_timeout_ms/1000 for t in self.pending.values()):
                raise TransientError('Search response timed out')
            event = self.cdp.next_event(min(0.25, max(0.01, end-time.monotonic())))
            if event is not None:
                self.handle(event)


def navigate(cdp, url):
    result = cdp.call('Page.navigate', {'url': url})
    if result.get('errorText'):
        raise ResponseError('Chrome navigation failed')
    return result.get('loaderId')


def session_state(cdp):
    result = cdp.call('Runtime.evaluate', {
        'expression': """({url: location.href, title: document.title,
            ready: document.readyState,
            retryVisible: !!document.querySelector('[data-testid="retry"], [data-testid="error-detail"]'),
            progressVisible: !!document.querySelector('[role="progressbar"]'),
            account: !!document.querySelector('[data-testid="SideNav_AccountSwitcher_Button"]'),
            homeLink: !!document.querySelector('a[href="/home"]'),
            notificationsLink: !!document.querySelector('a[href="/notifications"]'),
            userCookie: document.cookie.split(';').some(c => c.trim().startsWith('twid=')),
            csrfCookie: document.cookie.split(';').some(c => c.trim().startsWith('ct0='))
            })""",
        'returnByValue': True})
    value = result.get('result', {}).get('value')
    return value if isinstance(value, dict) else {}


def signed_in(cdp):
    state = session_state(cdp)
    url = state.get('url', '')
    if login_url(url):
        path = urlsplit(url).path.rstrip('/')
        detail = 'browser-login-required' if path in ('/login', '/i/flow/login') else 'account-verification'
        raise SessionError('Chrome moved to login or account verification', detail=detail)
    u = urlsplit(url)
    if u.scheme != 'https' or u.hostname != 'x.com':
        return False
    if state.get('account') is True:
        return True
    # The current X UI may omit every data-testid attribute. Require both
    # authenticated navigation signals and cookie-name presence, not values.
    return (u.path.rstrip('/') in ('/home', '/search')
            and state.get('ready') in ('interactive', 'complete')
            and all(state.get(key) is True for key in
                    ('homeLink', 'notificationsLink', 'userCookie', 'csrfCookie')))


def confirm_session(cdp, events, status, timeout=5.0):
    """Wait for a transient DOM reload; never retry explicit access restrictions."""
    end = time.monotonic() + timeout
    events.pump(0)
    if signed_in(cdp):
        return
    status('session-recheck')
    while time.monotonic() < end:
        events.pump(min(0.25, max(0, end - time.monotonic())))
        if signed_in(cdp):
            events.pump(0)
            status('session-recovered')
            return
    raise SessionError('Session no longer confirmed', detail='browser-session-unconfirmed')


def save_session_diagnostic(cdp, profile, status, detail, prefix='.ranker-session-'):
    """Keep sensitive page contents on the VM, never in Actions output."""
    try:
        directory = Path(tempfile.mkdtemp(prefix=prefix, dir=profile))
        state = session_state(cdp)
        u = urlsplit(state.get('url', ''))
        # Never persist URL credentials, query strings or fragments.
        metadata = {'url': u.scheme + '://' + (u.hostname or '') + u.path,
                    'title': state.get('title'), 'ready': state.get('ready'),
                    'account': state.get('account'), 'detail': detail,
                    'retryVisible': state.get('retryVisible'), 'progressVisible': state.get('progressVisible'),
                    **{key: state.get(key) for key in ('homeLink', 'notificationsLink', 'userCookie', 'csrfCookie')}}
        (directory / 'page.json').write_text(json.dumps(metadata, ensure_ascii=False), encoding='utf-8')
        image = cdp.call('Page.captureScreenshot', {'format': 'png'})
        png = base64.b64decode(image['data'], validate=True)
        if not png.startswith(b'\x89PNG\r\n\x1a\n'):
            raise ValueError('invalid PNG')
        (directory / 'page.png').write_bytes(png)
        status('screenshot-saved')
    except Exception:
        # Diagnostic failure must never replace the original session failure.
        status('screenshot-skipped')


def save_early_diagnostic(cdp, profile, status, detail, deadline_ms):
    # Two CDP calls (state and screenshot), each bounded to 500 ms.
    # Do not start capture when close to the final-search safety margin.
    if deadline_ms - now_ms() < 2000:
        status('screenshot-skipped')
        return
    original = cdp.timeout
    try:
        cdp.timeout = min(original, 0.5)
        save_session_diagnostic(cdp, profile, status, detail, prefix='.ranker-early-')
    finally:
        cdp.timeout = original


def wait_until(events, at_ms):
    while at_ms is not None and at_ms > now_ms():
        events.pump(min(0.25, max(0, (at_ms-now_ms())/1000)))


# ---------------------------------------------------------------------------
# Input synthesis: bezier path, coordinate noise, overshoot, step interval,
# mouse move, click, wheel scroll.
# ---------------------------------------------------------------------------

def plan_pointer_moves(config, rng, start, goal):
    """Generate a bezier-interpolated pointer path with optional noise and overshoot.

    config fields (all optional, with safe defaults):
      bezier_enabled       bool   default True
      noise_enabled        bool   default False
      overshoot_enabled    bool   default False
      seed                 int    default random
      steps_min, steps_max int    default 12..32
      control_offset_px    int    default 24
      noise_px             int    default 2
      overshoot_px         int    default 12
      step_wait_min_ms     int    default 4
      step_wait_max_ms     int    default 18
    """
    get = lambda k, d: getattr(config, k, d)
    x0, y0 = start
    x1, y1 = goal
    offset = get('control_offset_px', 24) if get('bezier_enabled', True) else 0
    cx = (x0 + x1) / 2 + (rng.randint(-offset, offset) if offset else 0)
    cy = (y0 + y1) / 2 + (rng.randint(-offset, offset) if offset else 0)
    steps_min = max(2, get('steps_min', 12))
    steps_max = max(steps_min, get('steps_max', 32))
    steps = rng.randint(steps_min, steps_max)
    moves = []
    for i in range(1, steps + 1):
        t = i / steps
        if i == steps:
            x, y = goal
        else:
            x = (1 - t) ** 2 * x0 + 2 * (1 - t) * t * cx + t * t * x1
            y = (1 - t) ** 2 * y0 + 2 * (1 - t) * t * cy + t * t * y1
            noise = get('noise_px', 2) if get('noise_enabled', False) else 0
            if noise:
                x += rng.randint(-noise, noise)
                y += rng.randint(-noise, noise)
        delay = rng.randint(get('step_wait_min_ms', 4), get('step_wait_max_ms', 18))
        moves.append((round(x, 3), round(y, 3), delay))
    if get('overshoot_enabled', False):
        over = rng.randint(4, max(4, get('overshoot_px', 12)))
        moves.append((x1 + over, y1, get('step_wait_min_ms', 4)))
        moves.append((x1, y1, get('step_wait_min_ms', 4)))
    return moves


def move_pointer(cdp, config, rng, current, goal):
    """Dispatch a synthesized pointer path from current to goal via CDP."""
    for x, y, delay_ms in plan_pointer_moves(config, rng, current, goal):
        cdp.dispatch(type='mouseMoved', x=x, y=y)
        current = (x, y)
        if delay_ms:
            time.sleep(delay_ms / 1000)
    return current


def click_point(cdp, x, y):
    """Synthesize a left-button click at (x, y)."""
    cdp.dispatch(type='mousePressed', x=x, y=y, button='left', clickCount=1)
    cdp.dispatch(type='mouseReleased', x=x, y=y, button='left', clickCount=1)


def start_search(cdp, events, config, status, code):
    events.searching = True
    if code == 'early-page-open':
        events.diagnostic = EarlyNetworkDiagnostic()
    status(code, startedAtMs=now_ms())
    events.loader = navigate(cdp, 'https://x.com/search?q='+quote(config.query)+'&src=typed_query&f=live')
    if not events.loader:
        raise ResponseError('Search navigation did not return a document loader')


def scroll_search(cdp, events, config, status, deadline=None):
    """Bound both phases; only final collection requires a confirmed end.

    Each wheel event is preceded by a synthesized pointer move into the
    timeline column so the scroll target is stable across layouts. The
    pointer starts at a neutral position and is moved once before scrolling.
    """
    guard = ScrollGuard(len(events.rows))
    bottom_idle = 0
    rng = getattr(config, 'rng', None) or __import__('random').Random(getattr(config, 'seed', None))
    # Neutral start, then move into the timeline column (center-ish of viewport).
    current = (80, 120)
    for i in range(config.max_scroll):
        if (events.exhausted and not events.pending) or guard.reason():
            break
        pause = scroll_pause_ms(config, i) / 1000
        wait = wait_with_jitter(config.scroll_wait_ms, config.scroll_wait_jitter_ms) / 1000
        limit = min(guard.deadline, deadline) if deadline is not None else guard.deadline
        if time.monotonic() + pause + wait >= limit:
            break
        if pause:
            # Continue observing network errors during the cooldown.
            events.pump(pause)
            if (events.exhausted and not events.pending) or guard.reason() or time.monotonic() + wait >= limit:
                break
        if i == 0:
            current = move_pointer(cdp, config, rng, current, (500, 450))
            if time.monotonic() + wait >= limit:
                break
        delta = scroll_with_jitter(config.scroll_px, config.scroll_px_jitter)
        cdp.dispatch(type='mouseWheel', x=current[0], y=current[1], deltaX=0, deltaY=delta)
        if deadline is not None:
            wait = min(wait, max(0, deadline - time.monotonic()))
        events.pump(wait)
        guard.observe(len(events.rows), bool(events.pending))
        status('scroll', current=i+1, total=config.max_scroll, count=len(events.rows))
        if not events.exhausted and getattr(events, 'cursor_only', False) and events.rows and not events.pending and guard.idle:
            result = cdp.call('Runtime.evaluate', {'expression': '''(() => {
                const e = document.scrollingElement;
                return !!e && e.scrollHeight - e.clientHeight - e.scrollTop <= 2
                    && !document.querySelector('[role="progressbar"], [data-testid="retry"]');
            })()''', 'returnByValue': True})
            bottom_idle = bottom_idle + 1 if result.get('result', {}).get('value') is True else 0
            if bottom_idle >= 3:
                events.exhausted = True
                status('pagination-end', reason='cursor-only-at-bottom', count=len(events.rows))
                break
        else:
            bottom_idle = 0
    return guard


def run_search(cdp, config, on_progress=None, on_status=None, on_early=None, profile=None):
    status = on_status or (lambda *a, **kw: None)
    for domain in ('Page', 'Network', 'Runtime'):
        cdp.call(domain + '.enable')
    events = SearchEvents(cdp, config, None, status)
    status('login-check')
    navigate(cdp, 'https://x.com/home')
    end = time.monotonic() + config.timeout_ms/1000
    while True:
        events.pump(0.25)
        if signed_in(cdp):
            break
        if time.monotonic() >= end:
            raise SessionError('Signed-in home page not confirmed; log in manually', detail='browser-session-unconfirmed')
    status('browser-ready')
    if config.early_at_ms is not None:
        early_deadline_ms = config.start_at_ms - 1000
        if now_ms() < config.early_at_ms and now_ms() < early_deadline_ms:
            status('waiting-for-start')
            wait_until(events, min(config.early_at_ms, early_deadline_ms))
        if now_ms() < early_deadline_ms:
            confirm_session(cdp, events, status)
        # A late browser startup can still collect the early snapshot as long
        # as the final-search safety margin has not been reached.
        if now_ms() >= early_deadline_ms:
            status('early-skipped', detail='late-start')
        else:
            reason = None
            try:
                start_search(cdp, events, config, status, 'early-page-open')
                # Stop early pagination before the scheduled final navigation.
                deadline = time.monotonic()+max(0,(config.start_at_ms-now_ms()-1000)/1000)
                end = min(time.monotonic()+config.early_response_timeout_ms/1000, deadline)
                while not events.pages and time.monotonic()<end:
                    events.pump(min(0.25,max(0,end-time.monotonic())))
                if not events.pages:
                    reason = 'no-response'
                else:
                    scroll_search(cdp, events, config, status, deadline)
                    while events.pending and time.monotonic()<deadline:
                        events.pump(min(0.25,max(0,deadline-time.monotonic())))
            except (TransientError, TimelineNotFound):
                # Early collection is optional. Do not retry it or suppress
                # access/session/challenge or unexpected response errors.
                reason = 'temporary-failure'
            # Freeze even an empty snapshot; keep observing access restrictions.
            events.first_only = True
            events.pending.clear()
            if reason:
                status('early-partial' if events.pages else 'early-skipped', detail=reason)
                diagnostic = getattr(events, 'diagnostic', None)
                if diagnostic is not None:
                    status('early-network-diagnostic', **diagnostic.summary())
                if profile is not None:
                    save_early_diagnostic(cdp, profile, status, reason, early_deadline_ms)
            if events.pages and on_early:
                on_early(list(events.rows.values()), events.pages)
    # Even if startup missed the early slot, never start final search before its scheduled time.
    if config.start_at_ms and config.start_at_ms > now_ms():
        status('waiting-for-start')
        wait_until(events, config.start_at_ms)
    confirm_session(cdp, events, status)
    # Same Chrome, same tab and same WebSocket. A new document loader separates phases.
    final = SearchEvents(cdp, config, on_progress, status)
    final.main_frame = events.main_frame
    try:
        return collect_final(cdp, final, config, status)
    except TimelineNotFound:
        if not config.max_retries:
            raise
        delay = min(config.retry_base_sec, config.retry_max_sec)
        status('retry', seconds=delay)
        time.sleep(delay)
        # Keep validated posts, but require fresh pagination from the new document.
        fresh = SearchEvents(cdp, config, on_progress, status)
        fresh.main_frame = final.main_frame
        fresh.rows.update(final.rows)
        def report_progress(rows, pages, exhausted):
            on_progress(rows, final.pages + pages, exhausted)
        if on_progress:
            fresh.progress = report_progress
        return collect_final(cdp, fresh, config, status)


def collect_final(cdp, final, config, status):
    start_search(cdp, final, config, status, 'page-open')
    final.pump(wait_with_jitter(config.initial_wait_ms, config.initial_wait_jitter_ms) / 1000)
    guard = scroll_search(cdp, final, config, status)
    end = time.monotonic()+config.response_timeout_ms/1000
    while final.pending and time.monotonic()<end:
        final.pump(0.25)
    final.pump(0)
    if final.pending or not final.pages:
        raise ResponseError('No confirmed complete search response')
    guard.require_complete(final.exhausted)
    return list(final.rows.values())


def close_chrome(process, ws, cdp):
    if cdp is not None and process.poll() is None:
        try:
            cdp.call('Browser.close')
        except CollectionError:
            pass
    if ws is not None:
        try:
            ws.close(timeout=1)
        except Exception:
            pass
    try:
        process.wait(timeout=5)
    except subprocess.TimeoutExpired:
        process.terminate()
        try:
            process.wait(timeout=5)
        except subprocess.TimeoutExpired:
            process.kill()
            process.wait(timeout=5)


def open_chrome(profile, binary, config, websocket):
    check_profile_lock(profile)
    marker = profile/'DevToolsActivePort'
    marker.unlink(missing_ok=True)
    try:
        process = subprocess.Popen([binary, '--user-data-dir='+str(profile),
            '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0',
            '--no-first-run', '--no-default-browser-check', 'about:blank'],
            stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    except (FileNotFoundError, PermissionError) as exc:
        raise ChromeConfigurationError('missing-binary') from exc
    except OSError as exc:
        raise ChromeStartupError('chrome-exited') from exc
    ws = None
    cdp = None
    try:
        url = page_target(profile, process, config.timeout_ms/1000)
        ws = websocket.create_connection(url, timeout=config.timeout_ms/1000,
                                         suppress_origin=True, http_no_proxy=['127.0.0.1'])
        cdp = CDP(ws, config.response_timeout_ms/1000, websocket.WebSocketTimeoutException)
        return process, ws, cdp
    except BaseException as exc:
        close_chrome(process, ws, cdp)
        if isinstance(exc, (websocket.WebSocketException, OSError)):
            raise ChromeStartupError('cdp-connect') from exc
        raise


def start_with_retry(start, config, status, sleep=time.sleep):
    delay = config.retry_base_sec
    for attempt in range(1, config.max_retries+2):
        status('attempt', current=attempt, total=config.max_retries+1)
        status('browser-start')
        try:
            return start()
        except ChromeStartupError as exc:
            if attempt > config.max_retries:
                raise
            status('retry', seconds=delay, detail=exc.detail)
            sleep(delay)
            delay = min(config.retry_max_sec, delay*2)


def collect_cdp(config, profile, binary='google-chrome', on_progress=None, on_status=None, on_early=None):
    try:
        import websocket
    except ImportError as exc:
        raise CollectionError('Install websocket-client for the CDP backend') from exc
    profile = Path(profile).expanduser().resolve(strict=True)
    if not profile.is_dir() or not (profile/'Local State').is_file():
        raise SessionError('Use an existing dedicated Chrome profile; sign in manually first', detail='browser-profile-missing')
    if config.headless:
        raise CollectionError('Direct CDP backend requires headed Chrome')
    if not os.environ.get('DISPLAY'):
        raise ChromeConfigurationError('missing-display')
    if not shutil.which(binary):
        raise ChromeConfigurationError('missing-binary')
    status = on_status or (lambda *a, **kw: None)
    process, ws, cdp = start_with_retry(lambda:open_chrome(profile,binary,config,websocket),config,status)
    try:
        # Startup retries end before the first X navigation. Only a final timeline 404 can reopen search once.
        rows = run_search(cdp, config, on_progress, status, on_early, profile=profile)
        time.sleep(3)
        return rows
    except ChallengeError:
        # Keep diagnostics private on the VM; do not navigate, retry, or solve the challenge.
        save_session_diagnostic(cdp, profile, status, 'cloudflare-challenge', prefix='.ranker-challenge-')
        raise
    except SessionError as exc:
        save_session_diagnostic(cdp, profile, status, exc.detail)
        raise
    finally:
        close_chrome(process, ws, cdp)
