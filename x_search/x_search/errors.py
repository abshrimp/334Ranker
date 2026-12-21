class CollectionError(Exception):
    """Expected failure with a user-safe message."""


class SessionError(CollectionError):
    def __init__(self, message, detail=None):
        super().__init__(message)
        self.detail = detail


class TransientError(CollectionError):
    pass


class AccessError(CollectionError):
    pass


class ResponseError(CollectionError):
    pass


class ChallengeError(AccessError):
    """Security challenge; collection must stop without retries."""


class IncompleteSearchError(ResponseError):
    """Collection stopped without confirmed pagination completion."""

    def __init__(self, detail):
        self.detail = detail
        super().__init__(f'Search incomplete: {detail}')


class ScrollGuard:
    """Bound an existing scroll loop; never infer completeness from a stall."""
    def __init__(self, count, *, clock=None):
        import time
        self.clock = clock or time.monotonic
        self.deadline = self.clock() + 360
        self.count = count
        self.idle = 0

    def observe(self, count, pending):
        self.idle = self.idle + 1 if count == self.count and not pending else 0
        self.count = count

    def reason(self):
        if self.clock() >= self.deadline:
            return 'search-time-limit'
        if self.idle >= 10:
            return 'no-new-posts'
        return None

    def require_complete(self, exhausted):
        if self.clock() >= self.deadline:
            raise IncompleteSearchError('search-time-limit')
        if not exhausted:
            raise IncompleteSearchError(self.reason() or 'scroll-cap-or-unconfirmed-end')
