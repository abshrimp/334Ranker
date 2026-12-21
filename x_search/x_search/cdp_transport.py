"""Shared CDP transport and local debugger discovery; no site-specific behavior."""
from collections import deque
import json
import time
from urllib.parse import urlsplit
from urllib.request import build_opener, ProxyHandler

from .errors import CollectionError, ResponseError, TransientError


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

    def send(self, method, params=None):
        self.counter += 1
        ident = self.counter
        try:
            self.ws.send(json.dumps({'id': ident, 'method': method, 'params': params or {}}))
        except Exception as exc:
            raise CollectionError('Chrome CDP connection interrupted') from exc
        return ident

    def on_event(self, item):
        self.events.append(item)

    def call(self, method, params=None):
        ident = self.send(method, params)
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
                self.on_event(item)
        raise TransientError('Chrome CDP command timed out: ' + method)

    def next_event(self, timeout):
        if self.events:
            return self.events.popleft()
        return self.receive(timeout)

class ChromeStartupError(TransientError):
    def __init__(self, detail):
        self.detail = detail
        super().__init__('Chrome startup failed: '+detail)

def page_target(profile, process, timeout, *, blank_only=False):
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
                if (target.get('type') == 'page'
                    and (not blank_only or target.get('url') == 'about:blank')
                    and u.scheme == 'ws'
                    and u.hostname == '127.0.0.1' and u.port == port
                    and u.path.startswith('/devtools/page/') and not u.username and not u.password):
                    return ws
        except (OSError, ValueError, IndexError, TypeError):
            pass
        time.sleep(0.1)
    raise ChromeStartupError('startup-timeout')
