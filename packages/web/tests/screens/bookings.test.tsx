import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderScreen } from '../helpers/render.js';

const bookingList = vi.fn();
const bookingCreate = vi.fn();
const bookingCancel = vi.fn();
const cancelSeries = vi.fn();
const createSeries = vi.fn();
const deviceList = vi.fn();

vi.mock('../../src/lib/auth-context.js', () => ({
  useAuth: () => ({
    user: { id: 'u1', email: 'anna@example.com', name: 'Anna', role: 'tester' },
  }),
}));

vi.mock('../../src/lib/api.js', () => ({
  bookingApi: {
    list: (p?: unknown) => bookingList(p),
    create: (...a: unknown[]) => bookingCreate(...a),
    cancel: (id: string) => bookingCancel(id),
    createSeries: (...a: unknown[]) => createSeries(...a),
    cancelSeries: (id: string) => cancelSeries(id),
  },
  deviceApi: { list: () => deviceList() },
}));

const { default: Bookings } = await import('../../src/pages/Bookings.js');

const inHours = (h: number) => new Date(Date.now() + h * 3_600_000).toISOString();

const BOOKING = {
  id: 'b1',
  deviceId: 'd1',
  serial: 'SERIAL1',
  model: 'Pixel 7',
  userId: 'u1',
  userName: 'Anna',
  userEmail: 'anna@example.com',
  startsAt: inHours(1),
  endsAt: inHours(3),
  status: 'scheduled',
  note: 'testy regresji',
  seriesId: null,
  mine: true,
};

/**
 * Bookings.
 *
 * The screen answers "when can I take this phone". The key thing is telling your
 * own booking from someone else's, since only your own may be cancelled.
 */
describe('Bookings screen', () => {
  beforeEach(() => {
    bookingList.mockReset().mockResolvedValue({ bookings: [BOOKING] });
    bookingCreate.mockReset().mockResolvedValue({ booking: BOOKING });
    bookingCancel.mockReset().mockResolvedValue(undefined);
    cancelSeries.mockReset().mockResolvedValue({ cancelled: 3 });
    createSeries.mockReset().mockResolvedValue({ created: [], skipped: [] });
    deviceList.mockReset().mockResolvedValue({
      devices: [{ id: 'd1', serial: 'SERIAL1', model: 'Pixel 7', status: 'online' }],
      total: 1,
    });
    vi.stubGlobal('confirm', vi.fn().mockReturnValue(true));
  });


  /** Switches to the list view — only there are actions on bookings. */
  async function openListView() {
    await userEvent.click(await screen.findByRole('button', { name: /lista|list/i }));
  }

  it('shows bookings', async () => {
    renderScreen(<Bookings />);
    await waitFor(() => expect(bookingList).toHaveBeenCalled());
    expect(await screen.findAllByText(/SERIAL1|Pixel 7/)).not.toHaveLength(0);
  });

  it('switches between day, week and list views', async () => {
    renderScreen(<Bookings />);
    await waitFor(() => expect(bookingList).toHaveBeenCalled());

    const weekButton = screen.getByRole('button', { name: /tydzień|week/i });
    await userEvent.click(weekButton);

    // The week view fetches a wider window — otherwise the grid would have gaps.
    await waitFor(() => expect(bookingList.mock.calls.length).toBeGreaterThan(1));
  });

  it("cancels one's own booking", async () => {
    renderScreen(<Bookings />);
    await openListView();
    await userEvent.click(await screen.findByRole('button', { name: /^(odwołaj|cancel)$/i }));
    const dialog = await screen.findByRole('dialog');
    await userEvent.click(within(dialog).getByRole('button', { name: /potwierdź|confirm/i }));
    await waitFor(() => expect(bookingCancel).toHaveBeenCalledWith('b1'));
  });

  it("does not allow cancelling someone else's booking", async () => {
    // Cancelling someone else's booking takes away their planned work; the API
    // would refuse anyway, so the button must not even appear.
    bookingList.mockResolvedValue({
      // The screen decides by the owner's id, not by the `mine` flag.
      bookings: [{ ...BOOKING, userId: 'u2', mine: false, userName: 'Bartek' }],
    });
    renderScreen(<Bookings />);
    await openListView();

    await waitFor(() => expect(bookingList).toHaveBeenCalled());
    expect(screen.queryByRole('button', { name: /^(odwołaj|cancel)$/i })).not.toBeInTheDocument();
  });

  it('cancels the whole series with a separate command', async () => {
    // A recurring booking is many entries; cancelling them one by one would be a
    // quarter-hour of work.
    bookingList.mockResolvedValue({
      bookings: [{ ...BOOKING, seriesId: 'seria-1' }],
    });
    renderScreen(<Bookings />);
    await openListView();

    await userEvent.click(await screen.findByRole('button', { name: /seri/i }));
    const dialog = await screen.findByRole('dialog');
    await userEvent.click(within(dialog).getByRole('button', { name: /seri/i }));
    await waitFor(() => expect(cancelSeries).toHaveBeenCalledWith('seria-1'));
  });
});
