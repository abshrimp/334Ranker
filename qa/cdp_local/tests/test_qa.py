import importlib.util
import json
from pathlib import Path
import random
from unittest.mock import Mock

import pytest

SPEC = importlib.util.spec_from_file_location('local_qa', Path(__file__).resolve().parents[3]/'x_search'/'x_search'/'cdp_collector_ebii.py')
qa = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(qa)


def config(**kwargs):
    return {**qa.load_config(qa.ROOT/'config.json'), **kwargs}


def test_fixed_seed_and_endpoints():
    c = config()
    a = qa.plan_fixture_moves(c, random.Random(c['seed']), (80, 120), (528, 152))
    b = qa.plan_fixture_moves(c, random.Random(c['seed']), (80, 120), (528, 152))
    assert a == b
    assert c['steps_min']+2 <= len(a) <= c['steps_max']+2
    assert a[-3][:2] == a[-1][:2] == (528, 152)
    assert 532 <= a[-2][0] <= 540
    assert all(0 <= x <= 900 and 0 <= y <= 700 for x,y,_ in a)


def test_linear_no_noise_or_overshoot():
    c = config(bezier_enabled=False, noise_enabled=False, overshoot_enabled=False, steps_min=4, steps_max=4)
    path = qa.plan_fixture_moves(c, random.Random(1), (80, 120), (528, 152))
    assert [p[:2] for p in path] == [(192,128),(304,136),(416,144),(528,152)]


@pytest.mark.parametrize('key,value', [('seed',-1),('noise_px',9),('steps_min',65),
    ('overshoot_px',3),('scroll_rounds',0),('bezier_enabled',1),('url','https://example.com')])
def test_config_rejects_bad_values(tmp_path,key,value):
    p=tmp_path/'config.json'
    p.write_text(json.dumps(config(**{key:value})))
    with pytest.raises(ValueError):
        qa.load_config(p)


def test_external_request_blocked_and_stops(tmp_path):
    recorder=qa.Recorder(tmp_path)
    ws=Mock()
    cdp=qa.LocalCDP(ws, recorder)
    with pytest.raises(qa.QAError, match='unexpected URL'):
        cdp.on_event({'method':'Fetch.requestPaused','params':{'requestId':'1','request':{'url':'https://example.invalid/'}}})
    assert json.loads(ws.send.call_args.args[0])['method']=='Fetch.failRequest'
    recorder.close()


def test_exact_qa_origin_only(tmp_path):
    recorder=qa.Recorder(tmp_path)
    ws=Mock()
    cdp=qa.LocalCDP(ws, recorder)
    cdp.on_event({'method':'Fetch.requestPaused','params':{'requestId':'1','request':{'url':qa.TARGET}}})
    assert json.loads(ws.send.call_args.args[0])['method']=='Fetch.continueRequest'
    with pytest.raises(qa.QAError):
        cdp.on_event({'method':'Fetch.requestPaused','params':{'requestId':'2','request':{'url':'http://127.0.0.1:8081/'}}})
    recorder.close()


def test_isolation_fail_closed_before_browser(tmp_path, monkeypatch):
    monkeypatch.setattr(qa.os, 'readlink',lambda _:'same')
    start=Mock(side_effect=AssertionError('browser must not start'))
    monkeypatch.setattr(qa.subprocess,'Popen',start)
    assert qa.isolated_run(config(),tmp_path,'same')==1
    start.assert_not_called()
    assert json.loads((tmp_path/'report.json').read_text())['status']=='failed'


@pytest.mark.parametrize('enabled',[True,False])
@pytest.mark.parametrize('signed_in',[True,False])
def test_cases_with_mocked_fixture(tmp_path, monkeypatch, enabled, signed_in):
    recorder=qa.Recorder(tmp_path)
    monkeypatch.setattr(qa.time,'sleep',lambda *_:None)
    c=config(**{key:enabled for key in qa.SWITCHES})

    class FakeFixture:
        events=[]
        clicks=0
        ticks=0
        scroll=0
        inside=False
        def call(self,*args):
            return {}
        def evaluate(self, expression):
            if expression.endswith('window.qaSnapshot().signedIn === true'):
                return signed_in
            if expression.startswith('document.documentElement.dataset.qaFixture'):
                return True
            if expression=='location.href':
                return qa.TARGET
            if expression=='window.qaReset()':
                self.events=[]
                return None
            if expression.startswith('(() =>'):
                return [300,380] if '#scrollbox' in expression else [528,152]
            if expression.endswith('.ticks'):
                self.ticks+=1
                return self.ticks
            if expression.endswith('.clicks'):
                return self.clicks
            if expression.endswith('.scrollTop'):
                return self.scroll
            if expression.endswith('.events'):
                return self.events
            if expression=='window.qaSnapshot()':
                return {'events':self.events,'clicks':self.clicks,'scrollTop':self.scroll,'ticks':self.ticks,'signedIn':signed_in}
            raise AssertionError(expression)
        def dispatch(self, **p):
            t=p['type']; x=p['x']; y=p['y']
            if t=='mouseMoved':
                inside=410<=x<530 and 120<=y<184
                if inside!=self.inside:
                    self.events.append({'type':'pointerenter' if inside else 'pointerleave','x':x,'y':y})
                self.inside=inside
                self.events.append({'type':'pointermove','x':x,'y':y})
            if t=='mouseReleased':
                self.clicks+=1
            if t=='mouseWheel':
                self.scroll+=p['deltaY']
                self.events.append({'type':'wheel','x':x,'y':y})
    fixture=FakeFixture()
    if not signed_in:
        with pytest.raises(qa.QAError, match='mock-signed-in'):
            qa.run_search(fixture,c,recorder)
        assert not fixture.events
        recorder.close()
        return
    assertions=qa.run_search(fixture,c,recorder)
    assert all(assertions.values())
    for key in ('overshoot-reentry','timer-progress','click','scroll'):
        assert (key in assertions)==enabled
    if enabled:
        events = fixture.events
        wheel = next(i for i, e in enumerate(events) if e['type'] == 'wheel')
        assert events[wheel-1] == {'type': 'pointermove', 'x': 300, 'y': 380}
        assert all((e['x'], e['y']) == (300, 380) for e in events if e['type'] == 'wheel')
    recorder.close()


@pytest.mark.parametrize('url,allowed', [
    ('https://x.ebii.net/', True), ('https://x.ebii.net/assets/main.css', True),
    ('https://x.ebii.net:443/file', True), ('https://x.com/', False),
    ('https://x.ebii.net.evil.invalid/', False), ('http://x.ebii.net/', False),
    ('https://x.ebii.net:444/', False), ('https://user@x.ebii.net/', False),
])
def test_origin_allowlist(url, allowed):
    assert qa.allowed_url(url) is allowed


@pytest.mark.parametrize('line,allowed', [
    (b'CONNECT x.ebii.net:443 HTTP/1.1', True),
    (b'CONNECT x.com:443 HTTP/1.1', False),
    (b'CONNECT x.ebii.net:80 HTTP/1.1', False),
    (b'GET https://x.ebii.net/ HTTP/1.1', False),
])
def test_gateway_authority(line, allowed):
    assert qa.valid_connect(line+b'\r\n\r\n') is allowed


def test_signed_in_requires_qa_origin():
    cdp = Mock()
    cdp.evaluate.return_value = 'https://example.invalid/'
    assert not qa.signed_in(cdp)
    cdp.evaluate.assert_called_once_with('location.href')


def mock_search_contract():
    def entry(post_id):
        return {'content': {'itemContent': {'tweet_results': {'result': {
            '__typename': 'Tweet', 'legacy': {'id_str': post_id, 'full_text': 'synthetic QA'}
        }}}}}
    def page(ids, cursor):
        body = {'data': {'search_by_raw_query': {'search_timeline': {'timeline': {
            'instructions': [{'type': 'TimelineAddEntries', 'entries': [
                *[entry(i) for i in ids], {'content': {'cursorType': 'Bottom', 'value': cursor}}
            ]}]
        }}}}}
        return {'status': 200, 'body': json.dumps(body)}
    return {
        'pages': [page(['1001'], 'mock-cursor'), page(['1001', '1002'], '')],
        'errors': {
            'unauthorized': {'status': 401},
            'forbidden': {'status': 403},
            'rateLimited': {'status': 429},
            'temporary': {'status': 503},
            'challenge': {'status': 403, 'headers': {'cf-mitigated': 'challenge'}},
            'malformed': {'status': 200, 'body': '{invalid'},
        },
    }


def test_mock_search_contract_matches_production(tmp_path):
    from x_search.cdp_collector import decode_body
    contract = mock_search_contract()
    for page in contract['pages']:
        assert qa.read_mock_response(page) == decode_body(page)
    recorder = qa.Recorder(tmp_path)
    try:
        results = qa.verify_search_contract(contract, recorder)
        assert all(results.values())
        assert results['deduplicated-pagination']
        assert results['error-rateLimited']
    finally:
        recorder.close()


@pytest.mark.parametrize('changed', ['page-count', 'terminal', 'status', 'malformed'])
def test_mock_search_contract_rejects_mismatch(tmp_path, changed):
    contract = mock_search_contract()
    if changed == 'page-count':
        contract['pages'].pop()
    elif changed == 'terminal':
        contract['pages'][1]['body'] = contract['pages'][1]['body'].replace('"value": ""', '"value": "next"')
    elif changed == 'status':
        contract['errors']['rateLimited']['status'] = 503
    else:
        contract['errors']['malformed'] = contract['pages'][0]
    recorder = qa.Recorder(tmp_path)
    try:
        with pytest.raises(qa.QAError, match='fixture assertion failed'):
            qa.verify_search_contract(contract, recorder)
    finally:
        recorder.close()


def test_mock_search_contract_case_emits_no_input(tmp_path):
    cdp = Mock()
    cdp.call.return_value = {}
    cdp.evaluate.side_effect = [True, qa.TARGET, True, mock_search_contract(), qa.TARGET]
    recorder = qa.Recorder(tmp_path)
    try:
        results = {}
        qa.run_search_contract(cdp, recorder, results)
        assert all(results.values())
        assert [c.args[0] for c in cdp.call.call_args_list] == [
            'Page.enable', 'Runtime.enable', 'Fetch.enable', 'Page.navigate'
        ]
        cdp.dispatch.assert_not_called()
    finally:
        recorder.close()
