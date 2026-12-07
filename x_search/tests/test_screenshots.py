import asyncio
from unittest.mock import AsyncMock, Mock
from x_search.collector import capture_search_page

def test_capture_search_only(tmp_path):
    page = Mock(url='https://x.com/search?q=334')
    page.screenshot = AsyncMock()
    events = []
    asyncio.run(capture_search_page(page, str(tmp_path), 'capture', events.append))
    assert page.screenshot.await_count == 1
    assert page.screenshot.call_args.kwargs['path'].endswith('capture.png')
    assert page.screenshot.call_args.kwargs['mask']
    assert events == ['screenshot-saved']

def test_skip_login_page(tmp_path):
    page = Mock(url='https://x.com/i/flow/login')
    page.screenshot = AsyncMock()
    events = []
    asyncio.run(capture_search_page(page, str(tmp_path), 'capture', events.append))
    page.screenshot.assert_not_awaited()
    assert events == ['screenshot-skipped']

def test_capture_failure_is_nonfatal(tmp_path):
    page = Mock(url='https://x.com/search?q=334')
    page.screenshot = AsyncMock(side_effect=RuntimeError('failed'))
    events = []
    asyncio.run(capture_search_page(page, str(tmp_path), 'capture', events.append))
    assert events == ['screenshot-skipped']
