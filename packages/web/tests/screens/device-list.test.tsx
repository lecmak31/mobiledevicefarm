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
describe('Device list screen', () => {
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
  it('reports a failed phone release', async () => {
    listMock.mockResolvedValue({ devices: [device({ status: 'busy' })], total: 1 });
    saveFailedRelease('SERIAL1');

    renderScreen(<DeviceList />);

    expect(await screen.findByText(/could not release SERIAL1/i)).toBeInTheDocument();
  });

  it('says the session expired when the screen exited here after the session ended', async () => {
    listMock.mockResolvedValue({ devices: [device()], total: 1 });
    markSessionExpired('SERIAL1');

    renderScreen(<DeviceList />);

    expect(
      await screen.findByText(/session for SERIAL1 has ended|sesja telefonu SERIAL1 wygasła/i)
    ).toBeInTheDocument();
    // The message disappears on the next visit to the list.
    clearSessionExpired();
  });

  it("a hardware owner releases someone else's phone from the list", async () => {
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

  it('a hardware owner retires an offline phone from the list', async () => {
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

  it('the "Retired" tab lists retired phones and allows restoring', async () => {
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

  it('a tester does not see the "Retired" tab', async () => {
    // Online, because a tester hides offline by default — otherwise the row would vanish.
    listMock.mockResolvedValue({ devices: [device({ status: 'online' })], total: 1 });
    renderScreen(<DeviceList />);
    await screen.findByText('SERIAL1');
    expect(screen.queryByRole('button', { name: /^(wycofane|retired)$/i })).not.toBeInTheDocument();
  });

  it("a tester does not see the release button for someone else's phone", async () => {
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

  it('does not alarm with a message when the release succeeded', async () => {
    listMock.mockResolvedValue({ devices: [device()], total: 1 });

    renderScreen(<DeviceList />);

    expect(await screen.findByText('Pixel 7')).toBeInTheDocument();
    expect(screen.queryByText(/could not release/i)).not.toBeInTheDocument();
  });

  it('shows devices from the server', async () => {
    listMock.mockResolvedValue({ devices: [device()], total: 1 });
    renderScreen(<DeviceList />);

    expect(await screen.findByText('Pixel 7')).toBeInTheDocument();
    expect(screen.getByText('SERIAL1')).toBeInTheDocument();
  });

  it('shows no rows when the farm is empty', async () => {
    listMock.mockResolvedValue({ devices: [], total: 0 });
    renderScreen(<DeviceList />);

    await waitFor(() => expect(listMock).toHaveBeenCalled());
    expect(screen.queryByText('SERIAL1')).not.toBeInTheDocument();
  });

  it('marks an unassigned device', async () => {
    // Only an admin sees it, and it's the one place where someone decides who the
    // phone belongs to.
    listMock.mockResolvedValue({
      devices: [device({ poolName: null, unassigned: true })],
      total: 1,
    });
    renderScreen(<DeviceList />);

    expect(await screen.findByText(/nieprzypisane|unassigned/i)).toBeInTheDocument();
  });

  it('shows who holds the device', async () => {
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

  it('gives a link to an available device, and the row stays a row', async () => {
    // A clickable row is a convenience for the mouse, but it's the named link that
    // gives keyboard access and what the screen reader announces.
    listMock.mockResolvedValue({ devices: [device()], total: 1 });
    const { container } = renderScreen(<DeviceList />);

    const link = await screen.findByRole('link', { name: 'Pixel 7' });
    expect(link).toHaveAttribute('href', '/devices/SERIAL1');
    // The table structure must stay valid — an <a> in <tbody> broke it.
    expect(container.querySelector('tbody > a')).toBeNull();
  });

  it('does not make a link from a device held by someone else', async () => {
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

  it('does not crash when the server does not respond', async () => {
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
describe('Device list without control rights', () => {
  beforeEach(() => {
    testRole = 'viewer';
    listMock.mockReset().mockResolvedValue({ devices: [device()] });
  });

  it('does not lead to the device screen', async () => {
    renderScreen(<DeviceList />);
    await screen.findByText('Pixel 7');

    expect(screen.queryByRole('link', { name: /Pixel 7/ })).not.toBeInTheDocument();
  });

  it('says why the phone cannot be taken', async () => {
    renderScreen(<DeviceList />);

    expect(
      await screen.findByText(/not taking phones over|browsing the device list/i)
    ).toBeInTheDocument();
  });

  it('does not dim free phones just because of the role', async () => {
    // The phone is free — lacking permission isn't the same as unavailability, and
    // a dimmed list would suggest a farm failure.
    renderScreen(<DeviceList />);

    const status = await screen.findByText(/available|dostępne/i);
    expect(status).toBeInTheDocument();
  });
});

describe('Device list for a role with control rights', () => {
  beforeEach(() => {
    testRole = 'tester';
    listMock.mockReset().mockResolvedValue({ devices: [device()] });
  });

  it('leads to the device screen', async () => {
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
  describe('Hiding offline', () => {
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

    it('hides offline for a tester from the start', async () => {
      listMock.mockResolvedValue(two);
      renderScreen(<DeviceList />);

      expect(await screen.findByText('ZYWY')).toBeInTheDocument();
      expect(screen.queryByText('MARTWY')).not.toBeInTheDocument();
      expect(toggle()).not.toBeChecked();
    });

    it('shows offline for an admin from the start', async () => {
      // They're responsible for the hardware, so a dead phone is information to
      // them, not a nuisance.
      testRole = 'admin';
      listMock.mockResolvedValue(two);
      renderScreen(<DeviceList />);

      expect(await screen.findByText('MARTWY')).toBeInTheDocument();
      expect(toggle()).toBeChecked();
    });

    it('the toggle reveals and hides again', async () => {
      listMock.mockResolvedValue(two);
      renderScreen(<DeviceList />);
      await screen.findByText('ZYWY');

      await userEvent.click(toggle());
      expect(await screen.findByText('MARTWY')).toBeInTheDocument();

      await userEvent.click(toggle());
      expect(screen.queryByText('MARTWY')).not.toBeInTheDocument();
    });

    it('the Offline tab shows them despite hiding', async () => {
      // Otherwise clicking the tab would give an empty list and look like a broken
      // screen.
      listMock.mockResolvedValue(two);
      renderScreen(<DeviceList />);
      await screen.findByText('ZYWY');

      await userEvent.click(screen.getByRole('button', { name: /Offline \(1\)/ }));

      expect(await screen.findByText('MARTWY')).toBeInTheDocument();
    });

    it('the tab counter still describes the farm, not the view', async () => {
      listMock.mockResolvedValue(two);
      renderScreen(<DeviceList />);
      await screen.findByText('ZYWY');

      expect(screen.getByRole('button', { name: /Offline \(1\)/ })).toBeInTheDocument();
    });

    it('a clicked choice survives re-entering the list', async () => {
      listMock.mockResolvedValue(two);
      const first = renderScreen(<DeviceList />);
      await screen.findByText('ZYWY');
      await userEvent.click(toggle());
      first.unmount();

      renderScreen(<DeviceList />);

      expect(await screen.findByText('MARTWY')).toBeInTheDocument();
    });

    it('just entering the list does not persist the default setting', async () => {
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

    it("an admin's choice does not become the tester's setting", async () => {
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

    it('each account remembers its own click', async () => {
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

    it('with no offline phones there is nothing to hide', async () => {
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
  it('lets a hardware owner set a name without entering the phone', async () => {
    testRole = 'admin';
    updateMock.mockReset().mockResolvedValue({});
    listMock.mockResolvedValue({ devices: [device()], total: 1 });
    renderScreen(<DeviceList />);

    await userEvent.click(await screen.findByRole('button', { name: /zmień nazwę|rename/i }));
    const field = screen.getByRole('textbox', { name: '' }) ?? screen.getByDisplayValue('');
    await userEvent.type(field, 'Zakupy');
    await userEvent.keyboard('{Enter}');

    await waitFor(() => expect(updateMock).toHaveBeenCalled());
    expect(updateMock.mock.calls[0][1]).toEqual({ customName: 'Zakupy' });
    // The name appears immediately, since they're usually assigned in batches.
    expect(await screen.findByText('Zakupy')).toBeInTheDocument();
  });

  it('does not show name editing to someone without hardware rights', async () => {
    testRole = 'tester';
    listMock.mockResolvedValue({ devices: [device()], total: 1 });
    renderScreen(<DeviceList />);

    await screen.findByText('Pixel 7');
    expect(screen.queryByRole('button', { name: /zmień nazwę|rename/i })).not.toBeInTheDocument();
  });

  it('an empty field restores the model', async () => {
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
  it('shows health and a confirmed missing SIM for an iPhone without temperature', async () => {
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
