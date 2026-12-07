from .config import CollectorConfig
async def collect(*args, **kwargs):
    from .collector import collect as implementation
    return await implementation(*args, **kwargs)
from .parser import parse_search_timeline, extract_tweets

from .errors import CollectionError, SessionError, AccessError, TransientError, ResponseError

__all__ = ["CollectorConfig", "collect", "parse_search_timeline", "extract_tweets",
           "CollectionError", "SessionError", "AccessError", "TransientError", "ResponseError"]
