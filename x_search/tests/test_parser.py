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