"""Restricted SSH forced command for the ranker NDJSON collector (Linux VM)."""
import argparse
import fcntl
import json
import math
import os
from pathlib import Path
import shlex
import signal
import subprocess
import sys
import time

LIMITS = {
    '--max-scroll': (int, 0, 200),
    '--scroll-wait': (int, 100, 60000),
    '--timeout': (int, 100, 120000),
    '--response-timeout': (int, 100, 120000),
    '--max-retries': (int, 0, 4),
    '--retry-base': (float, 0.001, 60),
    '--retry-max': (float, 0.001, 60),
    '--start-at-ms': (int, 0, 2**53 - 1),
    '--early-at-ms': (int, 0, 2**53 - 1),
}

def collector_args(command, now_ms):
    if len(command) > 16384:
        raise ValueError('request too long')
    words = shlex.split(command)
    if not words or words[0] != 'collect-v1' or len(words) % 2 != 1:
        raise ValueError('invalid command')
    options = {}
    for flag, value in zip(words[1::2], words[2::2]):
        if flag in options:
            raise ValueError('duplicate option')
        if flag == '--query':
            if not value.strip() or len(value) > 4096 or any(ord(c) < 32 for c in value):
                raise ValueError('invalid query')
        elif flag in LIMITS:
            convert, low, high = LIMITS[flag]
            number = convert(value)
            if not math.isfinite(number) or not low <= number <= high:
                raise ValueError('invalid value')
            if flag in ('--start-at-ms', '--early-at-ms') and number > now_ms + 3600000:
                raise ValueError('start time too far in future')
        else:
            raise ValueError('unsupported option')
        options[flag] = value
    if not ({'--query'} | (set(LIMITS) - {'--start-at-ms','--early-at-ms'})) <= options.keys():
        raise ValueError('missing option')
    if '--early-at-ms' in options and ('--start-at-ms' not in options or int(options['--early-at-ms']) >= int(options['--start-at-ms'])):
        raise ValueError('invalid early schedule')
    if float(options['--retry-base']) > float(options['--retry-max']):
        raise ValueError('invalid retry range')
    return [f'{flag}={value}' for flag, value in options.items()]

def verify_vm_clock(run=subprocess.run):
    try:
        result = run(['timedatectl','show','--property=NTPSynchronized','--value'], capture_output=True, text=True, timeout=5, check=False)
        return result.returncode == 0 and result.stdout.strip() == 'yes'
    except (OSError, subprocess.TimeoutExpired):
        return False


def main():
    parser = argparse.ArgumentParser()
    credentials = parser.add_mutually_exclusive_group(required=True)
    credentials.add_argument('--session')
    credentials.add_argument('--chrome-profile', help='Dedicated Chrome user data directory (direct CDP)')
    parser.add_argument('--chrome-binary', default='google-chrome')
    parser.add_argument('--headed', action='store_true', help='Use the VM display (or xvfb-run)')
    args = parser.parse_args()
    try:
        forwarded = collector_args(os.environ.get('SSH_ORIGINAL_COMMAND', ''), int(time.time()*1000))
        session = Path(args.chrome_profile or args.session).expanduser().resolve(strict=True)
        if args.chrome_profile:
            if not session.is_dir() or not args.headed:
                raise ValueError('CDP requires an existing profile and --headed')
        elif not session.is_file():
            raise ValueError('invalid session')
    except (ValueError, OSError, OverflowError):
        print('Rejected collector request or invalid VM session', file=sys.stderr)
        return 2
    # Live scheduled searches rely on the VM wall clock. Refuse unsynchronized clocks.
    if any(value.startswith('--start-at-ms=') for value in forwarded):
        synced = verify_vm_clock()
        print(json.dumps({'type':'status','code':'clock-verified' if synced else 'clock-error'}), flush=True)
        if not synced:
            return 4
    root = Path(__file__).resolve().parents[1]
    os.umask(0o077)
    with open(session.with_name(session.name + '.lock'), 'a') as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            print('Collector already running', file=sys.stderr)
            return 3
        auth = ['--chrome-profile', str(session), '--chrome-binary', args.chrome_binary] if args.chrome_profile else ['--session', str(session)]
        cmd = [sys.executable, '-m', 'scripts.collect', '--ranker', *auth, *forwarded]
        if not args.headed:
            cmd.append('--headless')
        child = subprocess.Popen(cmd, cwd=root, stdin=subprocess.DEVNULL, start_new_session=True)
        def interrupted(signum, frame):
            raise InterruptedError()
        for sig in (signal.SIGTERM, signal.SIGHUP, signal.SIGINT):
            signal.signal(sig, interrupted)
        try:
            return child.wait(timeout=3900)
        except (subprocess.TimeoutExpired, InterruptedError):
            return 1
        finally:
            if child.poll() is None:
                try:
                    os.killpg(child.pid, signal.SIGTERM)
                    child.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    os.killpg(child.pid, signal.SIGKILL)
                    child.wait()
                except ProcessLookupError:
                    pass

if __name__ == '__main__':
    sys.exit(main())
