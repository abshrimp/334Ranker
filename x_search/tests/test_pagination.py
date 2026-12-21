from x_search.parser import pagination_status, extract_tweets

def test_pagination():
    bottom = {"content": {"cursorType": "Bottom", "value": "next"}}
    assert pagination_status([{"type": "TimelineAddEntries", "entries": [bottom]}]) is False
    assert pagination_status([{"type": "TimelineReplaceEntry", "entry": bottom}]) is False
    assert pagination_status([{"type": "TimelineAddEntries", "entries": []}]) is None
    assert pagination_status([{"type": "TimelineAddEntries", "entries": [{"content": {}}]}]) is None
    assert pagination_status([{"type": "TimelineTerminateTimeline", "direction": "Bottom"}]) is True
    assert pagination_status([{"type": "TimelineTerminateTimeline", "direction": "Top"}]) is None
    assert pagination_status([]) is None

def test_note_and_repost():
    tweet = {"rest_id": "123", "legacy": {"full_text": "334", "retweeted_status_id_str": "789"},
             "core": {"user_results": {"result": {"rest_id": "456", "legacy": {"name": "Name", "screen_name": "user", "profile_image_url_https": "https://example.test/a"}}}},
             "note_tweet": {"note_tweet_results": {"result": {"text": "334 longer"}}}}
    result = extract_tweets([{"content": {"itemContent": {"tweet_results": {"result": tweet}}}}])[0]
    assert result["full_text"] == "334 longer"
    assert result["retweeted"] is True
    assert result["user_id_str"] == "456"
    assert result["user"]["screen_name"] == "user"


def test_scroll_guard():
    import pytest
    from x_search.errors import ScrollGuard, IncompleteSearchError
    clock = [0]
    guard = ScrollGuard(10, clock=lambda: clock[0])
    guard.observe(10, False)
    guard.observe(10, False)
    guard.observe(10, True)
    assert guard.reason() is None
    for _ in range(9):
        guard.observe(10, False)
        assert guard.reason() is None
    guard.observe(10, False)
    assert guard.reason() == 'no-new-posts'
    with pytest.raises(IncompleteSearchError, match='no-new-posts'):
        guard.require_complete(False)
    guard.require_complete(True)
    guard.observe(11, False)
    assert guard.reason() is None
    with pytest.raises(IncompleteSearchError, match='scroll-cap-or-unconfirmed-end'):
        guard.require_complete(False)
    clock[0] = 360
    with pytest.raises(IncompleteSearchError, match='search-time-limit'):
        guard.require_complete(True)


def test_bottom_cursor_requires_explicit_string():
    def status(content):
        return pagination_status([{"type": "TimelineAddEntries", "entries": [{"content": content}]}])
    assert status({"cursorType": "Bottom", "value": ""}) is True
    for value in (None, False, 0, [], {}):
        assert status({"cursorType": "Bottom", "value": value}) is None
    assert status({"cursorType": "Bottom"}) is None
    assert status({"cursorType": "Bottom", "value": "next"}) is False
