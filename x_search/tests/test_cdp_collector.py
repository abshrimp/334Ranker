import base64
import json
from types import SimpleNamespace
import pytest
from x_search.cdp_collector import check_status, decode_body, login_url, SearchEvents
from x_search.errors import AccessError, ChallengeError, ResponseError, SessionError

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

@pytest.mark.parametrize('code,kind', [(401,SessionError),(403,AccessError),(429,AccessError),(500,ResponseError)])
def test_http_failures(code,kind):
    with pytest.raises(kind):
        check_status(code)
    with pytest.raises(ChallengeError):
        check_status(200,{'CF-Mitigated':'challenge'})

def test_search_events_only_process_completed_responses():
    class FakeCDP:
        def call(self, method, params):
            assert method == 'Network.getResponseBody'
            assert params == {'requestId':'r'}
            return {'body':json.dumps(timeline([{'type':'TimelineTerminateTimeline','direction':'Bottom'}]))}
    seen=[]
    events=SearchEvents(FakeCDP(),SimpleNamespace(endpoint_keyword='SearchTimeline'),lambda *args: seen.append(args),None)
    events.searching=True
    events.handle({'method':'Network.responseReceived','params':{'requestId':'r','response':{'url':'https://x.com/i/api/graphql/example/SearchTimeline','status':200}}})
    assert not seen
    events.handle({'method':'Network.loadingFinished','params':{'requestId':'r'}})
    assert seen == [([],1,True)]
    assert not events.pending
    assert login_url('https://x.com/account/access')
    assert not login_url('https://x.com/home')
