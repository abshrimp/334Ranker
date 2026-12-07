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
