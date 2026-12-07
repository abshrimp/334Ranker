import asyncio
import json
from unittest.mock import AsyncMock, patch
import pytest
from x_search.config import CollectorConfig
from x_search import collector
from x_search.errors import AccessError, SessionError, TransientError, ResponseError
from x_search.storage import atomic_json, load_session, validate_session
from x_search.parser import extract_tweets, timeline_instructions


def session():
    return {'cookies': [{'name': 'auth_token', 'value': 'dummy', 'domain': '.x.com', 'expires': -1}], 'origins': []}


@pytest.mark.parametrize('status,kind', [(401, SessionError), (403, AccessError), (429, AccessError), (503, TransientError), (400, ResponseError)])
def test_status(status, kind):
    with pytest.raises(kind):
        collector.check_status(status)


def test_session(tmp_path):
    p = tmp_path / 'session.json'
    with pytest.raises(SessionError):
        load_session(p)
    p.write_text('{')
    with pytest.raises(SessionError):
        load_session(p)
    atomic_json(p, session())
    assert load_session(p) == session()
    state = session()
    state['cookies'][0]['expires'] = 1
    with pytest.raises(SessionError):
        validate_session(state)


def test_atomic_failure(tmp_path):
    p = tmp_path / 'result.json'
    atomic_json(p, [1])
    with pytest.raises(TypeError):
        atomic_json(p, object())
    assert json.loads(p.read_text()) == [1]
    assert list(tmp_path.iterdir()) == [p]


def test_parser_malformed():
    assert extract_tweets([None, 'bad', {'content': []}, {'content': {'itemContent': {'tweet_results': None}}}]) == []
    assert timeline_instructions({'data': None}) is None


@pytest.mark.parametrize('kwargs', [{'max_retries': -1}, {'timeout_ms': 0}, {'retry_base_sec': float('nan')}, {'max_scroll': -1}])
def test_config(kwargs):
    with pytest.raises(ValueError):
        CollectorConfig('334', **kwargs)


@pytest.mark.parametrize('error,attempts,success', [(TransientError('timeout'), 3, True), (AccessError('429'), 1, False), (TransientError('timeout'), 3, False)])
def test_retry(tmp_path, error, attempts, success):
    p = tmp_path / 'session.json'
    atomic_json(p, session())
    config = CollectorConfig('334', session_path=str(p))
    sequence = [error, error, []] if success else [error] * attempts
    with patch.object(collector, 'async_playwright') as manager, patch.object(collector, '_attempt', new=AsyncMock(side_effect=sequence)) as operation, patch.object(collector.asyncio, 'sleep', new=AsyncMock()) as sleep:
        manager.return_value.__aenter__ = AsyncMock()
        manager.return_value.__aexit__ = AsyncMock(return_value=False)
        if success:
            assert asyncio.run(collector.collect(config)) == []
        else:
            with pytest.raises(type(error)):
                asyncio.run(collector.collect(config))
        assert operation.await_count == attempts
        assert sleep.await_count == attempts - 1


def test_readme_response_example():
    from pathlib import Path
    text = (Path(__file__).resolve().parents[1] / 'README.md').read_text(encoding='utf-8')
    example = json.loads(text.split('```json\n', 1)[1].split('```', 1)[0])[0]
    u = example['user']
    legacy = {k: v for k, v in example.items() if k not in ('user', 'views_count', 'user_mentions')}
    legacy['entities'] = {'user_mentions': example['user_mentions']}
    tweet = {'__typename': 'Tweet', 'legacy': legacy, 'views': {'count': example['views_count']}, 'core': {'user_results': {'result': {
        'core': {'name': u['name'], 'screen_name': u['screen_name']},
        'avatar': {'image_url': u['avatar_image_url']},
        'privacy': {'protected': u['protected']},
        'profile_bio': {'description': u['profile_bio_description']},
        'relationship_counts': {'followers': u['followers'], 'following': u['following']},
        'tweet_counts': {'media_tweets': u['media_tweets'], 'tweets': u['tweets']},
    }}}}
    assert extract_tweets([{'content': {'itemContent': {'tweet_results': {'result': tweet}}}}]) == [example]
