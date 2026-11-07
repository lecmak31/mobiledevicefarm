import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, act } from '@testing-library/react';
import { ApiError, bookingApi, adbKeyApi } from '../src/lib/api.js';
import {
  I18nProvider,
  setCurrentLanguage,
  getCurrentLanguage,
  translateServerError,
  useI18n,
} from '../src/lib/i18n/index.js';
import { SERVER_ERRORS } from '../src/lib/i18n/server-errors.js';

/**
 * Server error messages.
 *
 * The server's `error` is a finished sentence in one language — the English UI
 * showed "Nie można rezerwować terminu w przeszłości". A known `code` must be
 * translated to the UI language; an unknown one keeps the server text.
 */
function respondWith(status: number, body: unknown) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(JSON.stringify(body), { status }))
  );
}

async function failure(call: () => Promise<unknown>): Promise<ApiError> {
  try {
    await call();
  } catch (err) {
    if (err instanceof ApiError) return err;
    throw err;
  }
  throw new Error('expected the call to fail');
}

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
  setCurrentLanguage('en');
});

describe('server error translation', () => {
  const pastBooking = {
    error: 'Nie można rezerwować terminu w przeszłości',
    code: 'booking_in_past',
  };

  it('shows the English sentence for a known code in the English UI', async () => {
    setCurrentLanguage('en');
    respondWith(400, pastBooking);
    const err = await failure(() => bookingApi.create('S1', 'a', 'b'));
    expect(err.message).toBe('You cannot book a slot in the past');
    // Screens branching on the code keep working.
    expect(err.status).toBe(400);
    expect(err.body?.code).toBe('booking_in_past');
    expect(err.body?.error).toBe(pastBooking.error);
  });

  it('shows the Polish sentence for a known code in the Polish UI', async () => {
    setCurrentLanguage('pl');
    respondWith(409, {
      error: 'User with this email already exists',
      code: 'email_taken',
    });
    const err = await failure(() => bookingApi.create('S1', 'a', 'b'));
    expect(err.message).toBe('Konto z tym adresem e-mail już istnieje');
  });

  it('interpolates params', async () => {
    respondWith(400, {
      error: 'Rezerwacja nie może być dłuższa niż 8 h',
      code: 'booking_too_long',
      params: { maxHours: 8 },
    });
    expect((await failure(() => bookingApi.create('S1', 'a', 'b'))).message).toBe(
      'A booking cannot be longer than 8 h'
    );

    setCurrentLanguage('pl');
    respondWith(400, {
      error: 'Nieprawidłowa data w parametrze from',
      code: 'invalid_date_param',
      params: { name: 'from' },
    });
    expect((await failure(() => bookingApi.list({ from: 'x' }))).message).toBe(
      'Nieprawidłowa data w parametrze from'
    );
  });

  it('falls back to the server text for an unknown code or no code', async () => {
    respondWith(409, { error: 'Coś nowego po stronie serwera', code: 'brand_new_code' });
    expect((await failure(() => adbKeyApi.add('k'))).message).toBe('Coś nowego po stronie serwera');

    respondWith(409, { error: 'Ten klucz jest już dodany' });
    expect((await failure(() => adbKeyApi.add('k'))).message).toBe('Ten klucz jest już dodany');

    // Inherited object keys are not codes.
    expect(translateServerError('toString', undefined, 'fallback')).toBe('fallback');
  });

  it('follows the language chosen in the provider', () => {
    let choose: (lang: 'pl' | 'en') => void = () => {};
    function Probe() {
      choose = useI18n().setLanguage;
      return null;
    }
    render(
      <I18nProvider>
        <Probe />
      </I18nProvider>
    );
    act(() => choose('pl'));
    expect(getCurrentLanguage()).toBe('pl');
    expect(translateServerError('name_taken', undefined, 'x')).toBe('Ta nazwa jest już zajęta');
    act(() => choose('en'));
    expect(translateServerError('name_taken', undefined, 'x')).toBe('This name is already taken');
  });

  it('has an English and a Polish sentence for every code', () => {
    for (const [code, text] of Object.entries(SERVER_ERRORS)) {
      expect(text.en, code).toBeTruthy();
      expect(text.pl, code).toBeTruthy();
    }
  });
});
