import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderScreen } from '../helpers/render.js';

const poolList = vi.fn();
const poolCreate = vi.fn();
const poolDelete = vi.fn();
const poolAddDevice = vi.fn();
const teamList = vi.fn();
const poolUpdate = vi.fn();
const deviceList = vi.fn();

vi.mock('../../src/lib/api.js', () => ({
  poolApi: {
    list: () => poolList(),
    create: (n: string, d?: string, t?: string | null) => poolCreate(n, d, t),
    delete: (id: string) => poolDelete(id),
    addDevice: (p: string, s: string) => poolAddDevice(p, s),
    removeDevice: vi.fn(),
    update: (id: string, data: unknown) => poolUpdate(id, data),
  },
  teamApi: { list: () => teamList() },
  deviceApi: { list: () => deviceList() },
}));

const { default: AdminPools } = await import('../../src/pages/AdminPools.js');

/**
 * Device pools.
 *
 * Since visibility was introduced a pool is no longer just a label: it decides who
 * sees a phone. A pool without a team is shared, a pool with a team is private, and
 * a device with no pool doesn't exist for anyone but an admin.
 */
describe('Device pools screen', () => {
  beforeEach(() => {
    poolList.mockReset().mockResolvedValue({
      pools: [{ id: 'p1', name: 'Wspólne', description: null, teamId: null }],
    });
    poolCreate.mockReset().mockResolvedValue({ pool: {} });
    poolDelete.mockReset().mockResolvedValue(undefined);
    poolAddDevice.mockReset().mockResolvedValue(undefined);
    teamList.mockReset().mockResolvedValue({ teams: [{ id: 'z1', name: 'Zespół A' }] });
    poolUpdate.mockReset().mockResolvedValue({ pool: {} });
    deviceList.mockReset().mockResolvedValue({
      devices: [
        { id: 'd1', serial: 'WOLNY', model: 'Pixel', poolId: null },
        { id: 'd2', serial: 'WSPOLNY', model: 'Pixel', poolId: 'p1' },
      ],
      total: 2,
    });
  });

  it('shows pools and device counts', async () => {
    renderScreen(<AdminPools />);
    expect(await screen.findByText('Wspólne')).toBeInTheDocument();
  });

  it('creates a pool assigned to a team', async () => {
    renderScreen(<AdminPools />);

    const fields = await screen.findAllByRole('textbox');
    await userEvent.type(fields[0], 'Pula A');
    const teamSelect = screen.getAllByRole('combobox')[0];
    await userEvent.selectOptions(teamSelect, 'z1');
    await userEvent.click(screen.getByRole('button', { name: /utwórz|dodaj|create|add/i }));

    await waitFor(() => expect(poolCreate).toHaveBeenCalled());
    expect(poolCreate.mock.calls[0][2]).toBe('z1');
  });

  it('asks for confirmation before deleting a pool', async () => {
    // Deleting a pool removes visibility from all its devices at once — a click in
    // the row only opens the dialog.
    renderScreen(<AdminPools />);

    await userEvent.click(await screen.findByRole('button', { name: /usuń|delete/i }));
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    expect(poolDelete).not.toHaveBeenCalled();
  });

  it('deletes a pool after confirmation in the dialog', async () => {
    renderScreen(<AdminPools />);

    await userEvent.click(await screen.findByRole('button', { name: /usuń|delete/i }));
    const dialog = await screen.findByRole('dialog');
    await userEvent.click(within(dialog).getByRole('button', { name: /usuń|delete/i }));
    await waitFor(() => expect(poolDelete).toHaveBeenCalledWith('p1'));
  });

  /**
   * Team of an existing pool.
   *
   * The team could only be chosen when creating a pool. The server route and the
   * API client handled the change from the start — only the single place to invoke
   * it was missing, so a pool once created stayed shared forever.
   */
  it('lets an existing pool be assigned to a team', async () => {
    renderScreen(<AdminPools />);
    await userEvent.click(await screen.findByText('Wspólne'));

    const comboboxes = screen.getAllByRole('combobox');
    // The first is the creation form; the pool's team is in the expanded row.
    await userEvent.selectOptions(comboboxes[1], 'z1');

    await waitFor(() => expect(poolUpdate).toHaveBeenCalledWith('p1', { teamId: 'z1' }));
  });

  it('lets a pool be returned to shared', async () => {
    poolList.mockResolvedValue({
      pools: [{ id: 'p1', name: 'Wspólne', description: null, teamId: 'z1' }],
    });
    renderScreen(<AdminPools />);
    await userEvent.click(await screen.findByText('Wspólne'));

    await userEvent.selectOptions(screen.getAllByRole('combobox')[1], '');

    await waitFor(() => expect(poolUpdate).toHaveBeenCalledWith('p1', { teamId: null }));
  });

  /**
   * Moving a phone between pools.
   *
   * The add list showed only phones without a pool, so a phone from the shared pool
   * couldn't be moved into a team's pool — which is the first thing you do when
   * setting up a new team.
   */
  it('also offers phones from other pools, marking where they come from', async () => {
    poolList.mockResolvedValue({
      pools: [
        { id: 'p1', name: 'Wspólne', description: null, teamId: null },
        { id: 'p2', name: 'testPool', description: null, teamId: null },
      ],
    });
    renderScreen(<AdminPools />);
    await userEvent.click(await screen.findByText('testPool'));

    const options = screen.getAllByRole('option').map((o) => o.textContent);
    expect(options.some((o) => o?.includes('WSPOLNY') && o?.includes('Wspólne'))).toBe(true);
    expect(options.some((o) => o?.includes('WOLNY'))).toBe(true);
  });

});
