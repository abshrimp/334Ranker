"""UTC calibration without privileged system-clock changes.

NTP samples use four timestamps; the resulting UTC estimate is anchored to a
monotonic clock shared by the wrapper and its child on Linux.
"""
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
import math
import os
import socket
import struct
import time

EPOCH = 2208988800
SCALE = 2**32
HOSTS = ('time.cloudflare.com', 'time.google.com', 'time.apple.com')

class ClockUnavailable(Exception):
    pass

@dataclass(frozen=True)
class Clock:
    epoch_ms: int
    monotonic_ns: int
    offset_ms: float
    uncertainty_ms: float | None
    source: str

    def now_ms(self):
        return self.epoch_ms + (time.monotonic_ns()-self.monotonic_ns)//1000000

    def environment(self):
        return {'RANKER_CLOCK_EPOCH_MS':str(self.epoch_ms),
                'RANKER_CLOCK_MONOTONIC_NS':str(self.monotonic_ns)}

def request_packet(now):
    packet=bytearray(48)
    packet[0]=0x23
    t=now/1000+EPOCH
    struct.pack_into('!II',packet,40,int(t)%SCALE,int((t-int(t))*SCALE))
    return packet

def timestamp(packet,at,near):
    seconds,fraction=struct.unpack_from('!II',packet,at)
    era=round((near/1000+EPOCH-seconds)/SCALE)
    return (seconds+era*SCALE-EPOCH+fraction/SCALE)*1000

def parse_ntp(packet,request,t1,t4):
    if (len(packet)<48 or packet[0]>>6==3 or packet[0]&7!=4 or not 1<=packet[1]<=15
        or packet[24:32]!=request[40:48] or not any(packet[32:40]) or not any(packet[40:48])):
        raise ClockUnavailable('invalid NTP response')
    t2,t3=timestamp(packet,32,t1),timestamp(packet,40,t1)
    offset=((t2-t1)+(t3-t4))/2
    delay=t4-t1-(t3-t2)
    root_delay=max(0,struct.unpack_from('!i',packet,4)[0]/65536*1000)
    dispersion=struct.unpack_from('!I',packet,8)[0]/65536*1000
    if not math.isfinite(offset) or delay< -2 or delay>1000 or t3<t2 or dispersion>1000:
        raise ClockUnavailable('unreliable NTP response')
    return offset,(max(0,delay)+root_delay)/2+dispersion+2

def sample_ntp(host):
    with socket.socket(socket.AF_INET,socket.SOCK_DGRAM) as sock:
        sock.settimeout(2.5)
        sock.connect((host,123))
        t1=time.time_ns()/1000000
        mono=time.monotonic_ns()
        request=request_packet(t1)
        sock.send(request)
        packet=sock.recv(512)
        t4=time.time_ns()/1000000
        if abs(t4-t1-(time.monotonic_ns()-mono)/1000000)>20:
            raise ClockUnavailable('clock changed during sample')
        return parse_ntp(packet,request,t1,t4)

def consensus(samples,limit):
    usable=[(offset,error) for offset,error in samples if math.isfinite(offset) and math.isfinite(error) and 0<=error<=limit]
    if not usable:
        return None
    lo=max(offset-error for offset,error in usable)
    hi=min(offset+error for offset,error in usable)
    if lo>hi:
        raise ClockUnavailable('NTP sources disagree')
    return (lo+hi)/2,(hi-lo)/2

def calibrate(limit,synchronized,*,sample=sample_ntp):
    def attempt(host):
        try:
            return sample(host)
        except (ClockUnavailable,OSError,ValueError):
            return None
    with ThreadPoolExecutor(max_workers=len(HOSTS)) as pool:
        samples=[s for s in pool.map(attempt,HOSTS) if s is not None]
    estimate=consensus(samples,limit)
    if estimate is None:
        if not synchronized:
            raise ClockUnavailable('VM is unsynchronized and external NTP unavailable')
        # A synchronized OS is the fallback. Its exact current offset is not measured.
        offset,error,source=0,None,'system'
    else:
        offset,error=estimate
        source='ntp'
    return Clock(round(time.time_ns()/1000000+offset),time.monotonic_ns(),offset,error,source)

_anchor=None
def now_ms():
    global _anchor
    if _anchor is None:
        if 'RANKER_CLOCK_EPOCH_MS' in os.environ and 'RANKER_CLOCK_MONOTONIC_NS' in os.environ:
            _anchor=Clock(int(os.environ['RANKER_CLOCK_EPOCH_MS']),int(os.environ['RANKER_CLOCK_MONOTONIC_NS']),0,0,'ntp')
        elif 'RANKER_CLOCK_OFFSET_MS' in os.environ:
            _anchor=Clock(round(time.time_ns()/1000000+float(os.environ['RANKER_CLOCK_OFFSET_MS'])),time.monotonic_ns(),0,0,'ntp')
        else:
            return time.time_ns()//1000000
    return _anchor.now_ms()
