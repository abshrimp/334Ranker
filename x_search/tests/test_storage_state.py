import asyncio
import inspect

from patchright.async_api import BrowserType

from x_search.collector import apply_storage_state


class FakeContext:
    def __init__(self):
        self.cookies, self.scripts = [], []

    async def add_cookies(self, cookies):
        self.cookies.extend(cookies)

    async def add_init_script(self, script):
        self.scripts.append(script)


def test_persistent_context_has_no_storage_state_option():
    # Regression: passing storage_state raised TypeError (unexpected-error).
    assert 'storage_state' not in inspect.signature(BrowserType.launch_persistent_context).parameters


def test_apply_storage_state_restores_cookies_and_local_storage():
    ctx = FakeContext()
    state = {'cookies': [{'name': 'auth_token', 'value': 'x', 'domain': '.x.com', 'path': '/'}],
             'origins': [{'origin': 'https://x.com', 'localStorage': [{'name': 'k', 'value': 'v'}]}]}
    asyncio.run(apply_storage_state(ctx, state))
    assert ctx.cookies == state['cookies']
    assert len(ctx.scripts) == 1 and '"https://x.com"' in ctx.scripts[0]


def test_apply_storage_state_skips_empty_origins():
    ctx = FakeContext()
    asyncio.run(apply_storage_state(ctx, {'cookies': [], 'origins': [{'origin': 'https://x.com', 'localStorage': []}]}))
    assert ctx.cookies == [] and ctx.scripts == []
