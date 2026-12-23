import { describe, it, expect } from 'vitest';
import { execFileSync } from 'node:child_process';
import { openUrlCommand, openUrlFailure, shellQuote } from '../src/android/open-url.js';

describe('Opening a URL on Android', () => {
  it('the URL reaches the shell as one argument, also with an apostrophe and & ;', () => {
    // Run the quoted value through a real POSIX shell: it must come back byte for byte.
    for (const url of ["https://x.pl/?q=it's&a=1;b=2", "x'; reboot; '", 'myapp://a b$HOME`id`']) {
      const echoed = execFileSync('/bin/sh', ['-c', `printf %s ${shellQuote(url)}`], { encoding: 'utf8' });
      expect(echoed).toBe(url);
    }
  });

  it('builds an am start command with a quoted URL', () => {
    expect(openUrlCommand("https://x.pl/?q=it's")).toBe(
      "am start -a android.intent.action.VIEW -d 'https://x.pl/?q=it'\\''s'"
    );
  });

  it('detects that no app can open the URL', () => {
    const out = 'Starting: Intent { act=android.intent.action.VIEW dat=myapp://x }\n' +
      'Error: Activity not started, unable to resolve Intent { act=android.intent.action.VIEW dat=myapp://x flg=0x10000000 }\n';
    expect(openUrlFailure(out)).toMatch(/^Error: Activity not started/);
  });

  it('a successful open means no error', () => {
    expect(openUrlFailure('Starting: Intent { act=android.intent.action.VIEW dat=https://example.com/... }\n')).toBeNull();
  });
});
