import asyncio
from types import SimpleNamespace
from unittest.mock import AsyncMock
from x_search.collector import is_challenge, observe_challenge
from x_search.errors import AccessError, ChallengeError

def test_identifies_challenge_header():
    assert is_challenge(SimpleNamespace(headers={'cf-mitigated': 'challenge'}))
    assert not is_challenge(SimpleNamespace(headers={}))
    assert not is_challenge(None)
    assert issubclass(ChallengeError, AccessError)

def test_diagnostic_observation_is_bounded():
    capture, sleep = AsyncMock(), AsyncMock()
    events = []
    asyncio.run(observe_challenge(capture, events.append, sleep=sleep))
    assert events == ['challenge-observing']
    assert [c.args for c in sleep.await_args_list] == [(5,), (5,), (5,)]
    assert [c.args for c in capture.await_args_list] == [('challenge-05s',), ('challenge-10s',), ('challenge-15s',)]
