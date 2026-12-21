import asyncio
from unittest.mock import AsyncMock, Mock, patch
import pytest
from x_search import collector
from x_search.config import CollectorConfig
from x_search.errors import SessionError, TransientError
from patchright.async_api import TimeoutError as PatchrightTimeout

def test_wait_until_absolute_timestamp():
    clock = [1000]
    delays = []
    async def sleep(seconds):
        delays.append(seconds)
        clock[0] += round(seconds * 1000)
    asyncio.run(collector.wait_for_start(3500, now=lambda: clock[0], sleep=sleep))
    assert delays == [1.0, 1.0, 0.5]
    asyncio.run(collector.wait_for_start(1000, now=lambda: clock[0], sleep=sleep))
    assert len(delays) == 3

def page_mock(url='https://x.com/home'):
    page = Mock()
    page.url = url
    page.goto = AsyncMock(return_value=Mock(status=200, headers={}))
    page.get_by_test_id.return_value.wait_for = AsyncMock()
    return page

def test_prepare_before_wait():
    page = page_mock()
    events = []
    config = CollectorConfig('334', start_at_ms=3500)
    with patch.object(collector.time, 'time_ns', return_value=1000000000), patch.object(collector, 'wait_for_start', new=AsyncMock()) as wait:
        asyncio.run(collector.prepare_session(page, config, lambda code: events.append(code)))
        wait.assert_awaited_once_with(3500)
    page.goto.assert_awaited_once_with('https://x.com/home', wait_until='domcontentloaded', timeout=config.timeout_ms)
    assert events == ['login-check', 'browser-ready', 'waiting-for-start']

def test_login_redirect_stops_before_search():
    page = page_mock('https://x.com/i/flow/login')
    with pytest.raises(SessionError):
        asyncio.run(collector.prepare_session(page, CollectorConfig('334', start_at_ms=0)))
    page.get_by_test_id.assert_not_called()

def test_unconfirmed_login_retries():
    page = page_mock()
    page.get_by_test_id.return_value.wait_for.side_effect = PatchrightTimeout('timeout')
    with pytest.raises(TransientError):
        asyncio.run(collector.prepare_session(page, CollectorConfig('334', start_at_ms=0)))

def test_invalid_timestamp():
    with pytest.raises(ValueError):
        CollectorConfig('334', start_at_ms=-1)


def test_prepare_without_scheduled_start():
    page = page_mock()
    events = []
    config = CollectorConfig('334', verify_home_before_search=True)
    with patch.object(collector, 'wait_for_start', new=AsyncMock()) as wait:
        asyncio.run(collector.prepare_session(page, config, events.append))
        wait.assert_not_awaited()
    assert events == ['login-check', 'browser-ready']
    page.goto.assert_awaited_once_with('https://x.com/home', wait_until='domcontentloaded', timeout=config.timeout_ms)
