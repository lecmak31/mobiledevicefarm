import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, act, fireEvent } from '@testing-library/react';
import { I18nProvider } from '../src/lib/i18n/index.js';
import { Notices, notifyError, notifyInfo, resetNotices, NOTICE_MS } from '../src/lib/notices.js';

/** In-app notices (instead of `alert()`). */
describe('Notices', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    resetNotices();
    render(
      <I18nProvider>
        <Notices />
      </I18nProvider>
    );
  });
  afterEach(() => {
    act(() => resetNotices());
    vi.useRealTimers();
  });

  it('the screen reader region exists before the first message arrives', () => {
    const region = screen.getByTestId('notices');
    expect(region).toHaveAttribute('aria-live', 'polite');
    expect(region).toBeEmptyDOMElement();
    act(() => notifyInfo('Zapisano'));
    expect(region).toHaveTextContent('Zapisano');
  });

  it("an error is role=alert with the server's cause; a plain JS error shows no details", () => {
    act(() => notifyError('Nie udało się', { status: 422, message: 'Żadna aplikacja nie otworzy adresu' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Żadna aplikacja nie otworzy adresu');
    act(() => notifyError('Inny błąd', new TypeError('x is undefined')));
    expect(screen.getByText('Inny błąd').closest('[role=alert]')).not.toHaveTextContent('x is undefined');
  });

  it('the same error several times is one notice with a counter', () => {
    act(() => {
      notifyError('Nie udało się');
      notifyError('Nie udało się');
      notifyError('Nie udało się');
    });
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    expect(screen.getByRole('alert')).toHaveTextContent('×3');
  });

  it('at most three at once - the oldest gives way', () => {
    act(() => ['a', 'b', 'c', 'd'].forEach((t) => notifyError(t)));
    expect(screen.getAllByRole('alert').map((n) => n.querySelector('p')?.textContent)).toEqual(['b', 'c', 'd']);
  });

  it('disappears by itself after a while, but not while someone is reading it (mouse or focus)', () => {
    act(() => notifyError('Czytam to'));
    const notice = screen.getByRole('alert');
    fireEvent.mouseEnter(notice);
    act(() => vi.advanceTimersByTime(NOTICE_MS.error * 3));
    expect(screen.getByRole('alert')).toBeInTheDocument();
    fireEvent.mouseLeave(notice);
    act(() => vi.advanceTimersByTime(NOTICE_MS.error - 1));
    expect(screen.queryByRole('alert')).toBeInTheDocument();
    act(() => vi.advanceTimersByTime(1));
    expect(screen.queryByRole('alert')).toBeNull();

    act(() => notifyError('Fokus'));
    fireEvent.focus(screen.getByRole('button', { name: 'Close' }));
    act(() => vi.advanceTimersByTime(NOTICE_MS.error * 2));
    expect(screen.getByRole('alert')).toHaveTextContent('Fokus');
  });

  it('info disappears faster than an error; × closes it at once', () => {
    act(() => notifyInfo('Zapisano'));
    act(() => vi.advanceTimersByTime(NOTICE_MS.info));
    expect(screen.queryByText('Zapisano')).toBeNull();
    act(() => notifyError('Błąd'));
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('alert')).toBeNull();
  });
});
