from dataclasses import dataclass, field
import random

@dataclass
class CollectorConfig:
    query: str
    session_path: str = "x_session.json"
    headless: bool = True
    max_scroll: int = 400
    scroll_wait_ms: int = 4000
    scroll_px: int = 800
    timeout_ms: int = 60000
    initial_wait_ms: int = 5000
    endpoint_keyword: str = "SearchTimeline"
    extra_context_args: dict = field(default_factory=dict)
    max_retries: int = 2
    retry_base_sec: float = 2.0
    retry_max_sec: float = 15.0
    response_timeout_ms: int = 15000
    start_at_ms: int | None = None
    screenshot_dir: str | None = None
    early_at_ms: int | None = None
    profile_dir: str | None = None
    profile_lock_timeout_sec: int = 30
    force_storage_state: bool = False
    initial_wait_jitter_ms: int = 2000
    scroll_wait_jitter_ms: int = 1000
    scroll_px_jitter: int = 150
    first_scroll_jitter_ms: int = 0
    scroll_batch_size: int = 10
    scroll_batch_pause_ms: int = 0
    verify_home_before_search: bool = False
    early_response_timeout_ms: int = 30000

    def __post_init__(self):
        import math
        if type(self.early_response_timeout_ms) is not int or not 1 <= self.early_response_timeout_ms <= 120000:
            raise ValueError("early_response_timeout_ms must be 1..120000")
        if self.start_at_ms is not None and (type(self.start_at_ms) is not int or self.start_at_ms < 0):
            raise ValueError('start_at_ms は非負の UNIX ミリ秒を指定してください。')
        if self.early_at_ms is not None and (type(self.early_at_ms) is not int or self.early_at_ms < 0 or self.start_at_ms is None or self.early_at_ms >= self.start_at_ms):
            raise ValueError('Invalid early search schedule')
        if not self.query.strip() or not self.endpoint_keyword:
            raise ValueError('query / endpoint_keyword を空にできません。')
        if min(self.max_scroll, self.max_retries, self.scroll_wait_ms, self.initial_wait_ms) < 0:
            raise ValueError('回数・待機時間は 0 以上にしてください。')
        if min(self.scroll_px, self.timeout_ms, self.response_timeout_ms) <= 0:
            raise ValueError('スクロール量・タイムアウトは正の値にしてください。')
        if not all(math.isfinite(v) and v > 0 for v in (self.retry_base_sec, self.retry_max_sec)):
            raise ValueError('リトライ待機時間は有限の正の値にしてください。')
        if self.retry_base_sec > self.retry_max_sec:
            raise ValueError('retry_base_sec は retry_max_sec 以下にしてください。')
        if 'storage_state' in self.extra_context_args:
            raise ValueError('storage_state は session_path で指定してください。')

        if self.profile_dir is not None and (not isinstance(self.profile_dir, str) or not self.profile_dir.strip() or '\x00' in self.profile_dir):
            raise ValueError('profile_dir は有効なディレクトリパスを指定してください。')
        if type(self.profile_lock_timeout_sec) is not int or not 0 <= self.profile_lock_timeout_sec <= 3600:
            raise ValueError('profile_lock_timeout_sec は 0〜3600 の整数を指定してください。')
        if type(self.force_storage_state) is not bool:
            raise ValueError('force_storage_state は bool を指定してください。')
        for v in (self.initial_wait_jitter_ms, self.scroll_wait_jitter_ms, self.first_scroll_jitter_ms):
            if type(v) is not int or not 0 <= v <= 60000:
                raise ValueError('jitter は 0〜60000 ms の整数を指定してください。')
        if type(self.scroll_px_jitter) is not int or not 0 <= self.scroll_px_jitter <= 1000:
            raise ValueError('scroll_px_jitter は 0〜1000 px の整数を指定してください。')
        if type(self.scroll_batch_size) is not int or not 1 <= self.scroll_batch_size <= 200:
            raise ValueError('scroll_batch_size は 1〜200 の整数を指定してください。')
        if type(self.scroll_batch_pause_ms) is not int or not 0 <= self.scroll_batch_pause_ms <= 60000:
            raise ValueError('scroll_batch_pause_ms は 0〜60000 ms の整数を指定してください。')
        if type(self.verify_home_before_search) is not bool:
            raise ValueError('verify_home_before_search は bool を指定してください。')


def wait_with_jitter(base_ms, jitter_ms):
    # Spread server load and reduce synchronized temporary communication failures.
    # This is not for detection avoidance or simulating human operation.
    return base_ms + random.randint(0, jitter_ms) if jitter_ms else base_ms


def scroll_with_jitter(base_px, jitter_px):
    # Only reduce the baseline distance to retain at least as much overlap
    # between successive views; never increase it or reverse direction.
    # This is not for detection avoidance or simulating human operation.
    limit = min(jitter_px, base_px - 1)
    return base_px - random.randint(0, limit) if limit else base_px


def scroll_pause_ms(config, index):
    # Initial jitter spreads concurrent requests; fixed batch pauses reduce
    # sustained request load. Neither imitates human actions nor guarantees
    # avoiding account restrictions or suspensions.
    if index == 0:
        return wait_with_jitter(0, config.first_scroll_jitter_ms)
    if index % config.scroll_batch_size == 0:
        return config.scroll_batch_pause_ms
    return 0
