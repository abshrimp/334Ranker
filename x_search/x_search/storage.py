"""Validate and write JSON without exposing session contents in logs."""
import json
import os
import tempfile
import time
from pathlib import Path
from .errors import SessionError


def validate_session(state):
    if not isinstance(state, dict) or not isinstance(state.get('cookies'), list) or not isinstance(state.get('origins'), list):
        raise SessionError('storage_state の形式が不正です（cookies / origins が必要）。')
    if not all(isinstance(c, dict) for c in state['cookies']):
        raise SessionError('Cookie の形式が不正です。')
    if has_valid_session_cookie(state['cookies']):
        return state
    raise SessionError('有効期限内の X ログイン Cookie がありません。再ログインしてください。')


def has_valid_session_cookie(cookies):
    """Check local cookie metadata only; server-side validity is not guaranteed."""
    for c in cookies:
        if not isinstance(c, dict):
            continue
        domain = c.get('domain', '')
        expires = c.get('expires', -1)
        if (c.get('name') == 'auth_token' and c.get('value') and
                isinstance(domain, str) and domain.lstrip('.').lower() in ('x.com', 'twitter.com') and
                isinstance(expires, (int, float)) and (expires == -1 or expires > time.time())):
            return True
    return False


def load_session(path):
    try:
        with open(path, encoding='utf-8') as f:
            return validate_session(json.load(f))
    except FileNotFoundError as exc:
        raise SessionError('セッションファイルがありません。scripts.save_login で作成してください。') from exc
    except (ValueError, OSError) as exc:
        raise SessionError('セッションファイルを読み込めません。JSON の形式とアクセス権を確認してください。') from exc


def atomic_json(path, value):
    target = Path(path)
    tmp = None
    try:
        with tempfile.NamedTemporaryFile(mode='w', encoding='utf-8', dir=target.parent,
                                         prefix='.' + target.name + '.', suffix='.tmp', delete=False) as f:
            tmp = f.name
            json.dump(value, f, ensure_ascii=False, indent=2, allow_nan=False)
            f.write('\n')
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp, target)
    finally:
        if tmp is not None:
            try:
                os.unlink(tmp)
            except FileNotFoundError:
                pass
