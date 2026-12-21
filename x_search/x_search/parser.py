def as_dict(value):
    return value if isinstance(value, dict) else {}


def as_list(value):
    return value if isinstance(value, list) else []


def unwrap_tweet(result):
    if not isinstance(result, dict):
        return None
    tn = result.get("__typename")
    if tn == "TweetWithVisibilityResults":
        return as_dict(result.get("tweet")) or None
    if tn == "Tweet":
        return result
    return result if tn is None else None

def extract_tweets(entries):
    out = []
    for entry in as_list(entries):
        content = as_dict(as_dict(entry).get("content"))
        if isinstance(content.get("items"), list):
            out.extend(extract_tweets([{"content": as_dict(m).get("item")} for m in content["items"]]))
        item = as_dict(content.get("itemContent"))
        tweet = unwrap_tweet(as_dict(item.get("tweet_results")).get("result"))
        if not tweet:
            continue

        legacy = as_dict(tweet.get("legacy"))
        details = as_dict(tweet.get("details"))
        counts = as_dict(tweet.get("counts"))
        if not isinstance(legacy.get("id_str") or tweet.get("rest_id"), str):
            continue
        entities = as_dict(legacy.get("entities"))
        core = as_dict(tweet.get("core"))
        user = as_dict(as_dict(core.get("user_results")).get("result"))
        user_core = as_dict(user.get("core"))
        user_legacy = as_dict(user.get("legacy"))
        note = as_dict(as_dict(as_dict(tweet.get("note_tweet")).get("note_tweet_results")).get("result"))
        user_bio = as_dict(user.get("profile_bio"))
        user_avatar = as_dict(user.get("avatar"))
        user_privacy = as_dict(user.get("privacy"))
        rel = as_dict(user.get("relationship_counts"))
        tc = as_dict(user.get("tweet_counts"))
        views = as_dict(tweet.get("views"))

        mentions = [
            {
                "screen_name": m.get("screen_name"),
                "name": m.get("name"),
                "id_str": m.get("id_str"),
                "indices": m.get("indices"),
            }
            for m in as_list(entities.get("user_mentions")) if isinstance(m, dict)
        ]

        out.append({
            "id_str": legacy.get("id_str") or tweet.get("rest_id"),
            "full_text": note.get("text") if isinstance(note.get("text"), str) else details.get("full_text", legacy.get("full_text")),
            "retweeted": bool(legacy.get("retweeted_status_result") or legacy.get("retweeted_status_id_str") or tweet.get("retweeted_status_result") or tweet.get("retweeted_status_results") or tweet.get("repost_results")),
            "conversation_id_str": legacy.get("conversation_id_str"),
            "display_text_range": details.get("display_text_range", legacy.get("display_text_range")),
            "is_quote_status": legacy.get("is_quote_status"),
            "user_id_str": legacy.get("user_id_str") or user.get("rest_id"),
            "favorite_count": counts.get("favorite_count", legacy.get("favorite_count")),
            "retweet_count": counts.get("retweet_count", legacy.get("retweet_count")),
            "reply_count": counts.get("reply_count", legacy.get("reply_count")),
            "quote_count": counts.get("quote_count", legacy.get("quote_count")),
            "bookmark_count": counts.get("bookmark_count", legacy.get("bookmark_count")),
            "views_count": views.get("count"),
            "user_mentions": mentions,
            "user": {
                "name": user_core.get("name") or user_legacy.get("name"),
                "screen_name": user_core.get("screen_name") or user_legacy.get("screen_name"),
                "avatar_image_url": user_avatar.get("image_url") or user_legacy.get("profile_image_url_https"),
                "protected": user_privacy.get("protected"),
                "profile_bio_description": user_bio.get("description"),
                "followers": rel.get("followers"),
                "following": rel.get("following"),
                "media_tweets": tc.get("media_tweets"),
                "tweets": tc.get("tweets"),
            },
        })
    return out

def timeline_instructions(data):
    try:
        instructions = data.get("data", data)["search_by_raw_query"]["search_timeline"]["timeline"]["instructions"]
    except (KeyError, TypeError, AttributeError):
        return None
    return instructions if isinstance(instructions, list) else None


def parse_search_timeline(data):
    results = []
    for inst in timeline_instructions(data) or []:
        inst = as_dict(inst)
        results.extend(extract_tweets(inst.get("entries")))
        if isinstance(inst.get("moduleItems"), list):
            results.extend(extract_tweets([{"content": as_dict(m).get("item")} for m in inst["moduleItems"]]))
    return results

def pagination_status(instructions):
    """Return True for a terminal bottom cursor, False for a continuation, None if unknown."""
    state = None
    terminated = False
    for instruction in instructions:
        inst = as_dict(instruction)
        kind = inst.get("type") or inst.get("__typename")
        if kind == "TimelineTerminateTimeline" and str(inst.get("direction", "")).lower() == "bottom":
            terminated = True
        entries = as_list(inst.get("entries"))
        if kind == "TimelineReplaceEntry":
            entries = [inst.get("entry")]
        for entry in entries:
            content = as_dict(as_dict(entry).get("content"))
            if str(content.get("cursorType") or content.get("cursor_type") or "").lower() == "bottom":
                value = content.get("value")
                if isinstance(value, str):
                    state = value == ""
                else:
                    # Missing or malformed cursor values do not establish an end.
                    state = None
    return True if terminated else state
