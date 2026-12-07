import {test} from 'node:test';
import assert from 'node:assert/strict';
import {settings,targetFor} from '../src/settings.mjs';
import {localDay,localTimestamp} from '../src/timezone.mjs';
import {selectRun} from '../src/run-mode.mjs';
test('default Tokyo and explicit UTC preserve milliseconds',()=>{
 assert.equal(settings({}).timezone,'Asia/Tokyo');
 assert.equal(targetFor('2026-12-07',settings({})),Date.parse('2026-12-06T18:34:00Z'));
 assert.equal(targetFor('2026-12-07',settings({TARGET_TIMEZONE:'UTC',TARGET_TIME:'03:34:00.123'})),Date.parse('2026-12-07T03:34:00.123Z'));
});
test('target day follows selected zone across midnight',()=>{
 const now=Date.parse('2026-12-06T19:00:00Z');
 assert.equal(localDay(now,'Asia/Tokyo'),'2026-12-07');
 assert.equal(localDay(now,'UTC'),'2026-12-06');
 const c=settings({TARGET_TIMEZONE:'UTC'});
 for(const mode of ['test','live'])assert.equal(selectRun(c,[],{RUN_MODE:mode},now).day,'2026-12-06');
});
test('summer/winter, fractional-hour offsets and DST gap/fold validation',()=>{
 assert.equal(localTimestamp('2026-07-01','03:34:00.000','America/New_York'),Date.parse('2026-07-01T07:34:00Z'));
 assert.equal(localTimestamp('2026-12-01','03:34:00.000','America/New_York'),Date.parse('2026-12-01T08:34:00Z'));
 assert.equal(localTimestamp('2026-12-07','03:34:00.000','Asia/Kathmandu'),Date.parse('2026-12-06T21:49:00Z'));
 assert.throws(()=>localTimestamp('2026-03-08','02:34:00.000','America/New_York'),/Nonexistent/);
 assert.throws(()=>localTimestamp('2026-11-01','01:34:00.000','America/New_York'),/Ambiguous/);
 assert.throws(()=>settings({TARGET_TIMEZONE:'invalid/zone'}),/Invalid TARGET_TIMEZONE/);
 assert.throws(()=>localTimestamp('2026-02-30','03:34:00.000','UTC'),/Invalid day/);
});
