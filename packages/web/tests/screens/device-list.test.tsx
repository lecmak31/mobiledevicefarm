import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderScreen } from '../helpers/render.js';

const updateMock = vi.fn();
const listMock = vi.fn();
const releaseMock = vi.fn();
const retireMock = vi.fn();
const restoreMock = vi.fn();
vi.mock('../../src/lib/api.js', () => ({
  deviceApi: {
    list: (...a: unknown[]) => listMock(...a),
    update: (...a: unknown[]) => updateMock(...a),
    release: (...a: unknown[]) => releaseMock(...a),
    retire: (...a: unknown[]) => retireMock(...a),
    restore: (...a: unknown[]) => restoreMock(...a),
  },
}));

// The list asks for the role to know whether entering a phone makes sense.
let testRole = 'tester';
// The account matters separately from the role: view settings are saved per account.
let testAccount = 'u1';
vi.mock('../../src/lib/auth-context.js', () => ({
  useAuth: () => ({ user: { id: testAccount, name: 'Anna', role: testRole } }),
}));

const { default: DeviceList } = await import('../../src/pages/DeviceList.js');
const { markSessionExpired, clearSessionExpired } = await import(
  '../../src/lib/session-expired.js'
);
const { saveFailedRelease, clearFailedRelease } = await import(
  '../../src/lib/release-failure.js'
);

function device(over: Record<string, unknown> = {}) {
  return {
    id: 'd1',
    serial: 'SERIAL1',
    platform: 'android',
    model: 'Pixel 7',
    manufacturer: 'Google',
    osVersion: '14',
    sdkVersion: '34',
    abi: 'arm64-v8a',
    status: 'online',
    displayWidth: 1080,
    displayHeight: 2400,
    tags: null,
    metadata: null,
    batteryLevel: 80,
    batteryPowered: true,
    usedBy: null,
    bookedBy: null,
    nextBooking: null,
    poolName: 'Wspólne',
    unassigned: false,
    ...over,
  };
}

/**
 * Device list.
 *
 * The screen where all work with the farm begins: it must show what's free, what's
 * someone's, and what you must not touch.
 */
describe('Ekran listy urządzeń', () => {
  beforeEach(() => {
    listMock.mockReset();
    // The failed-release record survives the screen unmount, so without clearing
    // it would leak from test to test.
    clearFailedRelease();
  });

  /**
   * A release failure announces itself here.
   *
   * Leaving the phone screen no longer waits for the release — cleanup takes about
   * two seconds and there's no reason for anyone to watch it. The cost is that the
   * screen that ordered the release is gone before the outcome is known. So the
   * message must catch the user on the list, where they'd see their phone still
   * busy anyway.
   */
  it('mówi o nieudanym zwolnieniu telefonu', async () => {
    listMock.mockResolvedValue({ devices: [device({ status: 'busy' })], total: 1 });
    saveFailedRelease('SERIAL1');

    renderScreen(<DeviceList />);

    expect(await screen.findByText(/could not release SERIAL1/i)).toBeInTheDocument();
  });

  it('mówi, że sesja wygasła, gdy ekran wyszedł tu po końcu sesji', async () => {
    listMock.mockResolvedValue({ devices: [device()], total: 1 });
    markSessionExpired('SERIAL1');

    renderScreen(<DeviceList />);

    expect(
      await screen.findByText(/session for SERIAL1 has ended|sesja telefonu SERIAL1 wygasła/i)
    ).toBeInTheDocument();
    // The message disappears on the next visit to the list.
    clearSessionExpired();
  });

  it('opiekun sprzętu zwalnia cudzy telefon z listy', async () => {
    const busy = device({
      status: 'busy',
      usedBy: { userName: 'Bob', userEmail: 'bob@x', startedAt: new Date().toISOString() },
    });
    listMock.mockResolvedValue({ devices: [busy], total: 1 });
    releaseMock.mockResolvedValue({ message: 'Device released' });
    testRole = 'admin';
    vi.stubGlobal('confirm', vi.fn(() => true));
    try {
      renderScreen(<DeviceList />);
      const pressButton = await screen.findByRole('button', { name: /zwolnij|release/i });
      await userEvent.click(pressButton);
      // We confirm the release in the app dialog (it replaced the native confirm).
      const dialog = await screen.findByRole('dialog');
      await userEvent.click(within(dialog).getByRole('button', { name: /zwolnij|release/i }));
      await waitFor(() => expect(releaseMock).toHaveBeenCalledWith('SERIAL1'));
    } finally {
      testRole = 'tester';
      vi.unstubAllGlobals();
    }
  });

  it('opiekun wycofuje telefon offline z listy', async () => {
    listMock.mockResolvedValue({ devices: [device({ status: 'offline' })], total: 1 });
    retireMock.mockResolvedValue({ device: {} });
    testRole = 'admin';
    vi.stubGlobal('confirm', vi.fn(() => true));
    try {
      renderScreen(<DeviceList />);
      // Anchor the name: "Retired" (tab) must not match instead of "Retire"
      // (row button) — tests run in English.
      const pressButton = await screen.findByRole('button', { name: /^(wycofaj|retire)$/i });
      await userEvent.click(pressButton);
      // We confirm the retire in the app dialog (it replaced the native confirm).
      const dialog = await screen.findByRole('dialog');
      await userEvent.click(within(dialog).getByRole('button', { name: /^(wycofaj|retire)$/i }));
      await waitFor(() => expect(retireMock).toHaveBeenCalledWith('SERIAL1'));
    } finally {
      testRole = 'tester';
      vi.unstubAllGlobals();
    }
  });

  it('zakładka „Wycofane” listuje wycofane i pozwala przywrócić', async () => {
    listMock.mockImplementation((params?: { retired?: string }) =>
      Promise.resolve(
        params?.retired === 'true'
          ? { devices: [device({ serial: 'STARY9', status: 'offline', retiredAt: new Date().toISOString() })], total: 1 }
          : { devices: [device({ status: 'online' })], total: 1 }
      )
    );
    restoreMock.mockResolvedValue({ device: {} });
    testRole = 'admin';
    try {
      renderScreen(<DeviceList />);
      // Open the "Retired" tab.
      await userEvent.click(await screen.findByRole('button', { name: /^(wycofane|retired)$/i }));
      expect(await screen.findByText('STARY9')).toBeInTheDocument();
      await userEvent.click(screen.getByRole('button', { name: /^(przywróć|restore)$/i }));
      await waitFor(() => expect(restoreMock).toHaveBeenCalledWith('STARY9'));
    } finally {
      testRole = 'tester';
    }
  });

  it('tester nie widzi zakładki „Wycofane”', async () => {
    // Online, because a tester hides offline by default — otherwise the row would vanish.
    listMock.mockResolvedValue({ devices: [device({ status: 'online' })], total: 1 });
    renderScreen(<DeviceList />);
    await screen.findByText('SERIAL1');
    expect(screen.queryByRole('button', { name: /^(wycofane|retired)$/i })).not.toBeInTheDocument();
  });

  it('tester nie widzi przycisku zwolnienia cudzego telefonu', async () => {
    listMock.mockResolvedValue({
      devices: [
        device({
          status: 'busy',
          usedBy: { userName: 'Bob', userEmail: 'bob@x', startedAt: new Date().toISOString() },
        }),
      ],
      total: 1,
    });
    renderScreen(<DeviceList />);
    await screen.findByText('Bob');
    expect(screen.queryByRole('button', { name: /zwolnij|release/i })).not.toBeInTheDocument();
  });

  it('nie straszy komunikatem, gdy zwolnienie się udało', async () => {
    listMock.mockResolvedValue({ devices: [device()], total: 1 });

    renderScreen(<DeviceList />);

    expect(await screen.findByText('Pixel 7')).toBeInTheDocument();
    expect(screen.queryByText(/could not release/i)).not.toBeInTheDocument();
  });

  it('pokazuje urządzenia z serwera', async () => {
    listMock.mockResolvedValue({ devices: [device()], total: 1 });
    renderScreen(<DeviceList />);

    expect(await screen.findByText('Pixel 7')).toBeInTheDocument();
    expect(screen.getByText('SERIAL1')).toBeInTheDocument();
  });

  it('nie pokazuje wierszy, gdy farma jest pusta', async () => {
    listMock.mockResolvedValue({ devices: [], total: 0 });
    renderScreen(<DeviceList />);

    await waitFor(() => expect(listMock).toHaveBeenCalled());
    expect(screen.queryByText('SERIAL1')).not.toBeInTheDocument();
  });

  it('oznacza urządzenie nieprzypisane', async () => {
    // Only an admin sees it, and it's the one place where someone decides who the
    // phone belongs to.
    listMock.mockResolvedValue({
      devices: [device({ poolName: null, unassigned: true })],
      total: 1,
    });
    renderScreen(<DeviceList />);

    expect(await screen.findByText(/nieprzypisane|unassigned/i)).toBeInTheDocument();
  });

  it('pokazuje, kto trzyma urządzenie', async () => {
    listMock.mockResolvedValue({
      devices: [
        device({
          status: 'busy',
          usedBy: {
            userName: 'Anna',
            userEmail: 'anna@example.com',
            startedAt: new Date().toISOString(),
          },
        }),
      ],
      total: 1,
    });
    renderScreen(<DeviceList />);

    expect(await screen.findByText(/Anna/)).toBeInTheDocument();
  });

  it('daje odnośnik do dostępnego urządzenia, a wiersz zostaje wierszem', async () => {
    // A clickable row is a convenience for the mouse, but it's the named link that
    // gives keyboard access and what the screen reader announces.
    listMock.mockResolvedValue({ devices: [device()], total: 1 });
    const { container } = renderScreen(<DeviceList />);

    const link = await screen.findByRole('link', { name: 'Pixel 7' });
    expect(link).toHaveAttribute('href', '/devices/SERIAL1');
    // The table structure must stay valid — an <a> in <tbody> broke it.
    expect(container.querySelector('tbody > a')).toBeNull();
  });

  it('nie robi odnośnika z urządzenia zajętego przez kogoś innego', async () => {
    listMock.mockResolvedValue({
      devices: [
        device({
          bookedBy: { userName: 'Bartek', userEmail: 'b@example.com', mine: false, startsAt: '', endsAt: '' },
        }),
      ],
      total: 1,
    });
    renderScreen(<DeviceList />);

    await screen.findByText('SERIAL1');
    expect(screen.queryByRole('link', { name: 'Pixel 7' })).not.toBeInTheDocument();
  });

  it('nie wywraca się, gdy serwer nie odpowie', async () => {
    // A list failure must not leave a blank screen with no information.
    listMock.mockRejectedValue(new Error('brak połączenia'));
    renderScreen(<DeviceList />);

    await waitFor(() => expect(listMock).toHaveBeenCalled());
    expect(document.body.textContent).not.toBe('');
  });
});

/**
 * An account without control rights.
 *
 * The `viewer` role saw the phone as clickable, entered it, and was refused. Since
 * that screen has nothing for them — no preview, no tools — we don't send them
 * there at all, and state the reason above the list.
 */
describe('Lista urządzeń bez prawa sterowania', () => {
  beforeEach(() => {
    testRole = 'viewer';
    listMock.mockReset().mockResolvedValue({ devices: [device()] });
  });

  it('nie prowadzi na ekran urządzenia', async () => {
    renderScreen(<DeviceList />);
    await screen.findByText('Pixel 7');

    expect(screen.queryByRole('link', { name: /Pixel 7/ })).not.toBeInTheDocument();
  });

  it('mówi, dlaczego telefonu nie da się wziąć', async () => {
    renderScreen(<DeviceList />);

    expect(
      await screen.findByText(/not taking phones over|browsing the device list/i)
    ).toBeInTheDocument();
  });

  it('nie przygasza wolnych telefonów tylko z powodu roli', async () => {
    // The phone is free — lacking permission isn't the same as unavailability, and
    // a dimmed list would suggest a farm failure.
    renderScreen(<DeviceList />);

    const status = await screen.findByText(/available|dostępne/i);
    expect(status).toBeInTheDocument();
  });
});

describe('Lista urządzeń dla roli z prawem sterowania', () => {
  beforeEach(() => {
    testRole = 'tester';
    listMock.mockReset().mockResolvedValue({ devices: [device()] });
  });

  it('prowadzi na ekran urządzenia', async () => {
    renderScreen(<DeviceList />);

    expect(await screen.findByRole('link', { name: /Pixel 7/ })).toBeInTheDocument();
  });

  /**
   * Hiding offline phones.
   *
   * A phone unplugged for a while — broken, taken for another task — sits on the
   * list for weeks and mixes with the ones that matter. Tabs didn't solve it: "all"
   * shows offline too, and there's no separate "online and busy together" tab.
   */
  describe('Ukrywanie offline', () => {
    beforeEach(() => {
      localStorage.clear();
      testRole = 'tester';
      testAccount = 'u1';
    });

    const two = {
      devices: [
        device({ id: 'd1', serial: 'ZYWY', status: 'online' }),
        device({ id: 'd2', serial: 'MARTWY', status: 'offline', model: 'Galaxy A32' }),
      ],
      total: 2,
    };

    const toggle = () => screen.getByRole('switch');

    it('testerowi chowa offline od wejścia', async () => {
      listMock.mockResolvedValue(two);
      renderScreen(<DeviceList />);

      expect(await screen.findByText('ZYWY')).toBeInTheDocument();
      expect(screen.queryByText('MARTWY')).not.toBeInTheDocument();
      expect(toggle()).not.toBeChecked();
    });

    it('administratorowi pokazuje offline od wejścia', async () => {
      // They're responsible for the hardware, so a dead phone is information to
      // them, not a nuisance.
      testRole = 'admin';
      listMock.mockResolvedValue(two);
      renderScreen(<DeviceList />);

      expect(await screen.findByText('MARTWY')).toBeInTheDocument();
      expect(toggle()).toBeChecked();
    });

    it('przełącznik odsłania i chowa z powrotem', async () => {
      listMock.mockResolvedValue(two);
      renderScreen(<DeviceList />);
      await screen.findByText('ZYWY');

      await userEvent.click(toggle());
      expect(await screen.findByText('MARTWY')).toBeInTheDocument();

      await userEvent.click(toggle());
      expect(screen.queryByText('MARTWY')).not.toBeInTheDocument();
    });

    it('zakładka Offline pokazuje je mimo ukrycia', async () => {
      // Otherwise clicking the tab would give an empty list and look like a broken
      // screen.
      listMock.mockResolvedValue(two);
      renderScreen(<DeviceList />);
      await screen.findByText('ZYWY');

      await userEvent.click(screen.getByRole('button', { name: /Offline \(1\)/ }));

      expect(await screen.findByText('MARTWY')).toBeInTheDocument();
    });

    it('licznik przy zakładce nadal mówi o farmie, nie o widoku', async () => {
      listMock.mockResolvedValue(two);
      renderScreen(<DeviceList />);
      await screen.findByText('ZYWY');

      expect(screen.getByRole('button', { name: /Offline \(1\)/ })).toBeInTheDocument();
    });

    it('kliknięty wybór przeżywa ponowne wejście na listę', async () => {
      listMock.mockResolvedValue(two);
      const first = renderScreen(<DeviceList />);
      await screen.findByText('ZYWY');
      await userEvent.click(toggle());
      first.unmount();

      renderScreen(<DeviceList />);

      expect(await screen.findByText('MARTWY')).toBeInTheDocument();
    });

    it('samo wejście na listę nie utrwala ustawienia domyślnego', async () => {
      // Otherwise a tester who looked at the list once would keep the hiding
      // forever — even after being promoted to a hardware-owning role.
      listMock.mockResolvedValue(two);
      const first = renderScreen(<DeviceList />);
      await screen.findByText('ZYWY');
      first.unmount();

      testRole = 'admin';
      renderScreen(<DeviceList />);

      expect(await screen.findByText('MARTWY')).toBeInTheDocument();
    });

    it('wybór administratora nie staje się ustawieniem testera', async () => {
      // One machine, two logins: without separating per account, a tester arrived
      // at the list with offline revealed, though the default was to hide them.
      testRole = 'admin';
      testAccount = 'admin-1';
      listMock.mockResolvedValue(two);
      const adminView = renderScreen(<DeviceList />);
      expect(await screen.findByText('MARTWY')).toBeInTheDocument();
      adminView.unmount();

      testRole = 'tester';
      testAccount = 'tester-1';
      renderScreen(<DeviceList />);

      expect(await screen.findByText('ZYWY')).toBeInTheDocument();
      expect(screen.queryByText('MARTWY')).not.toBeInTheDocument();
    });

    it('każde konto pamięta własne kliknięcie', async () => {
      listMock.mockResolvedValue(two);
      const first = renderScreen(<DeviceList />);
      await screen.findByText('ZYWY');
      await userEvent.click(screen.getByRole('switch'));
      expect(await screen.findByText('MARTWY')).toBeInTheDocument();
      first.unmount();

      testAccount = 'inny-tester';
      renderScreen(<DeviceList />);

      expect(await screen.findByText('ZYWY')).toBeInTheDocument();
      expect(screen.queryByText('MARTWY')).not.toBeInTheDocument();
    });

    it('bez telefonów offline nie ma czego chować', async () => {
      listMock.mockResolvedValue({ devices: [device({ serial: 'ZYWY' })], total: 1 });
      renderScreen(<DeviceList />);
      await screen.findByText('ZYWY');

      // The "Offline (0)" tab itself stays — only the toggle disappears.
      expect(screen.queryByRole('switch')).not.toBeInTheDocument();
    });
  });


  /**
   * Naming devices right on the list.
   *
   * The name used to be changeable only on the phone screen, and entering it TAKES
   * OVER the device and ends with session cleanup. Naming the farm meant as many
   * takeovers as there are phones — for a purely descriptive action.
   */
  it('pozwala opiekunowi sprzętu nadać nazwę bez wchodzenia na telefon', async () => {
    testRole = 'admin';
    updateMock.mockReset().mockResolvedValue({});
    listMock.mockResolvedValue({ devices: [device()], total: 1 });
    renderScreen(<DeviceList />);

    await userEvent.click(await screen.findByRole('button', { name: /zmień nazwę|rename/i }));
    const field = screen.getByRole('textbox', { name: '' }) ?? screen.getByDisplayValue('');
    await userEvent.type(field, 'Bankowość');
    await userEvent.keyboard('{Enter}');

    await waitFor(() => expect(updateMock).toHaveBeenCalled());
    expect(updateMock.mock.calls[0][1]).toEqual({ customName: 'Bankowość' });
    // The name appears immediately, since they're usually assigned in batches.
    expect(await screen.findByText('Bankowość')).toBeInTheDocument();
  });

  it('nie pokazuje edycji nazwy komuś bez prawa do sprzętu', async () => {
    testRole = 'tester';
    listMock.mockResolvedValue({ devices: [device()], total: 1 });
    renderScreen(<DeviceList />);

    await screen.findByText('Pixel 7');
    expect(screen.queryByRole('button', { name: /zmień nazwę|rename/i })).not.toBeInTheDocument();
  });

  it('puste pole przywraca model', async () => {
    testRole = 'admin';
    updateMock.mockReset().mockResolvedValue({});
    listMock.mockResolvedValue({
      devices: [device({ metadata: { customName: 'Stara nazwa' } })],
      total: 1,
    });
    renderScreen(<DeviceList />);

    await userEvent.click(await screen.findByRole('button', { name: /zmień nazwę|rename/i }));
    await userEvent.clear(screen.getByDisplayValue('Stara nazwa'));
    await userEvent.keyboard('{Enter}');

    await waitFor(() => expect(updateMock).toHaveBeenCalled());
    expect(updateMock.mock.calls[0][1]).toEqual({ customName: '' });
    expect(await screen.findByText('Pixel 7')).toBeInTheDocument();
  });
  it('pokazuje kondycję i potwierdzony brak SIM iPhone’a bez temperatury', async () => {
    listMock.mockResolvedValue({ devices: [device({ platform: 'ios', model: 'iPhone 17', manufacturer: 'Apple',
      osVersion: '27.0', sdkVersion: null, batteryLevel: 100, batteryPowered: true, batteryTemperature: null,
      sim: { slots: [], hasCard: false },
    })], total: 1 });
    renderScreen(<DeviceList />);
    const row = (await screen.findByText('iPhone 17')).closest('tr')!;
    expect(within(row).getByText('⚡100%')).toBeInTheDocument();
    expect(within(row).getByText(/no SIM|brak SIM/i)).toBeInTheDocument();
    expect(row.textContent).not.toContain('null°');
  });

});
