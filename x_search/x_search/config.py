from dataclasses import dataclass, field

@dataclass
class CollectorConfig:
    query: str
    session_path: str = "x_session.json"
    headless: bool = True
    max_scroll: int = 100
    scroll_wait_ms: int = 2500
    scroll_px: int = 3000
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

    def __post_init__(self):
        import math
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
