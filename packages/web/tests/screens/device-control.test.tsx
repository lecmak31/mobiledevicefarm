import { renderScreen } from '../helpers/render.js';
import { Notices } from '../../src/lib/notices.js';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { screen, waitFor, within, fireEvent, act, cleanup } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { render } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router';
import { I18nProvider } from '../../src/lib/i18n/index.js';
import { ThemeProvider } from '../../src/lib/theme.js';

const api = {
  get: vi.fn(),
  acquire: vi.fn(),
  release: vi.fn(),
  keyevent: vi.fn(),
  inputText: vi.fn(),
  scrcpyText: vi.fn(),
  openUrl: vi.fn(),
  getClipboard: vi.fn(),
  scrcpyClipboard: vi.fn(),
  rotate: vi.fn(),
  screenPower: vi.fn(),
  panels: vi.fn(),
  reboot: vi.fn(),
  getAccessibility: vi.fn(),
  setAccessibility: vi.fn(),
  dumpAccessibilityTree: vi.fn(),
  a11yAudit: vi.fn(),
  listApps: vi.fn(),
  launchApp: vi.fn(),
  uninstallApp: vi.fn(),
  shell: vi.fn(),
  logcat: vi.fn(),
  screenshot: vi.fn(),
  startRecording: vi.fn(),
  stopRecording: vi.fn(),
  getInfo: vi.fn(),
  update: vi.fn(),
  setWifi: vi.fn(),
  setBluetooth: vi.fn(),
  listFiles: vi.fn(),
  pullFile: vi.fn(() => '/plik'),
  deleteFile: vi.fn(),
  getRemoteDebugStatus: vi.fn(),
  enableRemoteDebug: vi.fn(),
  disableRemoteDebug: vi.fn(),
  listForwards: vi.fn(),
  listReverses: vi.fn(),
  createForward: vi.fn(),
  removeForward: vi.fn(),
  createReverse: vi.fn(),
  removeReverse: vi.fn(),
  streamTicket: vi.fn(),
  getSms: vi.fn(),
};

const feedback = { submit: vi.fn().mockResolvedValue({ ok: true }) };
vi.mock('../../src/lib/api.js', () => ({
  deviceApi: api,
  feedbackApi: feedback,
  getToken: () => 'token',
}));

let testRole = 'admin';
vi.mock('../../src/lib/auth-context.js', () => ({
  useAuth: () => ({ user: { id: 'u1', name: 'Anna', role: testRole } }),
}));

// The screen preview has its own unit tests (audio scheduling, layout);
// here we care about the tabs around it.
// Captures the preview's callbacks so a test can simulate the stream dropping.
const screenViewerCallbacks: { onDisconnected?: () => void; onConnected?: () => void } = {};
vi.mock('../../src/components/device/ScreenViewer.js', () => ({
  default: (props: { onDisconnected?: () => void; onConnected?: () => void }) => {
    screenViewerCallbacks.onDisconnected = props.onDisconnected;
    screenViewerCallbacks.onConnected = props.onConnected;
    return <div data-testid="podglad" />;
  },
}));

// Farm settings: controllable from the test (pinned apps). Same pattern as
// `testRole` — a mutable variable closed over in the mock factory.
let pinnedApps: string[] = [];
// Other farm settings the screen reads (sms.reader.enabled, apps.openUrlDefault).
let farmSettings: Record<string, unknown> = {};
vi.mock('../../src/lib/settings-context.js', () => ({
  useSettingsOptional: () => ({ settings: { 'apps.pinned': pinnedApps, ...farmSettings } }),
  useSettings: () => ({ settings: { 'apps.pinned': pinnedApps, ...farmSettings }, definitions: {}, loading: false, save: async () => {} }),
  SettingsProvider: ({ children }: { children: unknown }) => children,
  useHiddenNav: () => [],
}));

const { default: DeviceControl } = await import('../../src/pages/DeviceControl.js');
const { NavGuardProvider, useNavGuard } = await import('../../src/lib/nav-guard.js');

/**
 * Stand-in for the nav bar: a click asks the guard about the transition, exactly
 * like the links in `Layout`. We ignore the result — in the real bar "true" holds
 * the link back, but here there's nothing to hold; what matters is that the guard
 * was asked.
 */
function NavProbe({ to }: { to: string }) {
  const { run } = useNavGuard();
  return (
    <button type="button" onClick={() => run(to)}>
      GO_ELSEWHERE
    </button>
  );
}

function renderControl() {
  return render(
    <MemoryRouter initialEntries={['/devices/SERIAL1']}>
      <ThemeProvider>
        <I18nProvider>
          <Routes>
            <Route path="/devices/:serial" element={<DeviceControl />} />
            {/* Leaving the screen leads to the list - the test needs somewhere to go. */}
            <Route path="/" element={<div data-testid="lista" />} />
          </Routes>
        </I18nProvider>
      </ThemeProvider>
    </MemoryRouter>
  );
}

/**
 * Leaving the screen releases the device after 200 ms. Without waiting, the timer
 * fires after the test environment is torn down and vitest reports it as an error
 * — not an app bug, just cleanup after ourselves.
 */
afterEach(async () => {
  await new Promise((r) => setTimeout(r, 250));
});

beforeEach(() => {
  testRole = 'admin';
  farmSettings = {};
});

async function openTab(name: RegExp) {
  await userEvent.click(await screen.findByRole('button', { name: name }));
}

/**
 * Device control.
 *
 * Eight tabs around the screen preview. Each calls different provider routes, so
 * the test checks that a tab opens at all and sends what it promises — because a
 * bug in any of them ends as "nothing happens".
 */
describe('Device control screen', () => {
  beforeEach(() => {
    Object.values(api).forEach((f) => (f as ReturnType<typeof vi.fn>).mockReset?.());

    api.get.mockResolvedValue({
      device: {
        id: 'd1',
        serial: 'SERIAL1',
        model: 'Pixel 7',
        manufacturer: 'Google',
        status: 'online',
        streamUrl: 'ws://127.0.0.1:28004',
        metadata: null,
        tags: [],
      },
      activeSession: { id: 'moja-sesja', userId: 'u1', userName: 'Anna' },
    });
    api.acquire.mockResolvedValue({ session: { id: 's1' }, streamUrl: 'ws://x', nextBooking: null });
    // Leaving the screen releases the device — the stub must return a promise,
    // since the code attaches `.catch` to it.
    api.release.mockResolvedValue({ message: 'Device released' });
    // Release now asks for confirmation; in jsdom `confirm` returns false by
    // default, which would block the release — so we confirm automatically.
    window.confirm = vi.fn(() => true);
    api.getAccessibility.mockResolvedValue({
      fontScale: 1, density: 450, physicalDensity: 450, densityOverridden: false,
      colorInversion: false, highContrast: false,
      animationsDisabled: false, daltonizer: -1, darkMode: false, talkback: false,
      magnification: false, boldText: false, extraDim: false, captions: false,
      monoAudio: false, longPressTimeout: null, interactionTimeout: null,
      magnificationScale: 2,
    });
    api.listApps.mockResolvedValue({ apps: ['com.example.app'] });
    api.shell.mockResolvedValue({ output: 'wynik polecenia' });
    api.logcat.mockResolvedValue({ lines: ['09-05 10:00:00 I/Test: linia'] });
    api.getInfo.mockResolvedValue({
      network: { wifi: true, bluetooth: false },
      battery: { level: 80 },
      storage: {},
    });
    api.listFiles.mockResolvedValue({ files: [{ name: 'pobrane', isDir: true, size: 0 }] });
    api.getRemoteDebugStatus.mockResolvedValue({ enabled: false });
    api.listForwards.mockResolvedValue({ forwards: [] });
    api.listReverses.mockResolvedValue({ reverses: [] });
  });

  it('loads the device and shows the preview', async () => {
    renderControl();
    expect(await screen.findByTestId('podglad')).toBeInTheDocument();
    expect(api.get).toHaveBeenCalledWith('SERIAL1');
  });

  it('sends a key from the Tools tab', async () => {
    renderControl();
    await screen.findByTestId('podglad');

    await userEvent.click(await screen.findByRole('button', { name: /● |ekran główny|home/i }));
    await waitFor(() => expect(api.keyevent).toHaveBeenCalled());
  });

  it('Tab with focus on the frame goes to the phone, and Shift+Tab leaves it', async () => {
    // The frame calls `keyevent(...).catch(...)` — the stub must be a promise.
    api.keyevent.mockResolvedValue({});
    renderControl();
    const frame = (await screen.findByTestId('podglad')).closest('[tabindex]') as HTMLElement;

    // Tab doesn't escape to the browser — it goes to the phone as KEYCODE_TAB (61).
    fireEvent.keyDown(frame, { key: 'Tab' });
    await waitFor(() => expect(api.keyevent).toHaveBeenCalledWith('SERIAL1', 61));

    // Shift+Tab stays an escape hatch: it doesn't go to the phone, it moves focus on.
    api.keyevent.mockClear();
    fireEvent.keyDown(frame, { key: 'Tab', shiftKey: true });
    expect(api.keyevent).not.toHaveBeenCalled();
  });

  it('types text on the device', async () => {
    renderControl();
    await screen.findByTestId('podglad');

    await userEvent.type(await screen.findByPlaceholderText(/tekst do wpisania|text to type/i), 'abc');
    await userEvent.click(screen.getByRole('button', { name: /^(wpisz|type)$/i }));

    await waitFor(() => expect(api.scrcpyText).toHaveBeenCalledWith('SERIAL1', 'abc'));
  });

  it('opens the device info tab', async () => {
    renderControl();
    await screen.findByTestId('podglad');

    await openTab(/^(urządzenie|device)$/i);
    await waitFor(() => expect(api.getInfo).toHaveBeenCalledWith('SERIAL1'));
  });

  it('opens the files tab and enters a directory', async () => {
    renderControl();
    await screen.findByTestId('podglad');

    await openTab(/^(pliki|files)$/i);
    await waitFor(() => expect(api.listFiles).toHaveBeenCalled());
    expect(await screen.findByText('pobrane')).toBeInTheDocument();
  });

  it('an APK install error shows the app dialog, not a native alert', async () => {
    // Install goes through a raw fetch (not the mocked api) — we fake an error
    // response and check the message is surfaced through the app dialog.
    const origFetch = globalThis.fetch;
    globalThis.fetch = vi.fn().mockResolvedValue({ ok: false, status: 415, json: async () => ({}) }) as unknown as typeof fetch;
    const alertMock = vi.spyOn(window, 'alert').mockImplementation(() => {});
    try {
      renderControl();
      await screen.findByTestId('podglad');
      await openTab(/^(aplikacje|apps)$/i);

      const input = document.querySelector('input[type="file"][accept=".apk"]') as HTMLInputElement;
      const apk = new File(['x'], 'build.apk', { type: 'application/vnd.android.package-archive' });
      fireEvent.change(input, { target: { files: [apk] } });

      const dialog = await screen.findByRole('dialog');
      expect(
        within(dialog).getByText(/installation failed|instalacja nie powiodła/i)
      ).toBeInTheDocument();
      expect(alertMock).not.toHaveBeenCalled();

      await userEvent.click(within(dialog).getByRole('button', { name: /^(close|zamknij)$/i }));
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    } finally {
      globalThis.fetch = origFetch;
      alertMock.mockRestore();
    }
  });

  it('reboot to recovery warns and sends the mode', async () => {
    renderControl();
    await screen.findByTestId('podglad'); // Tools tab by default
    await userEvent.click(screen.getByRole('button', { name: /^(reboot|restart)$/i }));

    const dialog = await screen.findByRole('dialog');
    // System (default) — no warning.
    expect(within(dialog).queryByText(/leaves android|wychodzi z androida/i)).not.toBeInTheDocument();

    await userEvent.selectOptions(within(dialog).getByRole('combobox'), 'recovery');
    expect(within(dialog).getByText(/leaves android|wychodzi z androida/i)).toBeInTheDocument();

    await userEvent.click(within(dialog).getByRole('button', { name: /^(reboot|restart)$/i }));
    await waitFor(() => expect(api.reboot).toHaveBeenCalledWith('SERIAL1', 'recovery'));
  });

  it('a plain reboot to system sends no mode', async () => {
    renderControl();
    await screen.findByTestId('podglad');
    await userEvent.click(screen.getByRole('button', { name: /^(reboot|restart)$/i }));
    const dialog = await screen.findByRole('dialog');
    await userEvent.click(within(dialog).getByRole('button', { name: /^(reboot|restart)$/i }));
    await waitFor(() => expect(api.reboot).toHaveBeenCalledWith('SERIAL1', undefined));
  });

  it('after a reboot shows an overlay on the preview instead of a frozen frame', async () => {
    renderControl();
    await screen.findByTestId('podglad');
    await userEvent.click(screen.getByRole('button', { name: /^(reboot|restart)$/i }));
    const dialog = await screen.findByRole('dialog');
    await userEvent.click(within(dialog).getByRole('button', { name: /^(reboot|restart)$/i }));

    expect(
      await screen.findByText(/rebooting the device|restartuję urządzenie/i)
    ).toBeInTheDocument();
  });

  it('opens the apps tab', async () => {
    renderControl();
    await screen.findByTestId('podglad');

    await openTab(/^(aplikacje|apps)$/i);
    await waitFor(() => expect(api.listApps).toHaveBeenCalled());
  });

  it('lifts pinned apps (from settings) to the top of the list', async () => {
    // Pinning is configured in farm settings (apps.pinned), matched by package
    // prefix.
    pinnedApps = ['com.example.shop'];
    api.listApps.mockResolvedValue({
      apps: [
        'com.zzz.inna',
        'com.example.shop.staging',
        'com.aaa.pierwsza',
      ],
    });
    renderControl();
    await screen.findByTestId('podglad');
    await openTab(/^(aplikacje|apps)$/i);

    const pinned = await screen.findByText('com.example.shop.staging');
    const other = screen.getByText('com.zzz.inna');
    // the SECOND one is pinned in the data, but on the list it must come before "com.zzz.inna".
    expect(
      pinned.compareDocumentPosition(other) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
  });

  it('runs a shell command', async () => {
    renderControl();
    await screen.findByTestId('podglad');

    await openTab(/^(powłoka|shell)$/i);
    const field = await screen.findByRole('textbox');
    await userEvent.type(field, 'getprop{enter}');

    await waitFor(() => expect(api.shell).toHaveBeenCalledWith('SERIAL1', 'getprop'));
    expect(await screen.findByText(/wynik polecenia/)).toBeInTheDocument();
  });

  it('downloads logcat', async () => {
    renderControl();
    await screen.findByTestId('podglad');

    await openTab(/^logcat$/i);
    await waitFor(() => expect(api.logcat).toHaveBeenCalled());
  });

  it('opens the accessibility tab and toggles the screen reader', async () => {
    renderControl();
    await screen.findByTestId('podglad');

    await openTab(/^(dostępność|accessibility)$/i);
    await waitFor(() => expect(api.getAccessibility).toHaveBeenCalled());

    const toggle = await screen.findByRole('switch', { name: /talkback/i });
    expect(toggle).toHaveAttribute('aria-checked', 'false');
    await userEvent.click(toggle);
    await waitFor(() => expect(api.setAccessibility).toHaveBeenCalledWith('SERIAL1', { talkback: true }));
  });

  it('enabling TalkBack with audio off offers listening in and turns it on after confirmation', async () => {
    // The screen reader speaks aloud — without audio in the preview you hear nothing.
    renderControl();
    await screen.findByTestId('podglad');
    // Tools tab by default — audio starts off.
    expect(screen.getByText(/sound: off|dźwięk: wył/i)).toBeInTheDocument();

    await openTab(/^(dostępność|accessibility)$/i);
    await waitFor(() => expect(api.getAccessibility).toHaveBeenCalled());
    await userEvent.click(await screen.findByRole('switch', { name: /talkback/i }));

    const dialog = await screen.findByRole('dialog');
    expect(
      within(dialog).getByText(/turn on audio to hear talkback|włączyć dźwięk/i)
    ).toBeInTheDocument();

    await userEvent.click(within(dialog).getByRole('button', { name: /turn on audio|włącz dźwięk/i }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    await openTab(/^(narzędzia|tools)$/i);
    expect(screen.getByText(/sound: on|dźwięk: wł/i)).toBeInTheDocument();
  });

  it('declining the audio offer does not turn on listening (TalkBack works anyway)', async () => {
    renderControl();
    await screen.findByTestId('podglad');
    await openTab(/^(dostępność|accessibility)$/i);
    await waitFor(() => expect(api.getAccessibility).toHaveBeenCalled());
    await userEvent.click(await screen.findByRole('switch', { name: /talkback/i }));

    // TalkBack toggles independently of the audio decision.
    await waitFor(() => expect(api.setAccessibility).toHaveBeenCalledWith('SERIAL1', { talkback: true }));

    const dialog = await screen.findByRole('dialog');
    await userEvent.click(within(dialog).getByRole('button', { name: /not now|nie teraz/i }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    await openTab(/^(narzędzia|tools)$/i);
    expect(screen.getByText(/sound: off|dźwięk: wył/i)).toBeInTheDocument();
  });

  it('disabling TalkBack offers to turn off the audio it turned on itself', async () => {
    renderControl();
    await screen.findByTestId('podglad');
    await openTab(/^(dostępność|accessibility)$/i);
    await waitFor(() => expect(api.getAccessibility).toHaveBeenCalled());

    // Enable TalkBack → confirm listening in (audio becomes "ours").
    await userEvent.click(await screen.findByRole('switch', { name: /talkback/i }));
    await userEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: /turn on audio|włącz dźwięk/i })
    );
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    // Disable TalkBack → offer to turn the audio off.
    await userEvent.click(await screen.findByRole('switch', { name: /talkback/i }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(/turn off audio too|wyłączyć też dźwięk/i)).toBeInTheDocument();
    await userEvent.click(within(dialog).getByRole('button', { name: /turn off audio|wyłącz dźwięk/i }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    await openTab(/^(narzędzia|tools)$/i);
    expect(screen.getByText(/sound: off|dźwięk: wył/i)).toBeInTheDocument();
  });

  it('does not offer to turn off audio enabled independently of TalkBack', async () => {
    renderControl();
    await screen.findByTestId('podglad');

    // Audio turned on manually in Tools — not via TalkBack.
    await userEvent.click(screen.getByRole('button', { name: /sound: off|dźwięk: wył/i }));
    expect(screen.getByText(/sound: on|dźwięk: wł/i)).toBeInTheDocument();

    await openTab(/^(dostępność|accessibility)$/i);
    await waitFor(() => expect(api.getAccessibility).toHaveBeenCalled());

    // Audio is already on → enabling TalkBack offers nothing.
    await userEvent.click(await screen.findByRole('switch', { name: /talkback/i }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    // Disabling TalkBack doesn't either — we didn't turn the audio on.
    await userEvent.click(await screen.findByRole('switch', { name: /talkback/i }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  /**
   * Accessibility toggles look the same regardless of description length.
   *
   * TalkBack carries a whole paragraph — how to use the screen reader via the
   * preview — while the other items have one sentence. As a flex item the toggle
   * gave up space to that paragraph: measured 16.8 px instead of 40 px in the
   * browser, with the knob poking 1.2 px past its track. jsdom doesn't compute
   * layout, so the measurement was done in Chrome; here we just guard the class
   * that holds the size.
   */
  /**
   * Settings added for EN 301 549 / WCAG 2.2.
   *
   * Each matches a barrier the farm couldn't reproduce before: magnification,
   * display size and reaction times. The test guards what's easiest to break — the
   * shape of the request sent to the phone.
   */
  it('computes display size from the factory density, and resets the default', async () => {
    renderControl();
    await screen.findByTestId('podglad');
    await openTab(/^(dostępność|accessibility)$/i);
    await waitFor(() => expect(api.getAccessibility).toHaveBeenCalled());

    // 450 dpi × 1.15 — the same as Android's "Display size" screen.
    await userEvent.click(await screen.findByRole('button', { name: /^(large|duży)$/i }));
    await waitFor(() =>
      expect(api.setAccessibility).toHaveBeenCalledWith('SERIAL1', { density: 518 })
    );

    // Returning to default is `wm density reset`, not a number — otherwise we'd
    // leave an override on the phone pretending to be the factory state.
    await userEvent.click(await screen.findByRole('button', { name: /^(default|domyślny)$/i }));
    await waitFor(() =>
      expect(api.setAccessibility).toHaveBeenCalledWith('SERIAL1', { resetDensity: true })
    );
  });

  it('"Time to take action": picking 30 s sends 30000 ms', async () => {
    renderControl();
    await screen.findByTestId('podglad');
    await openTab(/^(dostępność|accessibility)$/i);
    await waitFor(() => expect(api.getAccessibility).toHaveBeenCalled());

    await userEvent.click(await screen.findByRole('button', { name: '30 s' }));
    await waitFor(() =>
      expect(api.setAccessibility).toHaveBeenCalledWith('SERIAL1', { interactionTimeout: 30000 })
    );
  });

  it('does not squeeze the toggle when the description is long', async () => {
    renderControl();
    await screen.findByTestId('podglad');

    await openTab(/^(dostępność|accessibility)$/i);
    await waitFor(() => expect(api.getAccessibility).toHaveBeenCalled());

    const talkback = await screen.findByRole('switch', { name: /talkback/i });
    const shortDesc = screen.getByRole('switch', { name: /color inversion/i });

    expect(talkback.className).toContain('shrink-0');
    // Both off, so a difference in classes would mean a difference in appearance.
    expect(talkback.className).toBe(shortDesc.className);
  });

  it('opens the remote debugging tab', async () => {
    renderControl();
    await screen.findByTestId('podglad');

    await openTab(/zdalne debugowanie|remote debug/i);
    await waitFor(() => expect(api.getRemoteDebugStatus).toHaveBeenCalled());
  });

  /**
   * Copying the command without a clipboard.
   *
   * `navigator.clipboard` exists only in a secure context, so a farm opened over
   * plain http from the network doesn't have it. The button then threw and looked
   * broken from outside — yet the command sits right there on screen, ready to
   * select.
   */
  it('says what to do when there is no clipboard', async () => {
    api.getRemoteDebugStatus.mockResolvedValue({
      enabled: true,
      connectCommand: 'adb connect 192.168.1.50:5555',
    });

    renderControl();
    await screen.findByTestId('podglad');
    await openTab(/zdalne debugowanie|remote debug/i);

    await userEvent.click(await screen.findByRole('button', { name: /^copy$/i }));

    expect(await screen.findByText(/https|schowek/i)).toBeInTheDocument();
  });
  /**
   * Leaving the screen doesn't wait for the phone to be cleaned up.
   *
   * Release uninstalls the session's apps, clears the clipboard, closes apps and
   * returns to the home screen — a dozen-odd adb round-trips, measured at 1.9 s on
   * a phone with eleven apps open. Navigation used to wait for it, so after
   * clicking back the user watched the phone they no longer use for two more
   * seconds.
   *
   * The release stub deliberately never resolves: if the screen waited on it again,
   * the test would hang on a list that isn't there.
   */
  it('goes to the list without waiting for the device release', async () => {
    api.release.mockImplementation(() => new Promise(() => {}));

    renderControl();
    await screen.findByTestId('podglad');

    // The deferred release from the previous test fires 200 ms after the library
    // tears down its tree — i.e. during this test. We wait it out so we don't
    // count someone else's release as our own.
    await new Promise((r) => setTimeout(r, 300));
    api.release.mockClear();

    await userEvent.click(
      screen.getByRole('button', { name: /back to the device list/i })
    );
    // We confirm the release in the app dialog (it replaced the native confirm).
    await userEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', { name: /release device/i })
    );

    expect(await screen.findByTestId('lista')).toBeInTheDocument();
    expect(api.release).toHaveBeenCalledWith('SERIAL1');
  });

  it('release with a rating sends feedback (and without a rating - does not)', async () => {
    renderControl();
    await screen.findByTestId('podglad');
    await new Promise((r) => setTimeout(r, 300)); // wait out the deferred release
    api.release.mockClear();
    feedback.submit.mockClear();

    await userEvent.click(screen.getByRole('button', { name: /back to the device list/i }));
    const dialog = await screen.findByRole('dialog');
    // Click the 4th star (aria-label "4 out of 5").
    await userEvent.click(within(dialog).getByRole('button', { name: /^4 out of 5$/i }));
    await userEvent.click(within(dialog).getByRole('button', { name: /release device/i }));

    await waitFor(() =>
      expect(feedback.submit).toHaveBeenCalledWith('SERIAL1', { rating: 4, comment: undefined })
    );

    // The unmount timer must not release the same device twice: with an admin
    // account a second `DELETE` would close someone else's session if they managed
    // to take the phone in that second.
    await new Promise((r) => setTimeout(r, 300));
    expect(api.release).toHaveBeenCalledTimes(1);
  });

  /**
   * Farm settings with a visible effect on this screen: the SMS reader
   * (sms.reader.enabled), the default "Open URL" (apps.openUrlDefault) and the
   * recording limit (recording.maxMinutes, reported back by the server).
   */
  it('without sms.reader.enabled there is no SMS tab', async () => {
    renderControl();
    await screen.findByTestId('podglad');
    expect(screen.getByRole('button', { name: /^(narzędzia|tools)$/i })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^sms$/i })).not.toBeInTheDocument();
    expect(api.getSms).not.toHaveBeenCalled();
  });

  it('with sms.reader.enabled shows the SMS tab with messages and a code to copy', async () => {
    farmSettings = { 'sms.reader.enabled': true };
    api.getSms.mockResolvedValue({
      messages: [{ address: 'SKLEP', body: 'Twój kod: 482913', date: Date.now() }],
    });
    renderControl();
    await screen.findByTestId('podglad');

    await openTab(/^sms$/i);
    expect(await screen.findByText('Twój kod: 482913')).toBeInTheDocument();
    expect(api.getSms).toHaveBeenCalledWith('SERIAL1');
    expect(screen.getByRole('button', { name: /482913/ })).toBeInTheDocument();
  });

  it('an SMS reader disabled on the server (403) says it must be enabled', async () => {
    // The UI copy promises the toggle is in Settings — see the report: it is not.
    farmSettings = { 'sms.reader.enabled': true };
    api.getSms.mockRejectedValue(Object.assign(new Error('403'), { status: 403 }));
    renderControl();
    await screen.findByTestId('podglad');
    await openTab(/^sms$/i);
    expect(await screen.findByText(/sms reader is disabled|czytnik sms/i)).toBeInTheDocument();
  });

  it('a person without control gets no SMS tab, even when the reader is enabled', async () => {
    farmSettings = { 'sms.reader.enabled': true };
    testRole = 'viewer';
    renderControl();
    expect(await screen.findByRole('button', { name: /^(urządzenie|device)$/i })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^sms$/i })).not.toBeInTheDocument();
  });

  it('the "Open URL" field starts with the address from apps.openUrlDefault and returns to it after opening', async () => {
    farmSettings = { 'apps.openUrlDefault': 'https://portal.example.com/builds' };
    api.openUrl.mockResolvedValue({ ok: true });
    renderControl();
    await screen.findByTestId('podglad');

    const field = await screen.findByPlaceholderText('https://example.com');
    expect(field).toHaveValue('https://portal.example.com/builds');

    await userEvent.clear(field);
    await userEvent.type(field, 'example.org/app');
    await userEvent.click(screen.getByRole('button', { name: /^(otwórz|open)$/i }));
    await waitFor(() => expect(api.openUrl).toHaveBeenCalledWith('SERIAL1', 'https://example.org/app'));
    // After opening, the field goes back to the farm default, not to empty.
    await waitFor(() => expect(field).toHaveValue('https://portal.example.com/builds'));
  });

  describe('"Open URL" - typing and errors', () => {
    const typeAndOpen = async (value: string) => {
      const field = await screen.findByPlaceholderText('https://example.com');
      await userEvent.clear(field);
      await userEvent.type(field, value);
      await userEvent.click(screen.getByRole('button', { name: /^(otwórz|open)$/i }));
      return field;
    };

    it.each([
      ['  example.org/a?b=1  ', 'https://example.org/a?b=1'],
      ['httpbin.org', 'https://httpbin.org'],
      ['myapp://screen/42', 'myapp://screen/42'],
    ])('%j opens %s', async (typed, expected) => {
      api.openUrl.mockResolvedValue({ ok: true });
      renderControl();
      await screen.findByTestId('podglad');
      await typeAndOpen(typed);
      await waitFor(() => expect(api.openUrl).toHaveBeenCalledWith('SERIAL1', expected));
    });

    it('bad address: an app-style message below the field, nothing goes to the phone', async () => {
      const alertSpy = vi.spyOn(window, 'alert').mockImplementation(() => {});
      renderControl();
      await screen.findByTestId('podglad');
      const field = await typeAndOpen('javascript:alert(1)');
      expect(await screen.findByText(/javascript:, file: or data:|javascript:, file: ani data:/i)).toBeInTheDocument();
      expect(field).toHaveAttribute('aria-invalid', 'true');
      expect(api.openUrl).not.toHaveBeenCalled();
      // Typing again clears the message.
      await userEvent.type(field, 'x');
      expect(field).not.toHaveAttribute('aria-invalid');
      expect(alertSpy).not.toHaveBeenCalled();
      alertSpy.mockRestore();
    });

    it('error from the phone: an app notice with the cause instead of a system popup', async () => {
      const alertSpy = vi.spyOn(window, 'alert').mockImplementation(() => {});
      api.openUrl.mockRejectedValue({ status: 422, message: 'No app on the phone can open this address' });
      renderScreen(<Notices />);
      renderControl();
      await screen.findByTestId('podglad');
      await typeAndOpen('myapp://x');
      const notice = await screen.findByRole('alert');
      expect(notice).toHaveTextContent('No app on the phone can open this address');
      expect(alertSpy).not.toHaveBeenCalled();
      alertSpy.mockRestore();
    });
  });

  it('without apps.openUrlDefault the "Open URL" field is empty', async () => {
    renderControl();
    await screen.findByTestId('podglad');
    expect(await screen.findByPlaceholderText('https://example.com')).toHaveValue('');
  });

  it('recording shows the minute limit returned by the server (recording.maxMinutes)', async () => {
    // The server answers with min(farm setting, what this Android allows) in seconds.
    api.startRecording.mockResolvedValue({ message: 'ok', maxDuration: 600, deviceMax: 1800, resolution: '480p' });
    renderControl();
    await screen.findByTestId('podglad');

    await userEvent.click(await screen.findByRole('button', { name: /start recording|zacznij nagrywanie/i }));
    expect(await screen.findByText(/(up to|do) 10 min/i)).toBeInTheDocument();
  });

});

/**
 * Nav guard.
 *
 * Leaving the screen via the tab bar (not "Back"/"Release") quietly gave the phone
 * back — no prompt, no feedback. Now a transition via the bar is taken over by the
 * same modal as "Release", and after confirming it leads where the operator wanted,
 * not hard-coded to the list.
 */
describe('Nav guard', () => {
  function renderWithGuard() {
    return render(
      <MemoryRouter initialEntries={['/devices/SERIAL1']}>
        <ThemeProvider>
          <I18nProvider>
            <NavGuardProvider>
              <NavProbe to="/audit" />
              <Routes>
                <Route path="/devices/:serial" element={<DeviceControl />} />
                <Route path="/" element={<div data-testid="lista" />} />
                <Route path="/audit" element={<div data-testid="audyt" />} />
              </Routes>
            </NavGuardProvider>
          </I18nProvider>
        </ThemeProvider>
      </MemoryRouter>
    );
  }

  it('intercepts navigation via the bar with a modal instead of releasing quietly', async () => {
    renderWithGuard();
    await screen.findByTestId('podglad');
    await new Promise((r) => setTimeout(r, 300)); // wait out the deferred release
    api.release.mockClear();

    await userEvent.click(screen.getByRole('button', { name: /GO_ELSEWHERE/ }));

    // Instead of quietly leaving, it shows the release modal and releases nothing yet.
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    expect(screen.queryByTestId('audyt')).not.toBeInTheDocument();
    expect(api.release).not.toHaveBeenCalled();
  });

  it('after confirmation releases and goes where the operator wanted', async () => {
    renderWithGuard();
    await screen.findByTestId('podglad');
    await new Promise((r) => setTimeout(r, 300));
    api.release.mockClear();

    await userEvent.click(screen.getByRole('button', { name: /GO_ELSEWHERE/ }));
    const dialog = await screen.findByRole('dialog');
    await userEvent.click(within(dialog).getByRole('button', { name: /release device/i }));

    // The bar's target, not the list: confirming leads to /audit.
    expect(await screen.findByTestId('audyt')).toBeInTheDocument();
    expect(api.release).toHaveBeenCalledWith('SERIAL1');
  });

  it('cancelling the modal stays put and does not release', async () => {
    renderWithGuard();
    await screen.findByTestId('podglad');
    await new Promise((r) => setTimeout(r, 300));
    api.release.mockClear();

    await userEvent.click(screen.getByRole('button', { name: /GO_ELSEWHERE/ }));
    const dialog = await screen.findByRole('dialog');
    await userEvent.click(within(dialog).getByRole('button', { name: /cancel/i }));

    expect(screen.queryByTestId('audyt')).not.toBeInTheDocument();
    expect(screen.getByTestId('podglad')).toBeInTheDocument();
    expect(api.release).not.toHaveBeenCalled();
  });
});

/**
 * Releasing the device when the tab closes.
 *
 * This used to go through `sendBeacon`, which can't send an auth header — the
 * request came back 401 and the phone stayed busy until the idle timeout kicked in.
 * It showed with two tabs: closing the second one blocked the device for everyone,
 * even though nobody was using it.
 */
describe('Release when the tab closes', () => {
  it('sends DELETE with the auth header', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true });
    vi.stubGlobal('fetch', fetchMock);

    renderControl();
    await screen.findByTestId('podglad');

    window.dispatchEvent(new Event('pagehide'));

    const call = fetchMock.mock.calls.find(([url]) =>
      String(url).includes('/devices/SERIAL1/control')
    );
    expect(call, 'brak żądania zwolnienia').toBeDefined();

    const [, options] = call!;
    expect(options.method).toBe('DELETE');
    expect(options.keepalive).toBe(true);
    expect(options.headers.Authorization).toBe('Bearer token');
  });

  /**
   * A standalone window with just the screen.
   *
   * It only makes sense with your own session: without it the provider won't issue
   * a stream ticket, so the window would open black. The window name contains the
   * serial so a second click returns to the open window instead of multiplying
   * previews of the same phone.
   */
  it('opens the preview in a separate window, one window per phone', async () => {
    const open = vi.fn();
    vi.stubGlobal('open', open);
    renderControl();

    await userEvent.click(await screen.findByRole('button', { name: /separate window/i }));

    expect(open).toHaveBeenCalledTimes(1);
    const [url, name, features] = open.mock.calls[0];
    expect(url).toBe('/devices/SERIAL1/screen');
    expect(name).toBe('mdf-screen-SERIAL1');
    expect(features).toContain('popup=yes');
    vi.unstubAllGlobals();
  });

  /**
   * The button's placement, not just its existence.
   *
   * The standalone window used to sit above the preview and take its own row —
   * height denied to the phone screen, the one thing on this view worth the space.
   * In the header bar it costs nothing, since the bar already has the height of the
   * release button. The test guards the adjacency so the row doesn't return at the
   * next layout change.
   */
  it('keeps the separate window in the header bar, not above the preview', async () => {
    renderControl();

    const separate = await screen.findByRole('button', { name: /separate window/i });
    const releaseBtn = await screen.findByRole('button', { name: /release device/i });

    expect(separate.parentElement).toBe(releaseBtn.parentElement);
  });

  it("does not offer a separate window for someone else's session", async () => {
    api.get.mockResolvedValue({
      device: {
        id: 'd1', serial: 'SERIAL1', model: 'Pixel 7', manufacturer: 'Google',
        status: 'busy', streamUrl: 'ws://127.0.0.1:28004', metadata: null, tags: [],
      },
      activeSession: { userId: 'ktos-inny', userName: 'Bartek' },
    });
    renderControl();

    await screen.findByText(/Pixel 7/);
    expect(screen.queryByRole('button', { name: /separate window/i })).not.toBeInTheDocument();
  });


  /**
   * Device taken over elsewhere.
   *
   * There's one session per phone, so opening it in a second window closes the
   * first. The window that lost its session kept showing the image, and only the
   * first action needing a session ended with the baffling "no access to the
   * stream".
   */
  it('reports the device takeover and does not release the other session', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    api.get.mockResolvedValue({
      device: {
        id: 'd1', serial: 'SERIAL1', model: 'Pixel 7', manufacturer: 'Google',
        status: 'busy', streamUrl: 'ws://127.0.0.1:28004', metadata: null, tags: [],
      },
      activeSession: { id: 'moja-sesja', userId: 'u1', userName: 'Anna' },
    });

    const { unmount } = renderControl();
    await screen.findByTestId('podglad');

    // from now on another session holds the device
    api.get.mockResolvedValue({
      device: {
        id: 'd1', serial: 'SERIAL1', model: 'Pixel 7', manufacturer: 'Google',
        status: 'busy', streamUrl: 'ws://127.0.0.1:28004', metadata: null, tags: [],
      },
      activeSession: { id: 'inna-sesja', userId: 'u1', userName: 'Anna' },
    });

    await vi.advanceTimersByTimeAsync(16_000);

    expect(await screen.findByText(/taken over elsewhere/i)).toBeInTheDocument();
    expect(screen.queryByTestId('podglad')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /separate window/i })).not.toBeInTheDocument();

    // leaving such a window must not close the session that now holds the phone
    api.release.mockClear();
    unmount();
    await vi.advanceTimersByTimeAsync(500);
    expect(api.release).not.toHaveBeenCalled();
    vi.useRealTimers();
  });

  it('lets you take over the device again', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    api.get.mockResolvedValue({
      device: {
        id: 'd1', serial: 'SERIAL1', model: 'Pixel 7', manufacturer: 'Google',
        status: 'busy', streamUrl: 'ws://127.0.0.1:28004', metadata: null, tags: [],
      },
      activeSession: { id: 'moja-sesja', userId: 'u1', userName: 'Anna' },
    });

    renderControl();
    await screen.findByTestId('podglad');

    api.get.mockResolvedValue({
      device: {
        id: 'd1', serial: 'SERIAL1', model: 'Pixel 7', manufacturer: 'Google',
        status: 'busy', streamUrl: 'ws://127.0.0.1:28004', metadata: null, tags: [],
      },
      activeSession: { id: 'inna-sesja', userId: 'u1', userName: 'Anna' },
    });
    await vi.advanceTimersByTimeAsync(16_000);
    await screen.findByText(/taken over elsewhere/i);

    api.acquire.mockResolvedValue({
      session: { id: 'nowa-sesja', userId: 'u1' }, streamUrl: 'ws://x', nextBooking: null,
    });
    vi.useRealTimers();
    await userEvent.click(screen.getByRole('button', { name: /take over again/i }));

    expect(await screen.findByTestId('podglad')).toBeInTheDocument();
    expect(screen.queryByText(/taken over elsewhere/i)).not.toBeInTheDocument();
  });

  it('after unplugging shows the overlay at once, and after 15 s returns to the list and releases the session', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    // Not left to an earlier test: release() must resolve, or endOnDisconnect throws.
    api.release.mockResolvedValue({});
    api.get.mockResolvedValue({
      device: {
        id: 'd1', serial: 'SERIAL1', model: 'Pixel 7', manufacturer: 'Google',
        status: 'online', streamUrl: 'ws://127.0.0.1:28004', metadata: null, tags: [],
      },
      activeSession: { id: 'moja-sesja', userId: 'u1', userName: 'Anna' },
    });
    renderControl();
    await screen.findByTestId('podglad');

    // The preview's WebSocket dropped — the overlay appears at once, before the
    // server has confirmed the cause.
    act(() => { screenViewerCallbacks.onDisconnected?.(); });
    expect(screen.getByText(/connection lost|utracono połączenie/i)).toBeInTheDocument();

    // The server confirms the phone was unplugged ('removed').
    api.get.mockResolvedValue({
      device: {
        id: 'd1', serial: 'SERIAL1', model: 'Pixel 7', manufacturer: 'Google',
        status: 'offline', connectionState: 'removed',
        streamUrl: 'ws://127.0.0.1:28004', metadata: null, tags: [],
      },
      activeSession: { id: 'moja-sesja', userId: 'u1', userName: 'Anna' },
    });

    // The faster poll picks up the cause within a few seconds.
    await vi.advanceTimersByTimeAsync(3_500);
    await screen.findByText(/device disconnected|urządzenie odłączone/i);

    // After the 15 s buffer: back to the list, and the session is released.
    await vi.advanceTimersByTimeAsync(15_000);
    await screen.findByTestId('lista');
    expect(api.release).toHaveBeenCalledWith('SERIAL1');
    vi.useRealTimers();
  });

  describe('reboot ordered by the operator', () => {
    const deviceWith = (extra: Record<string, unknown>) => ({
      device: {
        id: 'd1', serial: 'SERIAL1', model: 'Pixel 7', manufacturer: 'Google',
        streamUrl: 'ws://127.0.0.1:28004', metadata: null, tags: [], ...extra,
      },
      activeSession: { id: 'moja-sesja', userId: 'u1', userName: 'Anna' },
    });

    // A reboot drops the stream and takes the phone off adb, reported as 'removed'.
    async function rebootAndLoseDevice() {
      api.get.mockResolvedValue(deviceWith({ status: 'online' }));
      renderControl();
      await screen.findByTestId('podglad');
      await userEvent.click(screen.getByRole('button', { name: /^(reboot|restart)$/i }));
      const dialog = await screen.findByRole('dialog');
      await userEvent.click(within(dialog).getByRole('button', { name: /^(reboot|restart)$/i }));
      await screen.findByText(/rebooting the device|restartuję urządzenie/i);

      api.get.mockResolvedValue(deviceWith({ status: 'offline', connectionState: 'removed' }));
      act(() => { screenViewerCallbacks.onDisconnected?.(); });
      await vi.advanceTimersByTimeAsync(3_500);
    }

    beforeEach(() => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      api.release.mockReset().mockResolvedValue({});
    });
    // Unmount releases after 200 ms; flush it here or it lands in the next test.
    afterEach(async () => {
      cleanup();
      await vi.advanceTimersByTimeAsync(300);
      vi.useRealTimers();
    });

    it('does not end the session during a reboot and does not report an unplugged phone', async () => {
      await rebootAndLoseDevice();
      await vi.advanceTimersByTimeAsync(20_000);

      expect(api.release).not.toHaveBeenCalled();
      expect(screen.getByText(/rebooting the device|restartuję urządzenie/i)).toBeInTheDocument();
      expect(screen.queryByText(/device disconnected|urządzenie odłączone/i)).not.toBeInTheDocument();
    });

    it('the stream returning after a reboot clears the overlay and keeps the session', async () => {
      await rebootAndLoseDevice();
      api.get.mockResolvedValue(deviceWith({ status: 'online' }));
      act(() => { screenViewerCallbacks.onConnected?.(); });
      await vi.advanceTimersByTimeAsync(20_000);

      expect(api.release).not.toHaveBeenCalled();
      expect(screen.queryByText(/rebooting the device|restartuję urządzenie/i)).not.toBeInTheDocument();
      expect(screen.queryByText(/device disconnected|urządzenie odłączone/i)).not.toBeInTheDocument();
    });

    it('when the phone does not come back, the countdown starts after the reboot limit and the session is released', async () => {
      await rebootAndLoseDevice();
      await vi.advanceTimersByTimeAsync(120_000);
      await screen.findByText(/device disconnected|urządzenie odłączone/i);
      expect(api.release).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(15_000);
      await screen.findByTestId('lista');
      expect(api.release).toHaveBeenCalledWith('SERIAL1');
    });
  });

});

/**
 * A role without control rights.
 *
 * An account with the `viewer` role saw the phone on the list, entered it, and got
 * a raw "Insufficient permissions" — a message that says neither what's wrong nor
 * what to do. The screen should say it in plain terms and not offer actions that
 * will be refused anyway.
 */
describe('Device viewed by a role without control', () => {
  beforeEach(() => {
    Object.values(api).forEach((f) => (f as ReturnType<typeof vi.fn>).mockReset?.());
    api.get.mockResolvedValue({
      device: {
        id: 'd1', serial: 'SERIAL1', model: 'Pixel 7', manufacturer: 'Google',
        status: 'online', streamUrl: 'ws://127.0.0.1:28004', metadata: null, tags: [],
      },
      activeSession: null,
    });
    api.getInfo.mockResolvedValue({
      network: { wifi: true, bluetooth: false }, battery: { level: 80 }, storage: {},
    });
    // Leaving the screen releases the device for this role too — the stub must
    // return a promise, since the code attaches `.catch` to it.
    api.release.mockResolvedValue({ message: 'Device released' });
    testRole = 'viewer';
  });

  it('explains the restriction instead of showing a permission error', async () => {
    renderControl();

    expect(await screen.findByText(/cannot take over this phone/i)).toBeInTheDocument();
    expect(screen.getByText(/requires the tester role/i)).toBeInTheDocument();
    expect(screen.queryByText(/Insufficient permissions/i)).not.toBeInTheDocument();
  });

  it('does not try to take over the device', async () => {
    // The request would come back 403 anyway — all it gave was a contentless message.
    renderControl();
    await screen.findByText(/cannot take over this phone/i);

    expect(api.acquire).not.toHaveBeenCalled();
  });

  it('does not offer tabs that change something on the phone', async () => {
    renderControl();
    await screen.findByText(/cannot take over this phone/i);

    expect(screen.queryByRole('button', { name: /^tools$/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^shell$/i })).not.toBeInTheDocument();
    expect(screen.queryByTestId('podglad')).not.toBeInTheDocument();
  });
});

/** Loading the device: only a 404 means "not found" — anything else shows its own cause. */
describe('Device load error', () => {
  it('404 means "not found"', async () => {
    api.get.mockRejectedValue({ status: 404, message: 'Device not found' });
    renderControl();
    expect(await screen.findByText(/device not found|nie znaleziono urządzenia/i)).toBeInTheDocument();
  });

  it('another error shows its own cause instead of "not found"', async () => {
    api.get.mockRejectedValue({ status: 502, message: 'The phone provider is unavailable' });
    renderControl();
    expect(await screen.findByText('The phone provider is unavailable')).toBeInTheDocument();
    expect(screen.queryByText(/device not found|nie znaleziono urządzenia/i)).not.toBeInTheDocument();
  });
});

