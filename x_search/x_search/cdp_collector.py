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
import time
from urllib.parse import quote, urlsplit
from urllib.request import build_opener, ProxyHandler

from .errors import AccessError, ChallengeError, CollectionError, ResponseError, SessionError, TransientError
from .parser import timeline_instructions, parse_search_timeline, pagination_status

def check_status(status, headers=None):
    if any(k.lower() == 'cf-mitigated' and str(v).lower() == 'challenge'
           for k, v in (headers or {}).items()):
        raise ChallengeError(f'HTTP {status}: security challenge; stopped')
    if status == 401:
        raise SessionError('HTTP 401: login required')
    if status in (403, 429):
        raise AccessError(f'HTTP {status}: access restricted; stopped')
    if status >= 400:
        raise ResponseError(f'HTTP {status}: unexpected response; stopped')

def login_url(url):
    u = urlsplit(url)
    path = u.path.rstrip('/')
    return u.hostname == 'x.com' and (path in ('/login', '/account/access') or path.startswith('/i/flow/'))

def decode_body(body):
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
    return parse_search_timeline(data), pagination_status(instructions)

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

def page_target(profile, process, timeout):
    """Read Chrome's random loopback port, never connect to a remote debugger."""
    marker = profile / 'DevToolsActivePort'
    opener = build_opener(ProxyHandler({}))
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        if process.poll() is not None:
            raise CollectionError('Chrome exited; close other windows using this profile')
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
    raise CollectionError('Chrome CDP startup timed out')

class SearchEvents:
    def __init__(self, cdp, config, progress, status):
        self.cdp, self.config = cdp, config
        self.progress, self.status = progress, status
        self.pending = {}
        self.rows = {}
        self.pages = 0
        self.exhausted = False
        self.searching = False
        self.main_frame = None

    def handle(self, event):
        method, p = event.get('method'), event.get('params', {})
        if method == 'Page.frameNavigated':
            frame = p.get('frame', {})
            if not frame.get('parentId'):
                self.main_frame = frame.get('id')
                if login_url(frame.get('url', '')):
                    raise SessionError('Chrome moved to login or account verification')
        elif method == 'Network.responseReceived':
            response = p.get('response', {})
            url = urlsplit(response.get('url', ''))
            is_document = p.get('type') == 'Document' and (self.main_frame is None or p.get('frameId') == self.main_frame)
            is_search = self.searching and url.hostname == 'x.com' and self.config.endpoint_keyword in url.path
            if not (is_document or is_search):
                return
            if is_document and url.hostname != 'x.com':
                raise SessionError('Unexpected main document origin; stopped')
            code = int(response['status'])
            if self.status:
                self.status('http-response', source='search-timeline' if is_search else 'navigation', httpStatus=code)
            check_status(code, response.get('headers'))
            if is_search:
                self.pending[p['requestId']] = time.monotonic()
        elif method == 'Network.loadingFailed' and p.get('requestId') in self.pending:
            raise ResponseError('Search response did not finish loading')
        elif method == 'Network.loadingFinished' and p.get('requestId') in self.pending:
            del self.pending[p['requestId']]
            body = self.cdp.call('Network.getResponseBody', {'requestId': p['requestId']})
            rows, exhausted = decode_body(body)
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

def signed_in(cdp):
    result = cdp.call('Runtime.evaluate', {
        'expression': "location.hostname === 'x.com' && !!document.querySelector('[data-testid=\"SideNav_AccountSwitcher_Button\"]')",
        'returnByValue': True})
    return result.get('result', {}).get('value') is True

def run_search(cdp, config, on_progress=None, on_status=None):
    status = on_status or (lambda *a, **kw: None)
    for domain in ('Page', 'Network', 'Runtime'):
        cdp.call(domain + '.enable')
    events = SearchEvents(cdp, config, on_progress, status)
    status('login-check')
    navigate(cdp, 'https://x.com/home')
    end = time.monotonic() + config.timeout_ms/1000
    while True:
        events.pump(0.25)
        if signed_in(cdp):
            break
        if time.monotonic() >= end:
            raise SessionError('Signed-in home page not confirmed; log in manually')
    status('browser-ready')
    if config.start_at_ms and config.start_at_ms > time.time_ns()//1000000:
        status('waiting-for-start')
        while config.start_at_ms > time.time_ns()//1000000:
            events.pump(min(0.5, max(0, (config.start_at_ms-time.time_ns()//1000000)/1000)))
    events.pump(0)
    if not signed_in(cdp):
        raise SessionError('Session no longer confirmed')
    events.searching = True
    status('page-open', startedAtMs=time.time_ns()//1000000)
    navigate(cdp, 'https://x.com/search?q='+quote(config.query)+'&src=typed_query&f=live')
    events.pump(config.initial_wait_ms/1000)
    for i in range(config.max_scroll):
        if events.exhausted and not events.pending:
            break
        cdp.call('Input.dispatchMouseEvent', {'type':'mouseWheel','x':500,'y':450,'deltaX':0,'deltaY':config.scroll_px})
        events.pump(config.scroll_wait_ms/1000)
        status('scroll', current=i+1, total=config.max_scroll, count=len(events.rows))
    end = time.monotonic()+config.response_timeout_ms/1000
    while events.pending and time.monotonic()<end:
        events.pump(0.25)
    events.pump(0)
    if events.pending or not events.pages:
        raise ResponseError('No confirmed complete search response')
    return list(events.rows.values())

def collect_cdp(config, profile, binary='google-chrome', on_progress=None, on_status=None):
    try:
        import websocket
    except ImportError as exc:
        raise CollectionError('Install websocket-client for the CDP backend') from exc
    profile = Path(profile).expanduser().resolve(strict=True)
    if not profile.is_dir() or not (profile/'Local State').is_file():
        raise SessionError('Use an existing dedicated Chrome profile; sign in manually first')
    if config.headless:
        raise CollectionError('Direct CDP backend requires headed Chrome')
    # The operator must close Chrome before starting. Never attach to a running
    # profile, steal its port, remove its locks or kill an unrelated process.
    if (profile/'SingletonLock').is_symlink() or (profile/'SingletonLock').exists():
        raise CollectionError('Chrome profile is locked; close the existing browser first')
    marker = profile/'DevToolsActivePort'
    marker.unlink(missing_ok=True)
    status = on_status or (lambda *a, **kw: None)
    status('attempt', current=1, total=1)
    status('browser-start')
    process = subprocess.Popen([binary, '--user-data-dir='+str(profile),
        '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0',
        '--no-first-run', '--no-default-browser-check', 'about:blank'],
        stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    ws = None
    cdp = None
    try:
        url = page_target(profile, process, config.timeout_ms/1000)
        ws = websocket.create_connection(url, timeout=config.timeout_ms/1000,
                                         suppress_origin=True, http_no_proxy=['127.0.0.1'])
        cdp = CDP(ws, config.response_timeout_ms/1000, websocket.WebSocketTimeoutException)
        return run_search(cdp, config, on_progress, status)
    except websocket.WebSocketException as exc:
        raise CollectionError('Chrome CDP connection failed') from exc
    finally:
        if cdp is not None and process.poll() is None:
            try:
                # Browser.close can close the socket before replying.
                cdp.call('Browser.close')
            except CollectionError:
                pass
        if ws is not None:
            ws.close(timeout=1)
        try:
            process.wait(timeout=5)
        except subprocess.TimeoutExpired:
            process.terminate()
            try:
                process.wait(timeout=5)
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait()
