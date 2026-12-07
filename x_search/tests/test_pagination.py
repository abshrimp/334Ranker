from x_search.parser import pagination_status, extract_tweets

def test_pagination():
    bottom = {"content": {"cursorType": "Bottom", "value": "next"}}
    assert pagination_status([{"type": "TimelineAddEntries", "entries": [bottom]}]) is False
    assert pagination_status([{"type": "TimelineReplaceEntry", "entry": bottom}]) is False
    assert pagination_status([{"type": "TimelineAddEntries", "entries": []}]) is True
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
