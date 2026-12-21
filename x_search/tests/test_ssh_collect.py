import shlex
import pytest
from scripts.ssh_collect import collector_args

def request(*extra, query="334 ' ; $(echo test)"):
    return shlex.join(['collect-v1', '--query', query, '--max-scroll', '30',
        '--scroll-wait', '2500', '--timeout', '20000', '--response-timeout', '20000',
        '--max-retries', '2', '--retry-base', '1', '--retry-max', '10', *extra])

def test_query_is_one_argument_and_schedule_is_forwarded():
    assert "--query=334 ' ; $(echo test)" in collector_args(request(), 100)
    assert '--start-at-ms=200' in collector_args(request('--start-at-ms', '200'), 100)

@pytest.mark.parametrize('extra', [('--session', '/etc/passwd'), ('--output', '/tmp/out'),
    ('--query', 'other'), ('--start-at-ms', '3600101'), ('--headless', 'true')])
def test_rejects_arbitrary_options(extra):
    with pytest.raises(ValueError):
        collector_args(request(*extra), 100)

def test_rejects_arbitrary_command():
    with pytest.raises(ValueError):
        collector_args('sh -c id', 100)


def test_two_phase_schedule_validation():
    assert '--early-at-ms=200' in collector_args(request('--early-at-ms','200','--start-at-ms','300'),100)
    for extra in [('--early-at-ms','200'),('--early-at-ms','300','--start-at-ms','300')]:
        with pytest.raises(ValueError):
            collector_args(request(*extra),100)


def test_vm_clock_requires_synchronized_status():
    from types import SimpleNamespace
    from scripts.ssh_collect import verify_vm_clock
    assert verify_vm_clock(lambda *a,**k: SimpleNamespace(returncode=0,stdout='yes\n'))
    assert not verify_vm_clock(lambda *a,**k: SimpleNamespace(returncode=0,stdout='no\n'))
    assert not verify_vm_clock(lambda *a,**k: SimpleNamespace(returncode=1,stdout='yes\n'))


def test_wait_jitter_options_are_optional_and_forwarded():
    assert not any('jitter' in value for value in collector_args(request(), 100))
    args = collector_args(request('--initial-wait-jitter', '400', '--scroll-wait-jitter', '60000', '--scroll-px-jitter', '0'), 100)
    assert '--initial-wait-jitter=400' in args
    assert '--scroll-wait-jitter=60000' in args
    assert '--scroll-px-jitter=0' in args


@pytest.mark.parametrize('flag', ['--initial-wait-jitter', '--scroll-wait-jitter'])
@pytest.mark.parametrize('value', ['-1', '60001', '0.5', 'nan', 'inf'])
def test_rejects_invalid_wait_jitter(flag, value):
    with pytest.raises(ValueError):
        collector_args(request(flag, value), 100)


@pytest.mark.parametrize('value', ['-1', '1001', '0.5', 'nan'])
def test_rejects_invalid_scroll_px_jitter(value):
    with pytest.raises(ValueError):
        collector_args(request('--scroll-px-jitter', value), 100)


def test_cdp_cli_accepts_jitter():
    # Like ssh_collect.py, launch with x_search/ as cwd so the real package
    # is loaded rather than the repository's outer namespace directory.
    from pathlib import Path
    import subprocess
    import sys

    code = """
import sys
from scripts import collect
from x_search import cdp_collector
def fake(config, *args, **kwargs):
    assert (config.initial_wait_jitter_ms, config.scroll_wait_jitter_ms, config.scroll_px_jitter) == (500, 200, 100)
    return []
cdp_collector.collect_cdp = fake
sys.argv = ['collect', '--query', '334', '--chrome-profile', '/dedicated/profile',
            '--initial-wait-jitter', '500', '--scroll-wait-jitter', '200', '--scroll-px-jitter', '100']
sys.exit(collect.main())
"""
    result = subprocess.run([sys.executable, '-c', code], cwd=Path(__file__).resolve().parents[1],
                            capture_output=True, text=True)
    assert result.returncode == 0, result.stderr


def test_optional_request_pacing_forwarded():
    args = collector_args(request('--first-scroll-jitter', '500', '--scroll-batch-size', '10',
                                  '--scroll-batch-pause', '1000'), 100)
    assert '--first-scroll-jitter=500' in args
    assert '--scroll-batch-size=10' in args
    assert '--scroll-batch-pause=1000' in args


@pytest.mark.parametrize('flag,value', [
    ('--first-scroll-jitter', '-1'), ('--scroll-batch-size', '0'),
    ('--scroll-batch-size', '201'), ('--scroll-batch-pause', '60001'),
])
def test_invalid_request_pacing_rejected(flag, value):
    with pytest.raises(ValueError):
        collector_args(request(flag, value), 100)
