import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, waitFor, render } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router';
import { I18nProvider } from '../../src/lib/i18n/index.js';
import { ThemeProvider } from '../../src/lib/theme.js';

const api = {
  get: vi.fn(),
  acquire: vi.fn(),
  release: vi.fn(),
};

vi.mock('../../src/lib/api.js', () => ({ deviceApi: api, getToken: () => 'token' }));

vi.mock('../../src/components/device/ScreenViewer.js', () => ({
  default: ({ streamUrl }: { streamUrl: string }) => (
    <div data-testid="podglad" data-stream={streamUrl} />
  ),
}));

const { default: DeviceScreen } = await import('../../src/pages/DeviceScreen.js');

function renderScreenOnly() {
  return render(
    <MemoryRouter initialEntries={['/devices/SERIAL1/screen']}>
      <ThemeProvider>
        <I18nProvider>
          <Routes>
            <Route path="/devices/:serial/screen" element={<DeviceScreen />} />
          </Routes>
        </I18nProvider>
      </ThemeProvider>
    </MemoryRouter>
  );
}

/**
 * A standalone window with just the phone screen.
 *
 * The point of this view isn't what it shows but what it doesn't do: it neither
 * takes over the device nor releases it. The main window holds the session, and
 * closing the preview must not take it away.
 */
describe('Separate preview window', () => {
  beforeEach(() => {
    api.get.mockReset();
    api.acquire.mockReset();
    api.release.mockReset();
    api.get.mockResolvedValue({
      device: { serial: 'SERIAL1', model: 'SM-A346B', streamUrl: 'ws://provider/stream/SERIAL1' },
    });
  });

  it('shows just the preview, without the nav bar', async () => {
    renderScreenOnly();

    await waitFor(() => expect(screen.getByTestId('podglad')).toBeInTheDocument());
    expect(screen.getByTestId('podglad')).toHaveAttribute(
      'data-stream',
      'ws://provider/stream/SERIAL1'
    );
    expect(screen.queryByRole('navigation')).not.toBeInTheDocument();
  });

  it('neither takes over nor releases the device when the window closes', async () => {
    const { unmount } = renderScreenOnly();
    await waitFor(() => expect(screen.getByTestId('podglad')).toBeInTheDocument());

    expect(api.acquire).not.toHaveBeenCalled();

    unmount();
    // Release in the main window is delayed by 200 ms; we wait longer so the test
    // doesn't pass just because it checks too early.
    await new Promise((r) => setTimeout(r, 300));
    expect(api.release).not.toHaveBeenCalled();
  });

  it('says plainly when the device cannot be loaded', async () => {
    api.get.mockRejectedValue(new Error('404'));
    renderScreenOnly();

    await waitFor(() =>
      expect(screen.getByText(/Take it over in the main window/i)).toBeInTheDocument()
    );
    expect(screen.queryByTestId('podglad')).not.toBeInTheDocument();
  });

  it('puts the model and serial number in the window title', async () => {
    renderScreenOnly();
    await waitFor(() => expect(document.title).toContain('SM-A346B'));
    expect(document.title).toContain('SERIAL1');
  });
});
