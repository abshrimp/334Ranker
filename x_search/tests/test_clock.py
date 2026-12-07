import pytest
from x_search.clock import ClockUnavailable, calibrate, consensus, request_packet, parse_ntp

def test_ntp_offset():
    t=1796688000000
    req=request_packet(t)
    reply=bytearray(48);reply[0]=0x24;reply[1]=2
    reply[24:32]=req[40:48]
    reply[32:40]=request_packet(t+110)[40:48]
    reply[40:48]=request_packet(t+120)[40:48]
    offset,error=parse_ntp(reply,req,t,t+30)
    assert offset==pytest.approx(100,abs=0.01)
    assert error==pytest.approx(12,abs=0.01)

def test_vm_calibrates_even_when_os_not_synchronized():
    c=calibrate(500,False,sample=lambda _: (3000,20))
    assert c.offset_ms==3000
    assert c.source=='ntp'
    assert c.environment()['RANKER_CLOCK_EPOCH_MS']==str(c.epoch_ms)

def test_fallback_and_disagreement():
    def unavailable(_):
        raise OSError()
    fallback=calibrate(500,True,sample=unavailable)
    assert fallback.source=='system'
    assert fallback.uncertainty_ms is None
    with pytest.raises(ClockUnavailable):
        calibrate(500,False,sample=unavailable)
    with pytest.raises(ClockUnavailable):
        consensus([(0,20),(3000,20)],500)
