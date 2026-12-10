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


def test_full_response_fields():
    # Stable fixture independent of README wording.
    example = {
        'id_str': '123', 'full_text': '334', 'retweeted': False,
        'conversation_id_str': '123', 'display_text_range': [0, 3],
        'is_quote_status': False, 'user_id_str': '456',
        'favorite_count': 3, 'retweet_count': 2, 'reply_count': 1,
        'quote_count': 0, 'bookmark_count': 4, 'views_count': '42',
        'user_mentions': [{'screen_name': 'friend', 'name': 'Friend',
                           'id_str': '789', 'indices': [0, 3]}],
        'user': {'name': 'Example', 'screen_name': 'example',
                 'avatar_image_url': 'https://example.test/avatar.png',
                 'protected': False, 'profile_bio_description': 'Example bio',
                 'followers': 12, 'following': 13, 'media_tweets': 14, 'tweets': 15},
    }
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
