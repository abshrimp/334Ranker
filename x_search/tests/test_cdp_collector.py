import base64
import json
from types import SimpleNamespace
from x_search.config import CollectorConfig
import pytest
from x_search.cdp_collector import check_status, decode_body, login_url, SearchEvents
from x_search.errors import AccessError, ChallengeError, ResponseError, SessionError, TransientError

# These tests exercise search scheduling, pagination and wheel pacing, rather
# than pointer paths. Adapt the fake CDP transport to the dispatch interface.
@pytest.fixture(autouse=True)
def omit_pointer_path(monkeypatch):
    import x_search.cdp_collector as mod
    monkeypatch.setattr(mod, 'move_pointer', lambda cdp, config, rng, current, goal: goal)


class FakeInputDispatch:
    def dispatch(self, **params):
        self.call('Input.dispatchMouseEvent', params)


def fake_cdp(call):
    return SimpleNamespace(call=call, dispatch=lambda **params: call('Input.dispatchMouseEvent', params))


def timeline(instructions):
    return {'data': {'search_by_raw_query': {'search_timeline': {'timeline': {'instructions': instructions}}}}}

def test_terminal_response_and_encoded_body():
    data = timeline([{'type':'TimelineTerminateTimeline','direction':'Bottom'}])
    assert decode_body({'body':json.dumps(data)}) == ([], True)
    assert decode_body({'body':base64.b64encode(json.dumps(data).encode()).decode(),'base64Encoded':True}) == ([], True)

@pytest.mark.parametrize('data', [{'errors':[{'code':326}]}, {'data':{}}, None])
def test_unrecognized_or_denied_response_stops(data):
    with pytest.raises(ResponseError):
        decode_body({'body':json.dumps(data)})

@pytest.mark.parametrize('code,kind', [(401,SessionError),(403,AccessError),(429,AccessError),(500,TransientError),(503,TransientError),(400,ResponseError)])
def test_http_failures(code,kind):
    with pytest.raises(kind):
        check_status(code)
    with pytest.raises(ChallengeError):
        check_status(200,{'CF-Mitigated':'challenge'})

@pytest.mark.parametrize('url', [
    'https://x.com/i/api/graphql/example/SearchTimeline',
    'https://api.x.com/graphql/example/SearchByRawQuery',
])
def test_search_events_only_process_completed_responses(url):
    class FakeCDP(FakeInputDispatch):
        def call(self, method, params):
            assert method == 'Network.getResponseBody'
            assert params == {'requestId':'r'}
            return {'body':json.dumps(timeline([{'type':'TimelineTerminateTimeline','direction':'Bottom'}]))}
    seen=[]
    events=SearchEvents(FakeCDP(),SimpleNamespace(endpoint_keyword='SearchTimeline'),lambda *args: seen.append(args),None)
    events.searching=True
    events.handle({'method':'Network.responseReceived','params':{'requestId':'preflight','type':'Preflight','response':{'url':url,'status':200}}})
    assert not events.pending
    events.handle({'method':'Network.responseReceived','params':{'requestId':'foreign','type':'Fetch','response':{'url':'https://example.com/graphql/example/SearchByRawQuery','status':200}}})
    assert not events.pending
    events.handle({'method':'Network.responseReceived','params':{'requestId':'r','type':'Fetch','response':{'url':url,'status':200}}})
    assert 'r' in events.pending
    assert not seen
    events.handle({'method':'Network.loadingFinished','params':{'requestId':'r'}})
    assert seen == [([],1,True)]
    assert not events.pending
    assert login_url('https://x.com/account/access')
    assert not login_url('https://x.com/home')


def test_startup_retry_only_for_startup_errors():
    from x_search.cdp_collector import start_with_retry, ChromeStartupError, ProfileBusy
    config=SimpleNamespace(max_retries=2,retry_base_sec=1,retry_max_sec=2)
    calls=[]; delays=[]
    def start():
        calls.append(1)
        if len(calls)<3:
            raise ChromeStartupError('startup-timeout')
        return 'ready'
    assert start_with_retry(start,config,lambda *a,**kw:None,sleep=delays.append)=='ready'
    assert delays==[1,2]
    for error in (ProfileBusy('locked'),AccessError('denied'),SessionError('login')):
        def fail():
            raise error
        with pytest.raises(type(error)):
            start_with_retry(fail,config,lambda *a,**kw:None,sleep=lambda _:pytest.fail('unexpected retry'))

def test_stale_local_lock_is_left_to_chrome(tmp_path, monkeypatch):
    import socket
    import os
    from x_search.cdp_collector import check_profile_lock, ProfileBusy
    lock=tmp_path/'SingletonLock'
    lock.symlink_to(socket.gethostname()+'-12345')
    def dead(pid, signal):
        raise ProcessLookupError()
    monkeypatch.setattr(os,'kill',dead)
    check_profile_lock(tmp_path)
    assert lock.is_symlink()
    monkeypatch.setattr(os,'kill',lambda pid,signal:None)
    with pytest.raises(ProfileBusy):
        check_profile_lock(tmp_path)

def test_early_and_final_loader_isolation():
    class FakeCDP(FakeInputDispatch):
        def call(self, method, params):
            return {'body':json.dumps(timeline([{'type':'TimelineTerminateTimeline','direction':'Bottom'}]))}
    events=SearchEvents(FakeCDP(),SimpleNamespace(endpoint_keyword='SearchTimeline'),None,None)
    events.searching=True
    events.loader='final'
    def response(loader, rid):
        return {'method':'Network.responseReceived','params':{'loaderId':loader,'requestId':rid,'response':{'url':'https://x.com/i/api/graphql/example/SearchTimeline','status':200}}}
    events.handle(response('early','old'))
    events.handle({'method':'Network.loadingFinished','params':{'requestId':'old'}})
    assert events.pages==0
    events.handle(response('final','new'))
    events.handle({'method':'Network.loadingFinished','params':{'requestId':'new'}})
    assert events.pages==1


@pytest.mark.parametrize('ready,expected_early', [
    (500, 1000),    # Ready before the earliest start: wait.
    (1000, 1000),   # Ready exactly on schedule.
    (1001, 1001),   # Late readiness: start immediately.
    (1999, 1999),   # Still before the deadline.
    (2000, None),   # At the deadline: skip early, wait for final.
    (2500, None),   # After the deadline but before final.
    (3500, None),   # Final already due: no extra wait.
])
def test_early_search_waits_or_starts_on_readiness_until_deadline(monkeypatch, ready, expected_early):
    import x_search.cdp_collector as mod
    calls = []
    clock = [ready]

    class FakeEvents:
        def __init__(self, *args):
            self.pages = 1
            self.pending = {}
            self.rows = {}
            self.exhausted = True
            self.main_frame = 'main'

        def pump(self, seconds):
            pass

    def wait(events, at):
        calls.append(('wait', at))
        clock[0] = max(clock[0], at)

    def start(cdp, events, config, status, code):
        calls.append((code, clock[0]))

    monkeypatch.setattr(mod, 'SearchEvents', FakeEvents)
    monkeypatch.setattr(mod, 'navigate', lambda *a: 'home')
    monkeypatch.setattr(mod, 'signed_in', lambda *a: True)
    monkeypatch.setattr(mod, 'wait_until', wait)
    monkeypatch.setattr(mod, 'start_search', start)
    monkeypatch.setattr(mod, 'now_ms', lambda: clock[0])
    config = CollectorConfig('334', early_at_ms=1000, start_at_ms=3000, timeout_ms=100,
                             initial_wait_ms=0, initial_wait_jitter_ms=0, max_scroll=0)
    assert mod.run_search(fake_cdp(lambda *a: {}),
                          config, on_status=lambda code, **kw: calls.append(('status', code))) == []
    if expected_early is None:
        assert ('status', 'early-skipped') in calls
        assert not any(code == 'early-page-open' for code, _ in calls)
    else:
        assert ('early-page-open', expected_early) in calls
        assert ('status', 'early-skipped') not in calls
    assert ('page-open', max(ready, 3000)) in calls
    assert (('wait', 1000) in calls) == (ready < 1000)
    assert (('wait', 3000) in calls) == (ready < 3000)


@pytest.mark.parametrize('budget,expected', [(100, 2), (3, 1), (1, 0)])
def test_scroll_search_respects_terminal_response_and_early_deadline(monkeypatch, budget, expected):
    import x_search.cdp_collector as mod
    clock = [0.0]
    calls = []
    class FakeCDP(FakeInputDispatch):
        def call(self, method, params):
            assert method == 'Input.dispatchMouseEvent'
            calls.append(method)
    class FakeEvents:
        rows = {}
        pending = {}
        exhausted = False
        def pump(self, seconds):
            clock[0] += seconds
            self.rows[str(len(calls))] = {}
            self.exhausted = len(calls) == 2
    monkeypatch.setattr(mod.time, 'monotonic', lambda: clock[0])
    config = CollectorConfig('334', max_scroll=30, scroll_wait_ms=2000, scroll_px=3000, scroll_wait_jitter_ms=0, scroll_px_jitter=0)
    events = FakeEvents()
    mod.scroll_search(FakeCDP(), events, config, lambda *a, **kw: None, deadline=budget)
    assert len(calls) == expected
    assert clock[0] <= budget


def test_run_search_emits_all_early_pages_before_final(monkeypatch):
    import x_search.cdp_collector as mod
    calls = []
    class FakeCDP(FakeInputDispatch):
        def call(self, method, params=None):
            if method == 'Input.dispatchMouseEvent':
                calls.append('scroll')
            return {}
    class FakeEvents:
        def __init__(self, *args):
            self.pages = 0
            self.pending = {}
            self.rows = {}
            self.exhausted = False
            self.main_frame = 'main'
            self.phase = None
        def pump(self, seconds):
            if self.phase and not self.exhausted:
                self.pages += 1
                self.rows[str(self.pages)] = {'id_str': str(self.pages)}
                self.exhausted = self.pages >= (3 if self.phase == 'early-page-open' else 1)
    def start(cdp, events, config, status, code):
        events.phase = code
        calls.append(code)
    monkeypatch.setattr(mod, 'SearchEvents', FakeEvents)
    monkeypatch.setattr(mod, 'navigate', lambda *a: 'home')
    monkeypatch.setattr(mod, 'signed_in', lambda *a: True)
    monkeypatch.setattr(mod, 'wait_until', lambda events, at: calls.append(('wait', at)))
    monkeypatch.setattr(mod, 'start_search', start)
    monkeypatch.setattr(mod, 'now_ms', lambda: 1000)
    config = CollectorConfig('334', early_at_ms=1000, start_at_ms=60000, timeout_ms=100,
                             initial_wait_ms=0, max_scroll=30, scroll_wait_ms=10,
                             scroll_px=3000, response_timeout_ms=100)
    snapshots = []
    def early(rows, pages):
        snapshots.append((rows, pages))
        calls.append('early-captured')
    result = mod.run_search(FakeCDP(), config, on_early=early)
    assert snapshots == [([{'id_str': '1'}, {'id_str': '2'}, {'id_str': '3'}], 3)]
    assert result == [{'id_str': '1'}]
    assert calls.count('scroll') == 2
    assert calls.index('early-captured') < calls.index(('wait', 60000)) < calls.index('page-open')


def test_final_scroll_guard_stops_without_confirmed_end(monkeypatch):
    import x_search.cdp_collector as mod
    from x_search.errors import IncompleteSearchError
    clock = [0.0]
    calls = []
    class FakeCDP(FakeInputDispatch):
        def call(self, method, params):
            calls.append(method)
    class FakeEvents:
        rows = {}
        pending = {}
        exhausted = False
        def pump(self, seconds):
            clock[0] += seconds
    monkeypatch.setattr(mod.time, 'monotonic', lambda: clock[0])
    config = CollectorConfig('334', max_scroll=100, scroll_wait_ms=2500, scroll_px=3000)
    events = FakeEvents()
    guard = mod.scroll_search(FakeCDP(), events, config, lambda *a, **kw: None)
    assert len(calls) == 10
    with pytest.raises(IncompleteSearchError, match='no-new-posts'):
        guard.require_complete(events.exhausted)

@pytest.mark.parametrize('failure,pages,expected', [
    (None, 0, 'early-skipped'),
    (TransientError('timeout'), 0, 'early-skipped'),
    (TransientError('timeout'), 1, 'early-partial'),
    (SessionError('login'), 0, None),
    (AccessError('restricted'), 0, None),
    (ChallengeError('challenge'), 0, None),
    (ResponseError('unrecognized'), 0, None),
])
def test_early_failure_is_optional_only_for_transient_or_no_response(monkeypatch, failure, pages, expected):
    import x_search.cdp_collector as mod
    calls, snapshots = [], []
    clock = [0.0]

    class FakeCDP(FakeInputDispatch):
        def call(self, method, params=None):
            return {}

    class FakeEvents:
        def __init__(self, *args):
            self.phase = None
            self.pages = 0
            self.rows = {}
            self.pending = {}
            self.exhausted = False
            self.main_frame = 'main'
            self.first_only = False

        def pump(self, seconds):
            clock[0] += seconds
            if self.phase == 'early-page-open' and not self.first_only:
                self.pages = pages
                if pages:
                    self.rows['1'] = {'id_str': '1'}
                if failure:
                    raise failure
            elif self.phase == 'page-open':
                self.pages = 1
                self.rows['2'] = {'id_str': '2'}
                self.exhausted = True

    def start(cdp, events, config, status, code):
        events.phase = code
        calls.append(code)

    def wait(events, at):
        calls.append(('wait', at))
        if at == 60000:
            assert events.first_only and not events.pending
            events.pump(0)

    monkeypatch.setattr(mod, 'SearchEvents', FakeEvents)
    monkeypatch.setattr(mod, 'navigate', lambda *a: 'home')
    monkeypatch.setattr(mod, 'signed_in', lambda *a: True)
    monkeypatch.setattr(mod, 'wait_until', wait)
    monkeypatch.setattr(mod, 'start_search', start)
    monkeypatch.setattr(mod, 'now_ms', lambda: 1000)
    monkeypatch.setattr(mod.time, 'monotonic', lambda: clock[0])
    config = CollectorConfig('334', early_at_ms=1000, start_at_ms=60000, timeout_ms=100,
                             initial_wait_ms=0, max_scroll=0, response_timeout_ms=100)
    def run():
        return mod.run_search(FakeCDP(), config,
            on_status=lambda code, **kw: calls.append(code),
            on_early=lambda rows, count: snapshots.append((rows, count)))

    if expected is None:
        with pytest.raises(type(failure)):
            run()
        assert 'page-open' not in calls
    else:
        assert run() == [{'id_str': '2'}]
        assert expected in calls
        assert calls.index(('wait', 60000)) < calls.index('page-open')
        assert snapshots == ([([{'id_str': '1'}], 1)] if pages else [])


def test_frozen_empty_early_snapshot_still_checks_access_restrictions():
    events = SearchEvents(None, SimpleNamespace(endpoint_keyword='SearchTimeline'), None, None)
    events.searching = True
    events.first_only = True
    def response(code):
        return {'method': 'Network.responseReceived', 'params': {
            'requestId': 'r', 'response': {
                'url': 'https://x.com/i/api/graphql/example/SearchTimeline', 'status': code}}}
    events.handle(response(200))
    events.handle(response(503))
    assert not events.pending
    for code, kind in ((401, SessionError), (403, AccessError), (429, AccessError)):
        with pytest.raises(kind):
            events.handle(response(code))

@pytest.mark.parametrize('values,recovered', [([False, False, True], True), ([False], False)])
def test_session_recheck_bounded(monkeypatch, values, recovered):
    import x_search.cdp_collector as mod
    clock = [0.0]
    statuses = []
    answers = iter(values)
    class Events:
        def pump(self, seconds):
            clock[0] += seconds
    monkeypatch.setattr(mod.time, 'monotonic', lambda: clock[0])
    monkeypatch.setattr(mod, 'signed_in', lambda cdp: next(answers, False))
    if recovered:
        mod.confirm_session(None, Events(), lambda code: statuses.append(code))
        assert statuses == ['session-recheck', 'session-recovered']
        assert clock[0] == 0.5
    else:
        with pytest.raises(SessionError) as err:
            mod.confirm_session(None, Events(), lambda code: statuses.append(code))
        assert err.value.detail == 'browser-session-unconfirmed'
        assert clock[0] == 5.0
        assert statuses == ['session-recheck']


@pytest.mark.parametrize('url,detail', [
    ('https://x.com/login', 'browser-login-required'),
    ('https://x.com/account/access', 'account-verification'),
    ('https://x.com/i/flow/verify', 'account-verification'),
])
def test_session_recheck_does_not_wait_on_explicit_login_or_verification(url, detail):
    from x_search.cdp_collector import confirm_session
    class CDP:
        def call(self, *args):
            return {'result': {'value': {'url': url, 'account': True}}}
    class Events:
        def pump(self, seconds):
            assert seconds == 0
    with pytest.raises(SessionError) as err:
        confirm_session(CDP(), Events(), lambda code: pytest.fail(code))
    assert err.value.detail == detail


def test_session_diagnostic_is_private_and_strips_url_query(tmp_path):
    import stat
    from x_search.cdp_collector import save_session_diagnostic
    png = b'\x89PNG\r\n\x1a\n'
    class CDP:
        def call(self, method, params):
            if method == 'Runtime.evaluate':
                return {'result': {'value': {'url': 'https://x.com/home?secret=1#fragment', 'title': 'Home / X', 'ready': 'complete', 'account': False}}}
            return {'data': base64.b64encode(png).decode()}
    statuses = []
    save_session_diagnostic(CDP(), tmp_path, statuses.append, 'browser-session-unconfirmed')
    directory, = tmp_path.iterdir()
    assert stat.S_IMODE(directory.stat().st_mode) == 0o700
    assert json.loads((directory / 'page.json').read_text())['url'] == 'https://x.com/home'
    assert (directory / 'page.png').read_bytes() == png
    assert statuses == ['screenshot-saved']


@pytest.mark.parametrize('overrides,expected', [
    ({}, True),
    ({'url': 'https://x.com/search?q=334'}, True),
    ({'account': True, 'userCookie': False}, True),
    ({'url': 'https://example.org/home'}, False),
    ({'url': 'https://x.com/'}, False),
    ({'ready': 'loading'}, False),
    ({'homeLink': False}, False),
    ({'notificationsLink': False}, False),
    ({'userCookie': False}, False),
    ({'csrfCookie': False}, False),
])
def test_signed_in_without_testid(overrides, expected):
    from x_search.cdp_collector import signed_in
    state = {'url': 'https://x.com/home', 'title': 'Home / X',
             'ready': 'complete', 'account': False, 'homeLink': True,
             'notificationsLink': True, 'userCookie': True, 'csrfCookie': True}
    state.update(overrides)
    class CDP:
        def call(self, method, params):
            assert method == 'Runtime.evaluate'
            return {'result': {'value': state}}
    assert signed_in(CDP()) is expected


@pytest.mark.parametrize('jitter,extra', [(0, 0), (400, 400)])
def test_final_initial_wait_jitter(monkeypatch, jitter, extra):
    import x_search.cdp_collector as mod
    from x_search import config as config_module
    waits = []

    class FakeEvents:
        def __init__(self, *args):
            self.pages = 1
            self.pending = {}
            self.rows = {}
            self.exhausted = True
            self.main_frame = 'main'
            self.final = False

        def pump(self, seconds):
            if self.final:
                waits.append(seconds)

    def start(cdp, events, config, status, code):
        events.final = True

    def randint(low, high):
        assert (low, high) == (0, jitter)
        assert jitter != 0
        return extra

    monkeypatch.setattr(config_module.random, 'randint', randint)
    monkeypatch.setattr(mod, 'SearchEvents', FakeEvents)
    monkeypatch.setattr(mod, 'navigate', lambda *a: 'home')
    monkeypatch.setattr(mod, 'signed_in', lambda *a: True)
    monkeypatch.setattr(mod, 'start_search', start)
    cdp = fake_cdp(lambda *a: {})
    config = CollectorConfig('334', initial_wait_ms=5000, initial_wait_jitter_ms=jitter)
    assert mod.run_search(cdp, config) == []
    assert waits == [(5000 + extra) / 1000, 0]


@pytest.mark.parametrize('deadline,expected', [(None, [2.1, 2.4]), (4.0, [2.1]), (2.0, [])])
def test_scroll_jitter_samples_each_iteration_without_changing_delta_or_deadline(monkeypatch, deadline, expected):
    import x_search.cdp_collector as mod
    from x_search import config as config_module
    clock = [0.0]
    waits, wheel = [], []
    samples = iter([100, 400])

    def randint(low, high):
        assert (low, high) == (0, 400)
        return next(samples)

    class Events:
        rows = {}
        pending = {}
        exhausted = False

        def pump(self, seconds):
            waits.append(seconds)
            clock[0] += seconds
            self.rows[str(len(waits))] = {}
            self.exhausted = len(waits) == 2

    def call(method, params):
        assert method == 'Input.dispatchMouseEvent'
        wheel.append(params['deltaY'])

    monkeypatch.setattr(config_module.random, 'randint', randint)
    monkeypatch.setattr(mod.time, 'monotonic', lambda: clock[0])
    config = CollectorConfig('334', max_scroll=2, scroll_wait_ms=2000, scroll_wait_jitter_ms=400, scroll_px_jitter=0)
    mod.scroll_search(fake_cdp(call), Events(), config, lambda *a, **kw: None, deadline=deadline)
    assert waits == expected
    assert wheel == [config.scroll_px] * len(expected)
    if deadline is not None:
        assert clock[0] <= deadline


@pytest.mark.parametrize('jitter,expected', [(0, [800, 800]), (150, [800, 650])])
def test_scroll_distance_jitter(monkeypatch, jitter, expected):
    import x_search.cdp_collector as mod
    from x_search import config as config_module
    wheel = []
    samples = iter([0, 150])

    def randint(low, high):
        assert jitter and (low, high) == (0, jitter)
        return next(samples)

    class Events:
        rows = {}
        pending = {}
        exhausted = False

        def pump(self, seconds):
            assert seconds == 4.0
            self.rows[str(len(wheel))] = {}
            self.exhausted = len(wheel) == 2

    def call(method, params):
        assert method == 'Input.dispatchMouseEvent'
        wheel.append(params['deltaY'])

    monkeypatch.setattr(config_module.random, 'randint', randint)
    config = CollectorConfig('334', max_scroll=2, scroll_wait_jitter_ms=0, scroll_px_jitter=jitter)
    mod.scroll_search(fake_cdp(call), Events(), config, lambda *a, **kw: None)
    assert wheel == expected


def test_default_jitter_and_small_scroll_remain_positive(monkeypatch):
    from x_search import config as mod
    c = CollectorConfig('334')
    assert (c.initial_wait_jitter_ms, c.scroll_wait_jitter_ms, c.scroll_px_jitter) == (2000, 1000, 150)
    monkeypatch.setattr(mod.random, 'randint', lambda low, high: high)
    assert mod.scroll_with_jitter(2, 150) == 1
    assert mod.scroll_with_jitter(1, 150) == 1


@pytest.mark.parametrize('cursor_only,at_bottom,pending,expected', [
    (True, True, False, True),
    (False, True, False, False),
    (True, False, False, False),
    (True, True, True, False),
])
def test_cursor_only_terminal_at_bottom(monkeypatch, cursor_only, at_bottom, pending, expected):
    import x_search.cdp_collector as mod
    clock = [0.0]
    class FakeCDP(FakeInputDispatch):
        def call(self, method, params):
            if method == 'Runtime.evaluate':
                return {'result': {'value': at_bottom}}
    class Events:
        rows = {'1': {}}
        exhausted = False
        def pump(self, seconds):
            clock[0] += seconds
    events = Events()
    events.cursor_only = cursor_only
    events.pending = {'request': 0} if pending else {}
    monkeypatch.setattr(mod.time, 'monotonic', lambda: clock[0])
    config = CollectorConfig('334', max_scroll=10, scroll_wait_ms=2500)
    statuses = []
    mod.scroll_search(FakeCDP(), events, config, lambda code, **kw: statuses.append(code))
    assert events.exhausted is expected
    assert ('pagination-end' in statuses) is expected
    if expected:
        assert statuses.count('scroll') == 3


def test_decode_cursor_only_page():
    import json
    import x_search.cdp_collector as mod
    instructions = [
        {'__typename': 'TimelineReplaceEntry', 'entry': {'content': {'cursor_type': kind, 'value': 'opaque'}}}
        for kind in ('Top', 'Bottom')
    ]
    data = {'search_by_raw_query': {'search_timeline': {'timeline': {'instructions': instructions}}}}
    assert mod.decode_body({'body': json.dumps(data)}, include_cursor_only=True) == ([], False, True)
    instructions.append({'__typename': 'TimelineAddEntries', 'entries': []})
    assert mod.decode_body({'body': json.dumps(data)}, include_cursor_only=True) == ([], False, False)


def test_early_network_diagnostic_tracks_requests_before_headers_and_sanitizes(monkeypatch):
    import x_search.cdp_collector as mod
    clock = [0.]
    monkeypatch.setattr(mod.time, 'monotonic', lambda: clock[0])
    events = SearchEvents(None, CollectorConfig('334'), None, None)
    events.searching = True
    events.loader = 'early'
    events.diagnostic = mod.EarlyNetworkDiagnostic()
    url = 'https://x.com/i/api/graphql/example/SearchTimeline?private=secret'
    def event(method, **fields):
        events.handle({'method': 'Network.' + method, 'params': fields})
    event('requestWillBeSent', requestId='r', loaderId='early', type='Fetch', request={'url':url})
    clock[0] = 2
    event('loadingFailed', requestId='r', errorText='net::ERR_CONNECTION_RESET')
    event('requestWillBeSent', requestId='other', loaderId='early', request={'url':'https://x.com/i/api/graphql/example/OtherOperation'})
    event('requestWillBeSent', requestId='old', loaderId='home', request={'url':url})
    event('requestWillBeSent', requestId='preflight', loaderId='early', type='Preflight', request={'url':url})
    result = events.diagnostic.summary()
    assert result == dict(requests=1, responses=0, finished=0, failed=1,
                          otherGraphql=1, loaderMismatch=1,
                          failure='net::ERR_CONNECTION_RESET', elapsedMs=2000,
                          firstRequestMs=0, firstResponseMs=None)
    assert not events.pending and events.pages == 0
    assert 'secret' not in json.dumps(result)
    event('loadingFailed', requestId='r', errorText='private secret')
    assert events.diagnostic.summary()['failure'] == 'other'


@pytest.mark.parametrize('final_at,expected_early', [(60000, True), (22000, False)])
def test_early_wait_is_independent_and_respects_final_deadline(monkeypatch, final_at, expected_early):
    import x_search.cdp_collector as mod
    clock = [0.]
    calls = []
    class Events:
        def __init__(self, *args):
            self.pages = 0
            self.rows = {}
            self.pending = {}
            self.main_frame = 'main'
            self.exhausted = False
            self.phase = None
        def pump(self, seconds):
            clock[0] += seconds
            if (self.phase == 'early-page-open' and clock[0] >= 25 and not getattr(self, 'first_only', False)) or self.phase == 'page-open':
                self.pages = 1
                self.exhausted = True
    def start(cdp, events, config, status, code):
        events.phase = code
        calls.append((code, round(clock[0]*1000)))
    monkeypatch.setattr(mod, 'SearchEvents', Events)
    monkeypatch.setattr(mod, 'navigate', lambda *a: 'home')
    monkeypatch.setattr(mod, 'signed_in', lambda *a: True)
    monkeypatch.setattr(mod, 'start_search', start)
    monkeypatch.setattr(mod, 'now_ms', lambda: round(clock[0]*1000))
    monkeypatch.setattr(mod.time, 'monotonic', lambda: clock[0])
    snapshots = []
    config = CollectorConfig('334', early_at_ms=0, start_at_ms=final_at,
                             response_timeout_ms=20000, initial_wait_ms=0,
                             initial_wait_jitter_ms=0, max_scroll=0)
    mod.run_search(fake_cdp(lambda *a: {}), config, on_early=lambda rows,pages:snapshots.append(pages))
    assert bool(snapshots) == expected_early
    assert calls[-1] == ('page-open', final_at)


def test_early_screenshot_is_bounded_and_skipped_near_deadline(monkeypatch, tmp_path):
    import x_search.cdp_collector as mod
    calls = []
    cdp = SimpleNamespace(timeout=20)
    monkeypatch.setattr(mod, 'now_ms', lambda: 1000)
    def save(cdp, profile, status, detail, prefix):
        calls.append((cdp.timeout, prefix, detail))
    monkeypatch.setattr(mod, 'save_session_diagnostic', save)
    mod.save_early_diagnostic(cdp, tmp_path, lambda *a: calls.append(a), 'no-response', 2000)
    assert calls == [('screenshot-skipped',)]
    mod.save_early_diagnostic(cdp, tmp_path, lambda *a: calls.append(a), 'no-response', 4000)
    assert calls[-1] == (0.5, '.ranker-early-', 'no-response')
    assert cdp.timeout == 20


def test_challenge_saves_private_diagnostic_and_never_retries(monkeypatch, tmp_path):
    import sys
    import x_search.cdp_collector as mod
    (tmp_path / 'Local State').touch()
    monkeypatch.setenv('DISPLAY', ':99')
    monkeypatch.setattr(mod.shutil, 'which', lambda _: '/usr/bin/chrome')
    monkeypatch.setitem(sys.modules, 'websocket', SimpleNamespace())
    calls = []
    cdp = object()
    monkeypatch.setattr(mod, 'start_with_retry', lambda *args: ('process', 'ws', cdp))
    def fail(*args, **kwargs):
        calls.append('search')
        raise ChallengeError('HTTP 403: security challenge')
    monkeypatch.setattr(mod, 'run_search', fail)
    monkeypatch.setattr(mod, 'save_session_diagnostic', lambda c, p, status, detail, prefix: calls.append((c, p, detail, prefix)))
    monkeypatch.setattr(mod, 'close_chrome', lambda *args: calls.append('close'))
    with pytest.raises(ChallengeError):
        mod.collect_cdp(SimpleNamespace(headless=False), tmp_path)
    assert calls == ['search', (cdp, tmp_path, 'cloudflare-challenge', '.ranker-challenge-'), 'close']
