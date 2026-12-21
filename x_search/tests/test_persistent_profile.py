import asyncio
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock

import pytest

from x_search import collector
from x_search.config import CollectorConfig
from x_search.errors import AccessError, TransientError
from x_search.storage import atomic_json, has_valid_session_cookie


COOKIE = {'name': 'auth_token', 'value': 'dummy', 'domain': '.x.com', 'expires': -1}
STATE = {'cookies': [COOKIE], 'origins': []}


@pytest.mark.parametrize('field,value', [
    ('profile_dir', ''), ('profile_dir', '  '), ('profile_lock_timeout_sec', -1),
    ('profile_lock_timeout_sec', float('nan')), ('force_storage_state', 'true'),
    ('initial_wait_jitter_ms', -1), ('scroll_wait_jitter_ms', 60001),
    ('scroll_wait_jitter_ms', 0.5), ('initial_wait_jitter_ms', True),
    ('scroll_px_jitter', -1), ('scroll_px_jitter', 1001), ('scroll_px_jitter', 0.5), ('scroll_px_jitter', True),
])
def test_config_validation(field, value):
    with pytest.raises(ValueError):
        CollectorConfig('334', **{field: value})


def test_cookie_metadata():
    assert has_valid_session_cookie([COOKIE])
    assert not has_valid_session_cookie([])
    assert not has_valid_session_cookie([{**COOKIE, 'expires': 1}])
    assert not has_valid_session_cookie([{**COOKIE, 'domain': 'not-x.com'}])
    assert not has_valid_session_cookie([{**COOKIE, 'value': ''}])


def test_lock_contention_and_release(tmp_path):
    config = CollectorConfig('334', profile_dir=str(tmp_path/'profile'), profile_lock_timeout_sec=0)
    other = CollectorConfig('334', profile_dir=str(tmp_path/'other'), profile_lock_timeout_sec=0)

    async def run():
        with pytest.raises(AccessError):
            async with collector.profile_directory(config) as path:
                async with collector.profile_directory(other):
                    with pytest.raises(TransientError):
                        async with collector.profile_directory(config):
                            pytest.fail('second lock unexpectedly acquired')
                raise AccessError('stopped')
        async with collector.profile_directory(config) as path:
            assert Path(path).is_dir()
    asyncio.run(run())
    assert (tmp_path/'profile').is_dir()


def test_temp_profile_removed():
    async def run():
        async with collector.profile_directory(CollectorConfig('334')) as path:
            assert Path(path).is_dir()
        assert not Path(path).exists()
    asyncio.run(run())


@pytest.mark.parametrize('existing,force,inject', [
    (True, False, False), (False, False, True), (True, True, True),
])
def test_persistent_attempt_injection_and_error_cleanup(tmp_path, existing, force, inject):
    session = tmp_path/'session.json'
    if inject:
        atomic_json(session, STATE)
    config = CollectorConfig('334', session_path=str(session), profile_dir=str(tmp_path/'profile'),
                             force_storage_state=force, profile_lock_timeout_sec=0)
    page = SimpleNamespace(url='https://x.com/search', on=Mock(), remove_listener=Mock(),
                           set_default_timeout=Mock(), goto=AsyncMock(return_value=SimpleNamespace(status=403, headers={})))
    context = SimpleNamespace(pages=[page], cookies=AsyncMock(return_value=[COOKIE] if existing else []),
                              add_cookies=AsyncMock(), add_init_script=AsyncMock(), close=AsyncMock())
    launch = AsyncMock(return_value=context)
    playwright = SimpleNamespace(chromium=SimpleNamespace(launch_persistent_context=launch))
    async def run():
        with pytest.raises(AccessError):
            await collector._attempt(playwright, config, None)
        async with collector.profile_directory(config):
            assert Path(config.profile_dir).is_dir()
    asyncio.run(run())
    assert launch.await_args.kwargs['user_data_dir'] == config.profile_dir
    assert context.add_cookies.await_count == int(inject)
    context.close.assert_awaited_once()
