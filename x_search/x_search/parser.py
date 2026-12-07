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
        item = as_dict(content.get("itemContent"))
        tweet = unwrap_tweet(as_dict(item.get("tweet_results")).get("result"))
        if not tweet:
            continue

        legacy = as_dict(tweet.get("legacy"))
        if not isinstance(legacy.get("id_str") or tweet.get("rest_id"), str):
            continue
        entities = as_dict(legacy.get("entities"))
        core = as_dict(tweet.get("core"))
        user = as_dict(as_dict(core.get("user_results")).get("result"))
        user_core = as_dict(user.get("core"))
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
            "full_text": legacy.get("full_text"),
            "conversation_id_str": legacy.get("conversation_id_str"),
            "display_text_range": legacy.get("display_text_range"),
            "is_quote_status": legacy.get("is_quote_status"),
            "user_id_str": legacy.get("user_id_str"),
            "favorite_count": legacy.get("favorite_count"),
            "retweet_count": legacy.get("retweet_count"),
            "reply_count": legacy.get("reply_count"),
            "quote_count": legacy.get("quote_count"),
            "bookmark_count": legacy.get("bookmark_count"),
            "views_count": views.get("count"),
            "user_mentions": mentions,
            "user": {
                "name": user_core.get("name"),
                "screen_name": user_core.get("screen_name"),
                "avatar_image_url": user_avatar.get("image_url"),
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
        instructions = data["data"]["search_by_raw_query"]["search_timeline"]["timeline"]["instructions"]
    except (KeyError, TypeError):
        return None
    return instructions if isinstance(instructions, list) else None


def parse_search_timeline(data):
    results = []
    for inst in timeline_instructions(data) or []:
        results.extend(extract_tweets(as_dict(inst).get("entries")))
    return results
