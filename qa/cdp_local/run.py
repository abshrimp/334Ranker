"""Standalone input-event QA for a single isolated loopback fixture.

No X URLs, credentials, production collectors, or configurable remote targets.
The browser is launched only after Linux network isolation is verified.
"""
import argparse
import json
import os
from pathlib import Path
import random
import shutil
import subprocess
import sys
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlsplit
from urllib.request import build_opener, ProxyHandler

ROOT = Path(__file__).resolve().parent
TARGET = 'http://127.0.0.1:8080/'
ALLOWED = {TARGET, TARGET + 'favicon.ico'}
SWITCHES = ('bezier_enabled', 'noise_enabled', 'overshoot_enabled',
            'pause_enabled', 'scroll_enabled', 'click_enabled')
BOUNDS = {
    'seed': (0, 2**32-1), 'steps_min': (2, 64), 'steps_max': (2, 64),
    'control_offset_px': (0, 60), 'noise_px': (0, 8), 'overshoot_px': (4, 32),
    'step_wait_min_ms': (0, 100), 'step_wait_max_ms': (0, 100),
    'pause_min_ms': (60, 2000), 'pause_max_ms': (60, 2000),
    'scroll_rounds': (1, 8), 'scroll_min_px': (20, 300), 'scroll_max_px': (20, 300),
}


class QAError(Exception):
    pass


def load_config(path):
    data = json.loads(Path(path).read_text(encoding='utf-8'))
    if not isinstance(data, dict) or set(data) != set(SWITCHES) | set(BOUNDS):
        raise ValueError('invalid or unknown configuration keys')
    for key in SWITCHES:
        if type(data[key]) is not bool:
            raise ValueError('invalid boolean: ' + key)
    for key, (low, high) in BOUNDS.items():
        if type(data[key]) is not int or not low <= data[key] <= high:
            raise ValueError('invalid integer: ' + key)
    for prefix in ('steps', 'step_wait', 'pause', 'scroll'):
        suffix = '_ms' if prefix in ('step_wait', 'pause') else '_px' if prefix == 'scroll' else ''
        if data[prefix + '_min' + suffix] > data[prefix + '_max' + suffix]:
            raise ValueError('invalid range: ' + prefix)
    return data


class Recorder:
    def __init__(self, output):
        self.output = Path(output)
        self.output.mkdir(parents=True, exist_ok=True)
        self.start = time.monotonic()
        self.lock = threading.Lock()
        self.stream = (self.output / 'events.jsonl').open('w', encoding='utf-8')

    def event(self, kind, **fields):
        with self.lock:
            self.stream.write(json.dumps({'event': kind, 'elapsed_ms': round((time.monotonic()-self.start)*1000, 3), **fields}, ensure_ascii=False) + '\n')
            self.stream.flush()

    def close(self):
        self.stream.close()

    def report(self, **fields):
        (self.output / 'report.json').write_text(json.dumps(fields, ensure_ascii=False, indent=2)+'\n', encoding='utf-8')


def fixture_handler(recorder):
    class Fixture(BaseHTTPRequestHandler):
        def do_GET(self):
            if self.headers.get('Host') != '127.0.0.1:8080':
                self.send_error(403)
                return
            if self.path == '/favicon.ico':
                self.send_response(204)
                self.end_headers()
                return
            if self.path != '/':
                self.send_error(404)
                return
            data = (ROOT/'fixture.html').read_bytes()
            self.send_response(200)
            self.send_header('Content-Type', 'text/html; charset=utf-8')
            self.send_header('Content-Security-Policy', "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'none'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'")
            self.send_header('Content-Length', str(len(data)))
            self.end_headers()
            self.wfile.write(data)
            recorder.event('fixture-served', path='/')
        def log_message(self, *_):
            pass
    return Fixture


def verify_namespace(parent_ns):
    if os.readlink('/proc/self/ns/net') == parent_ns:
        raise QAError('network namespace was not isolated')
    # Fail closed if kernel denies inspection or if any non-loopback interface exists.
    links = json.loads(subprocess.check_output(['ip', '-json', 'link', 'show'], text=True))
    if len(links) != 1 or links[0]['ifname'] != 'lo' or 'UP' not in links[0]['flags']:
        raise QAError('expected only an active loopback interface')
    for family in ('-4', '-6'):
        routes = json.loads(subprocess.check_output(['ip', family, '-json', 'route', 'show', 'table', 'all'], text=True))
        if any(route.get('dev') != 'lo' for route in routes):
            raise QAError('non-loopback route detected')


def plan_fixture_moves(config, rng, start, goal):
    """Generate test inputs for the static local fixture, not a production collector."""
    x0, y0 = start
    x1, y1 = goal
    offset = config['control_offset_px'] if config['bezier_enabled'] else 0
    cx = (x0+x1)/2 + (rng.randint(-offset, offset) if offset else 0)
    cy = (y0+y1)/2 + (rng.randint(-offset, offset) if offset else 0)
    steps = rng.randint(config['steps_min'], config['steps_max'])
    moves = []
    for i in range(1, steps+1):
        t = i/steps
        if i == steps:
            x, y = goal
        else:
            x = (1-t)**2*x0 + 2*(1-t)*t*cx + t*t*x1
            y = (1-t)**2*y0 + 2*(1-t)*t*cy + t*t*y1
            noise = config['noise_px'] if config['noise_enabled'] else 0
            if noise:
                x += rng.randint(-noise, noise)
                y += rng.randint(-noise, noise)
        moves.append((round(x, 3), round(y, 3), rng.randint(config['step_wait_min_ms'], config['step_wait_max_ms'])))
    # The fixed fixture goal is 2 px inside the right edge of the button.
    # This explicitly tests leaving and re-entering that element.
    if config['overshoot_enabled']:
        moves.append((x1 + rng.randint(4, config['overshoot_px']), y1, config['step_wait_min_ms']))
        moves.append((x1, y1, config['step_wait_min_ms']))
    return moves


class LocalCDP:
    def __init__(self, ws, recorder):
        self.ws = ws
        self.recorder = recorder
        self.counter = 0
        self.started = False
        self.blocked = False

    def send(self, method, params):
        self.counter += 1
        self.ws.send(json.dumps({'id': self.counter, 'method': method, 'params': params}))
        return self.counter

    def on_event(self, item):
        method, p = item.get('method'), item.get('params', {})
        if method == 'Fetch.requestPaused':
            url = p.get('request', {}).get('url')
            if url in ALLOWED:
                self.send('Fetch.continueRequest', {'requestId': p['requestId']})
            else:
                self.send('Fetch.failRequest', {'requestId': p['requestId'], 'errorReason': 'BlockedByClient'})
                self.blocked = True
                self.recorder.event('blocked-request')
        if method == 'Page.frameNavigated':
            url = p.get('frame', {}).get('url')
            if url != TARGET and not (not self.started and url == 'about:blank'):
                self.blocked = True
                self.recorder.event('blocked-navigation')
        if self.blocked:
            raise QAError('unexpected URL; test stopped')

    def call(self, method, params=None):
        ident = self.send(method, params or {})
        cutoff = time.monotonic()+10
        while time.monotonic() < cutoff:
            self.ws.settimeout(max(.01, cutoff-time.monotonic()))
            item = json.loads(self.ws.recv())
            if item.get('id') == ident:
                if 'error' in item:
                    raise QAError('CDP error: ' + method)
                return item.get('result', {})
            if 'method' in item:
                self.on_event(item)
        raise QAError('CDP timeout: ' + method)

    def evaluate(self, expression):
        response = self.call('Runtime.evaluate', {'expression': expression, 'returnByValue': True})
        if response.get('exceptionDetails'):
            raise QAError('fixture evaluation failed')
        return response.get('result', {}).get('value')

    def dispatch(self, **params):
        self.recorder.event('input', **params)
        self.call('Input.dispatchMouseEvent', params)


def wait_for(cdp, predicate, timeout=4):
    deadline = time.monotonic()+timeout
    while time.monotonic()<deadline:
        if predicate():
            return
        time.sleep(.025)
    raise QAError('fixture assertion timed out')


def run_cases(cdp, config, recorder, results=None):
    rng = random.Random(config['seed'])
    if results is None:
        results = {}
    def check(name, ok):
        results[name] = bool(ok)
        recorder.event('assertion', name=name, passed=bool(ok))
        if not ok:
            raise QAError('fixture assertion failed: ' + name)
    cdp.call('Page.enable')
    cdp.call('Runtime.enable')
    cdp.call('Fetch.enable', {'patterns': [{'urlPattern': '*'}]})
    cdp.started = True
    res = cdp.call('Page.navigate', {'url': TARGET})
    if res.get('errorText'):
        raise QAError('fixture navigation failed')
    wait_for(cdp, lambda: cdp.evaluate("typeof window.qaSnapshot === 'function'"))
    check('fixture-url', cdp.evaluate('location.href') == TARGET)
    cdp.dispatch(type='mouseMoved', x=80, y=120)
    cdp.evaluate('window.qaReset()')
    # The target geometry is fixed in the local test fixture.
    geometry = cdp.evaluate("(() => {const r=document.querySelector('#target').getBoundingClientRect();return [r.right-2,r.top+r.height/2]})()")
    goal = tuple(geometry)
    path = plan_fixture_moves(config, rng, (80, 120), goal)
    for x, y, delay_ms in path:
        cdp.dispatch(type='mouseMoved', x=x, y=y)
        if delay_ms:
            time.sleep(delay_ms/1000)
    snapshot = cdp.evaluate('window.qaSnapshot()')
    kinds = [e['type'] for e in snapshot['events']]
    check('pointer-events', 'pointermove' in kinds and 'pointerenter' in kinds)
    last_move = next((e for e in reversed(snapshot['events']) if e['type']=='pointermove'), {})
    check('pointer-final', (last_move.get('x'), last_move.get('y')) == goal)
    if config['overshoot_enabled']:
        check('overshoot-reentry', kinds.count('pointerenter') >= 2 and 'pointerleave' in kinds)
    if config['pause_enabled']:
        pause = rng.randint(config['pause_min_ms'], config['pause_max_ms'])
        before = snapshot['ticks']
        recorder.event('fixture-timer-wait', requested_ms=pause)
        time.sleep(pause/1000)
        check('timer-progress', cdp.evaluate('window.qaSnapshot().ticks') > before)
    if config['click_enabled']:
        x, y = goal
        cdp.dispatch(type='mousePressed', x=x, y=y, button='left', clickCount=1)
        cdp.dispatch(type='mouseReleased', x=x, y=y, button='left', clickCount=1)
        check('click', cdp.evaluate('window.qaSnapshot().clicks') == 1)
    if config['scroll_enabled']:
        for i in range(config['scroll_rounds']):
            cdp.dispatch(type='mouseWheel', x=300, y=380, deltaX=0,
                         deltaY=rng.randint(config['scroll_min_px'], config['scroll_max_px']))
            wait_for(cdp, lambda: sum(e['type']=='wheel' for e in cdp.evaluate('window.qaSnapshot().events')) >= i+1)
        wait_for(cdp, lambda: cdp.evaluate('window.qaSnapshot().scrollTop') > 0)
        snapshot = cdp.evaluate('window.qaSnapshot()')
        check('scroll', snapshot['scrollTop'] > 0 and sum(e['type']=='wheel' for e in snapshot['events']) >= config['scroll_rounds'])
    for event in cdp.evaluate('window.qaSnapshot().events'):
        recorder.event('dom-event', **event)
    check('fixture-url-final', cdp.evaluate('location.href') == TARGET)
    return results


def isolated_run(config, output, parent_ns):
    recorder = Recorder(output)
    process = server = ws = None
    report = {'status': 'failed', 'target': TARGET, 'seed': config['seed'], 'network_isolation': False, 'checks': {}}
    try:
        if os.readlink('/proc/self/ns/net') == parent_ns:
            raise QAError('network namespace was not isolated')
        try:
            subprocess.run(['ip', 'link', 'set', 'lo', 'up'], check=True, capture_output=True, text=True)
        except subprocess.CalledProcessError as exc:
            raise QAError('isolated loopback activation failed: ' + (exc.stderr or '').strip()[:200]) from exc
        verify_namespace(parent_ns)
        recorder.event('network-isolation-verified')
        report['network_isolation'] = True
        binary = next((p for name in ('google-chrome', 'chromium', 'chromium-browser')
                       if (p := shutil.which(name))), None)
        if not binary:
            raise QAError('Chrome/Chromium was not found')
        server = ThreadingHTTPServer(('127.0.0.1', 8080), fixture_handler(recorder))
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        with tempfile.TemporaryDirectory(prefix='local-cdp-qa-') as profile:
            try:
                process = subprocess.Popen([binary, '--headless=new', '--no-first-run', '--no-default-browser-check',
                    '--disable-background-networking', '--disable-component-update', '--disable-sync',
                    '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0',
                    '--window-size=900,700', '--user-data-dir='+profile, 'about:blank'],
                    stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
                marker = Path(profile)/'DevToolsActivePort'
                deadline = time.monotonic()+15
                while not marker.is_file():
                    if process.poll() is not None or time.monotonic()>=deadline:
                        raise QAError('Chrome did not start')
                    time.sleep(.05)
                port = int(marker.read_text().splitlines()[0])
                opener = build_opener(ProxyHandler({}))
                targets = json.load(opener.open(f'http://127.0.0.1:{port}/json/list', timeout=5))
                target = next((t for t in targets if t.get('type')=='page' and t.get('url')=='about:blank'), None)
                if target is None:
                    raise QAError('no blank QA tab')
                url = target['webSocketDebuggerUrl']
                parsed = urlsplit(url)
                if parsed.scheme != 'ws' or parsed.hostname != '127.0.0.1' or parsed.port != port:
                    raise QAError('unexpected DevTools endpoint')
                import websocket
                ws = websocket.create_connection(url, timeout=5, suppress_origin=True, http_no_proxy=['127.0.0.1'])
                run_cases(LocalCDP(ws, recorder), config, recorder, report['checks'])
                report['status'] = 'passed'
            finally:
                if ws:
                    ws.close()
                if process and process.poll() is None:
                    process.terminate()
                    try:
                        process.wait(timeout=5)
                    except subprocess.TimeoutExpired:
                        process.kill()
                        process.wait()
    except (Exception, KeyboardInterrupt) as exc:
        report['status'] = 'failed'
        report['error'] = type(exc).__name__ + ': ' + str(exc)
        recorder.event('failure', reason=report['error'])
    finally:
        if server:
            server.shutdown()
            server.server_close()
        recorder.report(**report)
        recorder.close()
    return 0 if report['status']=='passed' else 1


def main():
    parser = argparse.ArgumentParser(description='Isolated loopback-only CDP fixture QA')
    parser.add_argument('--config', type=Path, default=ROOT/'config.json')
    parser.add_argument('--output', type=Path, default=ROOT.parents[1]/'results'/'cdp-local-qa')
    parser.add_argument('--inside-namespace', help=argparse.SUPPRESS)
    args = parser.parse_args()
    try:
        config = load_config(args.config)
    except (OSError, ValueError) as exc:
        parser.error(str(exc))
    if args.inside_namespace:
        return isolated_run(config, args.output, args.inside_namespace)
    if sys.platform != 'linux':
        parser.error('Linux network namespace is required')
    parent_ns = os.readlink('/proc/self/ns/net')
    args.output.mkdir(parents=True, exist_ok=True)
    # These two files are the documented per-run outputs, not append-only logs.
    for name in ('report.json', 'events.jsonl'):
        (args.output/name).unlink(missing_ok=True)
    # Do not forward proxy settings or interactive browser-session credentials.
    env = {'PATH': os.environ.get('PATH','/usr/bin:/bin'), 'HOME': os.environ.get('HOME','/tmp'),
           'LANG': 'C.UTF-8', 'NO_PROXY': '*', 'no_proxy': '*'}
    command = ['unshare', '--user', '--map-current-user', '--net', '--',
               sys.executable, str(Path(__file__).resolve()), '--config', str(args.config.resolve()),
               '--output', str(args.output.resolve()), '--inside-namespace', parent_ns]
    try:
        result = subprocess.run(command, env=env)
    except OSError:
        result = None
    if result is None or not (args.output/'report.json').is_file():
        recorder = Recorder(args.output)
        recorder.event('failure', reason='network namespace could not start')
        recorder.report(status='failed', target=TARGET, seed=config['seed'], network_isolation=False, checks={}, error='network namespace could not start')
        recorder.close()
        return 1
    return result.returncode


if __name__ == '__main__':
    sys.exit(main())
