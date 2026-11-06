import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderScreen } from '../helpers/render.js';

const listMock = vi.fn();
const summaryMock = vi.fn();
const setStatusMock = vi.fn();

vi.mock('../../src/lib/api.js', () => ({
  feedbackApi: {
    list: (p?: unknown) => listMock(p),
    summary: () => summaryMock(),
    setStatus: (id: number, s: string) => setStatusMock(id, s),
  },
}));

const { default: Feedback } = await import('../../src/pages/Feedback.js');

const ENTRY = {
  id: 5,
  createdAt: new Date('2026-09-10T09:00:00Z').toISOString(),
  userEmail: 'anna@example.com',
  userName: 'anna',
  deviceSerial: 'SERIAL1',
  deviceName: 'Pixel Anny',
  rating: 2,
  comment: 'Podgląd się rwał.',
  status: 'new',
  reviewedAt: null,
};

/**
 * Session feedback screen.
 *
 * Here an admin reviews ratings and comments and checks off what's already been
 * taken into account — so the test guards displaying an entry and changing its status.
 */
describe('Ekran feedbacku', () => {
  beforeEach(() => {
    listMock.mockReset().mockResolvedValue({ entries: [ENTRY], nextBefore: null });
    summaryMock.mockReset().mockResolvedValue({ total: 3, avgRating: 3.7, low: 1, new: 2 });
    setStatusMock.mockReset().mockResolvedValue({ id: 5, status: 'reviewed' });
  });

  it('pokazuje wpis z osobą, urządzeniem, komentarzem i skrótem', async () => {
    renderScreen(<Feedback />);
    expect(await screen.findByText('anna')).toBeInTheDocument();
    expect(screen.getByText('Pixel Anny')).toBeInTheDocument();
    expect(screen.getByText(/podgląd się rwał/i)).toBeInTheDocument();
    expect(screen.getByText(/3 responses|3 odpowiedzi/i)).toBeInTheDocument();
  });

  it('oznacza wpis jako przejrzany', async () => {
    renderScreen(<Feedback />);
    await screen.findByText('anna');
    await userEvent.click(screen.getByRole('button', { name: /^(new|nowy)$/i }));
    await waitFor(() => expect(setStatusMock).toHaveBeenCalledWith(5, 'reviewed'));
  });

  it('nie wysyła pustych filtrów przy szukaniu', async () => {
    renderScreen(<Feedback />);
    await screen.findByText('anna');
    await userEvent.click(screen.getByRole('button', { name: /szukaj|search/i }));
    const last = listMock.mock.calls[listMock.mock.calls.length - 1][0];
    expect(Object.keys(last)).toHaveLength(0);
  });
});
