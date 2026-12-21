from x_search.parser import parse_search_timeline

def test_parse_empty():
    assert parse_search_timeline({}) == []

def test_parse_basic():
    data = {
        "data": {"search_by_raw_query": {"search_timeline": {"timeline": {
            "instructions": [{"entries": [{
                "content": {"itemContent": {"tweet_results": {"result": {
                    "__typename": "Tweet",
                    "rest_id": "1",
                    "legacy": {"full_text": "334", "id_str": "1"},
                    "core": {"user_results": {"result": {
                        "core": {"name": "n", "screen_name": "s"}
                    }}},
                }}}}
            }]}]
        }}}}
    }
    tweets = parse_search_timeline(data)
    assert len(tweets) == 1
    assert tweets[0]["full_text"] == "334"

def test_parse_modern_unwrapped_search():
    from x_search.parser import timeline_instructions, pagination_status

    tweet = {
        "__typename": "Tweet",
        "rest_id": "2134314069310292203",
        "details": {"full_text": "334", "display_text_range": [0, 3]},
        "counts": {"favorite_count": 0, "retweet_count": 2},
        "core": {"user_results": {"result": {
            "rest_id": "123", "core": {"screen_name": "example"}
        }}},
    }
    entries = [
        {"content": {"itemContent": {"tweet_results": {"result": tweet}}}},
        {"content": {"cursor_type": "Bottom", "value": "next"}},
    ]
    data = {"search_by_raw_query": {"search_timeline": {"timeline": {
        "instructions": [{"__typename": "TimelineAddEntries", "entries": entries}]
    }}}}
    rows = parse_search_timeline(data)
    assert len(rows) == 1
    assert rows[0]["id_str"] == tweet["rest_id"]
    assert rows[0]["full_text"] == "334"
    assert rows[0]["user"]["screen_name"] == "example"
    assert rows[0]["favorite_count"] == 0
    assert rows[0]["retweet_count"] == 2
    assert rows[0]["display_text_range"] == [0, 3]
    assert pagination_status(timeline_instructions(data)) is False
    assert parse_search_timeline({"data": data}) == rows
