import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, waitFor, act } from '@testing-library/react';

const info = vi.fn();
vi.mock('../src/lib/api.js', () => ({ publicApi: { info: () => info() } }));

const { usePublicInfo, PUBLIC_INFO_STALE } = await import('../src/lib/public-info.js');

/**
 * The header and login read the announcement once per page load. After an admin
 * saves settings the settings context fires PUBLIC_INFO_STALE, so the new
 * announcement shows without a reload.
 */
describe('Informacje publiczne (ogłoszenie, etykieta)', () => {
  beforeEach(() => {
    info.mockReset();
  });

  it('po zapisie ustawień pobiera je ponownie', async () => {
    info.mockResolvedValueOnce({ announcement: null }).mockResolvedValueOnce({
      announcement: { text: 'Przerwa o 18:00', level: 'warning' },
    });
    const { result } = renderHook(() => usePublicInfo());
    await waitFor(() => expect(result.current).toEqual({ announcement: null }));

    act(() => {
      window.dispatchEvent(new Event(PUBLIC_INFO_STALE));
    });
    await waitFor(() => expect(result.current?.announcement?.text).toBe('Przerwa o 18:00'));
    expect(info).toHaveBeenCalledTimes(2);
  });
});
