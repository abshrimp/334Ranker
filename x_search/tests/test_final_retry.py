import unittest
from unittest.mock import Mock, patch
from x_search import cdp_collector as mod
from x_search.config import CollectorConfig


class FinalRetry(unittest.TestCase):
    def test_retry(self):
        for code, challenge, repeat, attempts in [
            (404, False, False, 2), (404, False, True, 2),
            (404, True, False, 1), (403, False, False, 1), (429, False, False, 1)
        ]:
            calls = []
            def collect(cdp, events, config, status):
                calls.append(events)
                if len(calls) == 2:
                    self.assertEqual(events.rows, {'1': {}})
                    self.assertEqual(events.pages, 0)
                    if not repeat:
                        return ['ok']
                events.rows['1'] = {}
                events.pages = 3
                events.searching = True
                events.handle({'method': 'Network.responseReceived', 'params': {
                    'requestId': 'r', 'response': {
                        'url': 'https://x.com/i/api/graphql/example/SearchTimeline',
                        'status': code, 'headers': {'cf-mitigated': 'challenge'} if challenge else {}
                    }}})
            with patch.object(mod, 'navigate'), patch.object(mod.SearchEvents, 'pump'), \
                    patch.object(mod, 'signed_in', return_value=True), patch.object(mod, 'confirm_session'), \
                    patch.object(mod.time, 'sleep'), patch.object(mod, 'collect_final', collect):
                config = CollectorConfig('334', max_retries=2)
                if attempts == 2 and not repeat:
                    self.assertEqual(mod.run_search(Mock(), config), ['ok'])
                else:
                    with self.assertRaises(mod.CollectionError):
                        mod.run_search(Mock(), config)
                self.assertEqual(len(calls), attempts)
