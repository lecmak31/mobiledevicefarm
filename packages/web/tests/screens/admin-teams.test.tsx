import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderScreen } from '../helpers/render.js';

const list = vi.fn();
const create = vi.fn();
const update = vi.fn();
const remove = vi.fn();

vi.mock('../../src/lib/api.js', () => ({
  teamApi: {
    list: () => list(),
    create: (n: string, d?: string) => create(n, d),
    update: (id: string, d: unknown) => update(id, d),
    delete: (id: string) => remove(id),
  },
}));

const { default: AdminTeams } = await import('../../src/pages/AdminTeams.js');

const TEAM = { id: 'z1', name: 'Zespół A', description: 'Testy retail', memberCount: 3 };

/**
 * Teams.
 *
 * A team decides which device pools its members see — deleting it removes people's
 * access to hardware, so it can't be a single click without asking.
 */
describe('Ekran zespołów', () => {
  beforeEach(() => {
    list.mockReset().mockResolvedValue({ teams: [TEAM] });
    create.mockReset().mockResolvedValue({ team: TEAM });
    update.mockReset().mockResolvedValue({ team: TEAM });
    remove.mockReset().mockResolvedValue(undefined);
  });

  it('pokazuje zespoły', async () => {
    renderScreen(<AdminTeams />);
    expect(await screen.findByText('Zespół A')).toBeInTheDocument();
  });

  it('zakłada zespół', async () => {
    renderScreen(<AdminTeams />);
    const fields = await screen.findAllByRole('textbox');
    await userEvent.type(fields[0], 'Zespół B');
    await userEvent.click(screen.getByRole('button', { name: /utwórz|dodaj|create|add/i }));

    await waitFor(() => expect(create).toHaveBeenCalled());
    expect(create.mock.calls[0][0]).toBe('Zespół B');
  });

  it('zmienia nazwę zespołu', async () => {
    renderScreen(<AdminTeams />);
    await userEvent.click(await screen.findByRole('button', { name: /edytuj|edit/i }));

    const fields = screen.getAllByRole('textbox');
    await userEvent.clear(fields[fields.length - 2]);
    await userEvent.type(fields[fields.length - 2], 'Zespół A2');
    await userEvent.click(screen.getByRole('button', { name: /zapisz|save/i }));

    await waitFor(() => expect(update).toHaveBeenCalled());
  });

  it('pyta o potwierdzenie przed usunięciem', async () => {
    renderScreen(<AdminTeams />);

    await userEvent.click(await screen.findByRole('button', { name: /usuń|delete/i }));
    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    expect(remove).not.toHaveBeenCalled();
  });
});
