class CollectionError(Exception):
    """Expected failure with a user-safe message."""


class SessionError(CollectionError):
    pass


class TransientError(CollectionError):
    pass


class AccessError(CollectionError):
    pass


class ResponseError(CollectionError):
    pass


class ChallengeError(AccessError):
    """Security challenge; collection must stop without retries."""
