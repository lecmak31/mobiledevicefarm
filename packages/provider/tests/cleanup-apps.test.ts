import { describe, it, expect } from 'vitest';
import { packagesFromRecents, toStop, toUninstall } from '../src/android/cleanup.js';

/**
 * Closing apps when a device is released.
 *
 * The reason is measured, not theoretical: after `KEYCODE_HOME` the phone
 * showed the launcher while a YouTube video kept playing with an active audio
 * player. The next person took over a "clean" phone and heard someone else's
 * video.
 *
 * The input comes from a dump of a real farm phone (Galaxy A32).
 */
const DUMP_RECENTS = `
  * Recent #0: Task{2a4 #123 type=standard A=10124:com.sec.android.app.launcher}
    baseIntent=Intent { act=android.intent.action.MAIN cat=[android.intent.category.HOME] flg=0x10200000 cmp=com.sec.android.app.launcher/.activities.LauncherActivity }
  * Recent #1: Task{7b2 #124 type=standard A=10237:com.google.android.youtube}
    baseIntent=Intent { act=android.intent.action.VIEW flg=0x10200000 cmp=com.google.android.youtube/.HomeActivity }
  * Recent #2: Task{9c1 #125 type=standard A=10095:android.task.camera}
    baseIntent=Intent { act=android.intent.action.MAIN cat=[android.intent.category.LAUNCHER] flg=0x10200000 cmp=com.sec.android.app.camera/.Camera }
  * Recent #3: Task{3d5 #126 type=standard A=1000:com.android.settings.root}
    baseIntent=Intent { act=android.intent.action.MAIN cat=[android.intent.category.LAUNCHER] flg=0x10200000 cmp=com.android.settings/.Settings }
`;

/**
 * The same phone, with an app opened via a LINK.
 *
 * The dump then describes the task as `intent=`, not `baseIntent=`. The first
 * parser version read only `baseIntent` and let YouTube slip through - exactly
 * the case this was built for. The entry is taken from a live farm.
 */
const DUMP_FROM_LINK = `
  * Recent #1: Task{cc7d20f #18 type=standard A=10237:com.google.android.youtube U=0 visible=true
    affinity=10237:com.google.android.youtube
    intent={act=android.intent.action.VIEW dat=https://www.youtube.com/... flg=0x10000000 cmp=com.google.android.youtube/.UrlActivity}
`;

describe('Choosing apps to close', () => {
  it('catches an app opened via a link, not only from the launcher', () => {
    expect(packagesFromRecents(DUMP_FROM_LINK)).toEqual(['com.google.android.youtube']);
  });

  it('does not mistake a task affinity name for a package', () => {
    // `A=10095:android.task.camera` is a task name, not a package -
    // force-stop on it would hit nothing and clutter the report.
    expect(packagesFromRecents(DUMP_RECENTS)).not.toContain('android.task.camera');
  });

  it('reads packages from the recents list', () => {
    expect(packagesFromRecents(DUMP_RECENTS)).toEqual([
      'com.android.settings',
      'com.google.android.youtube',
      'com.sec.android.app.camera',
      'com.sec.android.app.launcher',
    ]);
  });

  it('an empty dump does not break parsing', () => {
    expect(packagesFromRecents('')).toEqual([]);
  });

  it('does not close the launcher or the keyboard', () => {
    // Killing the launcher or keyboard leaves a phone the next person can't do
    // anything with, and the farm has no way to fix it remotely.
    const toClose_ = toStop(
      packagesFromRecents(DUMP_RECENTS),
      [],
      ['com.sec.android.app.launcher', 'com.samsung.android.honeyboard']
    );

    expect(toClose_).not.toContain('com.sec.android.app.launcher');
    expect(toClose_).toContain('com.google.android.youtube');
  });

  it('respects the admin allowlist', () => {
    // A phone prepared with a company tool running must not lose it on every
    // release.
    const result = toStop(
      ['com.google.android.youtube', 'com.firma.agent'],
      ['com.firma.agent'],
      []
    );

    expect(result).toEqual(['com.google.android.youtube']);
  });

  it('never touches system components, even without an allowlist', () => {
    const result = toStop(
      ['android', 'com.android.systemui', 'com.android.phone', 'com.google.android.youtube'],
      [],
      []
    );

    expect(result).toEqual(['com.google.android.youtube']);
  });
});

/**
 * Uninstalling apps installed during the session.
 *
 * We delete only what was added relative to the claim-time snapshot - apps
 * installed permanently by an admin (present in the snapshot) stay. A separate
 * "don't remove" allowlist lets a build installed during the session be kept too.
 */
describe('Uninstalling after a session', () => {
  it('removes apps installed during the session, keeps earlier ones', () => {
    const result = toUninstall(
      ['com.stale.narzedzie', 'com.wgrana.wsesji'],
      ['com.stale.narzedzie'], // claim-time snapshot
      []
    );
    expect(result).toEqual(['com.wgrana.wsesji']);
  });

  it('does not remove an app on the "do not uninstall" allowlist, even if added during the session', () => {
    const result = toUninstall(
      ['com.wgrana.wsesji', 'com.chroniony.build'],
      [],
      ['com.chroniony.build']
    );
    expect(result).toEqual(['com.wgrana.wsesji']);
  });

  it('removes nothing without a snapshot', () => {
    expect(toUninstall(['com.cokolwiek'], null, [])).toEqual([]);
  });
});
