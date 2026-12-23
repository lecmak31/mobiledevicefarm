import { describe, it, expect } from 'vitest';
import { __testing } from '../src/android/crash-detect.js';

const { createDetector, feedChunk, collectRecords } = __testing;

const JAVA = [
  '10-29 08:15:01.123  1234  1234 E AndroidRuntime: FATAL EXCEPTION: main',
  '10-29 08:15:01.123  1234  1234 E AndroidRuntime: Process: com.example.shop, PID: 1234',
  '10-29 08:15:01.123  1234  1234 E AndroidRuntime: java.lang.NullPointerException: boom',
  '10-29 08:15:01.123  1234  1234 E AndroidRuntime: \tat com.example.shop.Foo.bar(Foo.java:42)',
].join('\n');

const ANR = [
  '10-29 08:16:00.000  2000  2000 E ActivityManager: ANR in com.example.shop (com.example.shop/.MainActivity)',
  '10-29 08:16:00.000  2000  2000 E ActivityManager: Reason: Input dispatching timed out',
].join('\n');

const NATIVE = [
  '10-29 08:17:00.100  1234  1234 F libc    : Fatal signal 11 (SIGSEGV), code 1 (SEGV_MAPERR), fault addr 0x0 in tid 1234 (example.shop)',
  '10-29 08:17:00.200  1300  1300 F DEBUG   : *** *** *** *** *** *** *** *** *** *** *** *** *** *** *** ***',
  '10-29 08:17:00.200  1300  1300 F DEBUG   : pid: 1234, tid: 1234, name: com.example.shop  >>> com.example.shop <<<',
  '10-29 08:17:00.200  1300  1300 F DEBUG   : signal 11 (SIGSEGV), code 1 (SEGV_MAPERR), fault addr 0x0',
  '10-29 08:17:00.200  1300  1300 F DEBUG   :     #00 pc 00012345  /system/lib/libfoo.so (bar+12)',
].join('\n');

describe('Crash/ANR detection in logcat', () => {
  it('catches a Java exception with process and stack trace', () => {
    const d = createDetector();
    feedChunk(d, Buffer.from(JAVA + '\n'));
    const r = collectRecords(d);
    expect(r).toHaveLength(1);
    expect(r[0].type).toBe('java');
    expect(r[0].process).toBe('com.example.shop');
    expect(r[0].summary).toContain('FATAL EXCEPTION');
    expect(r[0].detail).toContain('NullPointerException');
    expect(r[0].detail).toContain('Foo.java:42');
  });

  it('catches an ANR with the process name', () => {
    const d = createDetector();
    feedChunk(d, Buffer.from(ANR + '\n'));
    const r = collectRecords(d);
    expect(r).toHaveLength(1);
    expect(r[0].type).toBe('anr');
    expect(r[0].process).toBe('com.example.shop');
    expect(r[0].summary).toContain('ANR in com.example.shop');
  });

  it('catches a native crash as ONE record despite two trigger lines', () => {
    const d = createDetector();
    feedChunk(d, Buffer.from(NATIVE + '\n'));
    const r = collectRecords(d);
    expect(r).toHaveLength(1); // "Fatal signal" + "*** ***" is one crash
    expect(r[0].type).toBe('native');
    expect(r[0].process).toBe('com.example.shop');
    expect(r[0].detail).toContain('SIGSEGV');
    expect(r[0].detail).toContain('#00 pc');
  });

  it('catches three crashes of different types in a row', () => {
    const d = createDetector();
    feedChunk(d, Buffer.from(JAVA + '\n' + ANR + '\n' + NATIVE + '\n'));
    const r = collectRecords(d);
    expect(r.map((x) => x.type)).toEqual(['java', 'anr', 'native']);
  });

  it('joins a line split across chunks', () => {
    const d = createDetector();
    const b = Buffer.from(JAVA + '\n');
    // Cut mid-line - the remainder must carry over to the next chunk.
    feedChunk(d, b.subarray(0, 40));
    feedChunk(d, b.subarray(40));
    const r = collectRecords(d);
    expect(r).toHaveLength(1);
    expect(r[0].type).toBe('java');
    expect(r[0].process).toBe('com.example.shop');
  });

  it('a regular log without crashes yields no records', () => {
    const d = createDetector();
    feedChunk(d, Buffer.from(
      '10-29 08:14:00.000  100  100 I ActivityManager: Start proc\n' +
      '10-29 08:14:00.100  100  100 D MyApp: hello world\n'
    ));
    expect(collectRecords(d)).toHaveLength(0);
  });
});
