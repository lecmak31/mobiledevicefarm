import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderScreen, ADMIN, TESTER } from '../helpers/render.js';

/**
 * The whole settings form against the REAL SettingsProvider — only the HTTP
 * layer (`settingsApi`) is stubbed. farm-settings.test.tsx covers the screen with
 * a stubbed context; here the point is what actually leaves for PATCH /settings.
 */

const api = vi.hoisted(() => ({ get: vi.fn(), update: vi.fn() }));
vi.mock('../../src/lib/api.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/lib/api.js')>()),
  settingsApi: { get: api.get, update: api.update },
}));

let currentUser: Record<string, unknown> = ADMIN;
vi.mock('../../src/lib/auth-context.js', () => ({
  useAuth: () => ({ user: currentUser }),
}));

const { ApiError } = await import('../../src/lib/api.js');
const { SettingsProvider } = await import('../../src/lib/settings-context.js');
const { default: FarmSettings } = await import('../../src/pages/FarmSettings.js');

/** Server defaults for all 22 keys of the registry (settings.service.ts). */
const DEFAULTS: Record<string, unknown> = {
  'artifacts.logcat.enabled': true,
  'artifacts.crash.enabled': true,
  'sms.reader.enabled': false,
  'artifacts.actions.enabled': false,
  'artifacts.actions.redactPasswords': false,
  'artifacts.retentionDays': 14,
  'recording.maxMinutes': 3,
  'auth.signup.enabled': true,
  'auth.identifierLabel': '',
  'announcement.enabled': false,
  'announcement.text': '',
  'announcement.level': 'info',
  'nav.hidden': [],
  'apps.pinned': [],
  'apps.openUrlDefault': '',
  'cleanup.keepRunning': [],
  'cleanup.keepInstalled': [],
  'alerts.enabled': true,
  'alerts.offlineMinutes': 5,
  'alerts.batteryPercent': 20,
  'alerts.temperatureC': 45,
  'alerts.sessionHours': 8,
};

/** The bounds GET /settings sends in `definitions` (copied from the server registry). */
const DEFINITIONS: Record<string, Record<string, unknown>> = {
  'artifacts.retentionDays': { type: 'number', default: 14, min: 1, max: 365 },
  'recording.maxMinutes': { type: 'number', default: 3, min: 1, max: 30 },
  'auth.identifierLabel': { type: 'text', default: '', maxLength: 40 },
  'announcement.text': { type: 'text', default: '', maxLength: 500 },
  'apps.openUrlDefault': { type: 'text', default: '', maxLength: 2048 },
  'alerts.offlineMinutes': { type: 'number', default: 5, min: 1, max: 120 },
  'alerts.batteryPercent': { type: 'number', default: 20, min: 0, max: 100 },
  'alerts.temperatureC': { type: 'number', default: 45, min: 30, max: 70 },
  'alerts.sessionHours': { type: 'number', default: 8, min: 1, max: 48 },
};

const TABS = {
  announcement: /^(announcement|komunikat)/i,
  accounts: /^(accounts|konta)/i,
  artifacts: /^(artifacts|artefakty)/i,
  alerts: /^(alerts|ostrzeżenia)/i,
  cleanup: /^(cleanup|sprzątanie)/i,
  interface: /^(interface|interfejs)/i,
} as const;
type TabId = keyof typeof TABS;

const UNSAVED = /unsaved changes|niezapisane zmiany/i;
const SAVE = /^(save|zapisz)$/i;

function serve(overrides: Record<string, unknown> = {}, definitions = DEFINITIONS) {
  api.get.mockResolvedValue({ settings: { ...DEFAULTS, ...overrides }, definitions });
}

/**
 * Renders and waits until the form holds the server values. The first frame
 * after loading still shows an empty form copy (dots on every tab, unchecked
 * boxes) — asserting then is a race under load.
 */
async function renderForm() {
  const view = renderScreen(
    <SettingsProvider>
      <FarmSettings />
    </SettingsProvider>
  );
  await screen.findByRole('button', { name: TABS.announcement });
  await waitFor(() => expect(screen.queryByTitle(UNSAVED)).not.toBeInTheDocument());
  return view;
}

async function openTab(tab: TabId) {
  await userEvent.click(await screen.findByRole('button', { name: TABS[tab] }));
}

const tabButton = (tab: TabId) => screen.getByRole('button', { name: TABS[tab] });
const panel = () => screen.getByRole('button', { name: SAVE }).parentElement!;

/**
 * Select the whole number and type over it, like a person does. Not clear() +
 * type(): the form turns an emptied number field into 0, so newer user-event
 * versions end up typing after that zero ("0" becomes "00").
 */
async function replaceNumber(el: HTMLElement, value: string) {
  const input = el as HTMLInputElement;
  await userEvent.type(input, value, {
    initialSelectionStart: 0,
    initialSelectionEnd: input.value.length,
  });
}

beforeEach(() => {
  currentUser = ADMIN;
  api.get.mockReset();
  api.update.mockReset().mockImplementation(async (changes: Record<string, unknown>) => ({
    settings: { ...DEFAULTS, ...changes },
  }));
  serve();
});

describe('Farm settings - every section and its fields', () => {
  it('every section shows its fields with values from the server', async () => {
    serve({
      'announcement.enabled': true,
      'announcement.text': 'Przegląd w sobotę',
      'announcement.level': 'warning',
      'auth.signup.enabled': false,
      'auth.identifierLabel': 'Login',
      'artifacts.actions.enabled': true,
      'artifacts.actions.redactPasswords': true,
      'artifacts.retentionDays': 30,
      'recording.maxMinutes': 7,
      'alerts.offlineMinutes': 11,
      'alerts.batteryPercent': 22,
      'alerts.temperatureC': 44,
      'alerts.sessionHours': 9,
      'cleanup.keepRunning': ['com.a.run', 'com.b.run'],
      'cleanup.keepInstalled': ['com.c.keep'],
      'nav.hidden': ['/bookings'],
      'apps.pinned': ['com.example.shop'],
      'apps.openUrlDefault': 'https://portal.example.com/',
    });
    await renderForm();

    // Announcement (the start tab).
    expect(await screen.findByRole('checkbox', { name: /show an announcement|komunikat/i })).toBeChecked();
    expect(screen.getByDisplayValue('Przegląd w sobotę')).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: /severity|waga/i })).toHaveValue('warning');

    await openTab('accounts');
    expect(screen.getByRole('checkbox', { name: /create their own accounts|własne konta/i })).not.toBeChecked();
    expect(screen.getByRole('textbox', { name: /login field label|etykieta/i })).toHaveValue('Login');

    await openTab('artifacts');
    expect(screen.getByRole('checkbox', { name: /logcat/i })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: /record session actions|nagrywaj/i })).toBeChecked();
    expect(screen.getByRole('checkbox', { name: /hide password-field text|hase/i })).toBeChecked();
    expect(screen.getByDisplayValue('30')).toHaveAttribute('type', 'number');
    expect(screen.getByDisplayValue('7')).toHaveAttribute('type', 'number');

    await openTab('alerts');
    expect(screen.getByRole('checkbox', { name: /report phone problems|zgłaszaj/i })).toBeChecked();
    expect(screen.getByRole('spinbutton', { name: /no signal|bez sygnału/i })).toHaveValue(11);
    expect(screen.getByRole('spinbutton', { name: /battery below|bateria poniżej/i })).toHaveValue(22);
    expect(screen.getByRole('spinbutton', { name: /temperature above|temperatura powyżej/i })).toHaveValue(44);
    expect(screen.getByRole('spinbutton', { name: /session longer|sesja dłuższa/i })).toHaveValue(9);

    await openTab('cleanup');
    expect(screen.getByPlaceholderText(/com\.firma\.agent/)).toHaveValue('com.a.run\ncom.b.run');
    expect(screen.getByPlaceholderText(/com\.firma\.apka/)).toHaveValue('com.c.keep');

    await openTab('interface');
    const group = screen.getByRole('group', { name: /navigation tabs|zakładki/i });
    expect(within(group).getByRole('checkbox', { name: /^(bookings|rezerwacje)$/i })).not.toBeChecked();
    expect(within(group).getByRole('checkbox', { name: /^(dashboard|pulpit)$/i })).toBeChecked();
    expect(screen.getByRole('textbox', { name: /open url/i })).toHaveValue('https://portal.example.com/');
    expect(screen.getByPlaceholderText(/com\.example\.myapp/)).toHaveValue('com.example.shop');
  });

  it('nothing is marked unsaved at the start', async () => {
    await renderForm();
    await screen.findByRole('button', { name: SAVE });
    // The very first frame after loading compares an empty form copy with the
    // server values (dots flash on every tab) — the settled screen must be clean.
    await waitFor(() => expect(screen.queryByTitle(UNSAVED)).not.toBeInTheDocument());
    expect(screen.getByRole('button', { name: SAVE })).toBeDisabled();
  });
});

/**
 * One row per setting the form edits: where it lives, how a person changes it,
 * and what must reach PATCH /settings.
 */
const EDITS: {
  key: string;
  tab: TabId;
  initial?: Record<string, unknown>;
  edit: () => Promise<void>;
  expected: unknown;
}[] = [
  {
    key: 'announcement.enabled', tab: 'announcement', expected: true,
    edit: async () => userEvent.click(screen.getByRole('checkbox', { name: /show an announcement|komunikat/i })),
  },
  {
    key: 'announcement.text', tab: 'announcement', expected: 'Przerwa o 18:00',
    edit: async () => userEvent.type(screen.getByPlaceholderText(/saturday 12\.09|sobota 12\.09/i), 'Przerwa o 18:00'),
  },
  {
    key: 'announcement.level', tab: 'announcement', expected: 'critical',
    edit: async () => userEvent.selectOptions(screen.getByRole('combobox', { name: /severity|waga/i }), 'critical'),
  },
  {
    key: 'auth.signup.enabled', tab: 'accounts', expected: false,
    edit: async () => userEvent.click(screen.getByRole('checkbox', { name: /create their own accounts|własne konta/i })),
  },
  {
    key: 'auth.identifierLabel', tab: 'accounts', expected: 'Numer pracownika',
    edit: async () => userEvent.type(screen.getByRole('textbox', { name: /login field label|etykieta/i }), 'Numer pracownika'),
  },
  {
    key: 'artifacts.logcat.enabled', tab: 'artifacts', expected: false,
    edit: async () => userEvent.click(screen.getByRole('checkbox', { name: /logcat/i })),
  },
  {
    key: 'artifacts.crash.enabled', tab: 'artifacts', expected: false,
    edit: async () => userEvent.click(screen.getByRole('checkbox', { name: /crash records|wywrotki/i })),
  },
  {
    key: 'sms.reader.enabled', tab: 'artifacts', expected: true,
    edit: async () => userEvent.click(screen.getByRole('checkbox', { name: /sms reader|czytnik sms/i })),
  },
  {
    key: 'artifacts.actions.enabled', tab: 'artifacts', expected: true,
    edit: async () => userEvent.click(screen.getByRole('checkbox', { name: /record session actions|nagrywaj/i })),
  },
  {
    key: 'artifacts.actions.redactPasswords', tab: 'artifacts', expected: true,
    initial: { 'artifacts.actions.enabled': true },
    edit: async () => userEvent.click(screen.getByRole('checkbox', { name: /hide password-field text|hase/i })),
  },
  {
    key: 'artifacts.retentionDays', tab: 'artifacts', expected: 30,
    edit: async () => replaceNumber(screen.getByDisplayValue('14'), '30'),
  },
  {
    key: 'recording.maxMinutes', tab: 'artifacts', expected: 10,
    edit: async () => replaceNumber(screen.getByDisplayValue('3'), '10'),
  },
  {
    key: 'alerts.enabled', tab: 'alerts', expected: false,
    edit: async () => userEvent.click(screen.getByRole('checkbox', { name: /report phone problems|zgłaszaj/i })),
  },
  {
    key: 'alerts.offlineMinutes', tab: 'alerts', expected: 15,
    edit: async () => replaceNumber(screen.getByRole('spinbutton', { name: /no signal|bez sygnału/i }), '15'),
  },
  {
    key: 'alerts.batteryPercent', tab: 'alerts', expected: 10,
    edit: async () => replaceNumber(screen.getByRole('spinbutton', { name: /battery below|bateria poniżej/i }), '10'),
  },
  {
    key: 'alerts.temperatureC', tab: 'alerts', expected: 50,
    edit: async () => replaceNumber(screen.getByRole('spinbutton', { name: /temperature above|temperatura powyżej/i }), '50'),
  },
  {
    key: 'alerts.sessionHours', tab: 'alerts', expected: 12,
    edit: async () => replaceNumber(screen.getByRole('spinbutton', { name: /session longer|sesja dłuższa/i }), '12'),
  },
  {
    key: 'cleanup.keepRunning', tab: 'cleanup', expected: ['com.firma.agent'],
    edit: async () => userEvent.type(screen.getByPlaceholderText(/com\.firma\.agent/), 'com.firma.agent{Enter}'),
  },
  {
    key: 'cleanup.keepInstalled', tab: 'cleanup', expected: ['com.firma.apka'],
    edit: async () => userEvent.type(screen.getByPlaceholderText(/com\.firma\.apka/), '  com.firma.apka  '),
  },
  {
    key: 'nav.hidden', tab: 'interface', expected: ['/bookings'],
    edit: async () =>
      userEvent.click(
        within(screen.getByRole('group', { name: /navigation tabs|zakładki/i })).getByRole('checkbox', { name: /^(bookings|rezerwacje)$/i })
      ),
  },
  {
    key: 'apps.pinned', tab: 'interface', expected: ['com.example.shop', 'com.example.corp'],
    edit: async () => userEvent.type(screen.getByPlaceholderText(/com\.example\.myapp/), 'com.example.shop{Enter}{Enter}com.example.corp'),
  },
  {
    key: 'apps.openUrlDefault', tab: 'interface', expected: 'https://portal.example.com/',
    edit: async () => userEvent.type(screen.getByRole('textbox', { name: /open url/i }), 'https://portal.example.com/'),
  },
];

describe('Farm settings - changing every setting', () => {
  it.each(EDITS)('$key: dot in its section, save sends the new value, clean after save', async ({ key, tab, initial, edit, expected }) => {
    serve(initial);
    await renderForm();
    await openTab(tab);
    await edit();

    // The dot sits on this section's tab and nowhere else.
    const dots = screen.getAllByTitle(UNSAVED);
    expect(dots).toHaveLength(1);
    expect(tabButton(tab)).toContainElement(dots[0]);

    const save = screen.getByRole('button', { name: SAVE });
    expect(save).toBeEnabled();
    await userEvent.click(save);
    await waitFor(() => expect(api.update).toHaveBeenCalledTimes(1));
    expect(api.update.mock.calls[0][0][key]).toEqual(expected);

    expect(await screen.findByText(/settings saved|zapisano/i)).toBeInTheDocument();
    expect(screen.queryByTitle(UNSAVED)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: SAVE })).toBeDisabled();
  });

  it('the form covers all 22 settings', () => {
    // SMS and crash collection used to have no switch — only the API could change them.
    const covered = new Set(EDITS.map((e) => e.key));
    expect(Object.keys(DEFAULTS).filter((k) => !covered.has(k))).toEqual([]);
  });

  it('save sends only the changed settings', async () => {
    // Sending every loaded key overwrote another admin's concurrent change, pinned
    // defaults as stored rows and filled the audit log with untouched keys.
    serve({ 'sms.reader.enabled': true, 'artifacts.crash.enabled': false });
    await renderForm();
    await openTab('artifacts');
    await userEvent.click(screen.getByRole('checkbox', { name: /logcat/i }));
    await userEvent.click(screen.getByRole('button', { name: SAVE }));

    await waitFor(() => expect(api.update).toHaveBeenCalled());
    expect(api.update.mock.calls[0][0]).toEqual({ 'artifacts.logcat.enabled': false });
  });

  it('changes in several sections go in one save and each section gets its dot', async () => {
    await renderForm();
    await screen.findByRole('checkbox', { name: /show an announcement|komunikat/i });
    await userEvent.click(screen.getByRole('checkbox', { name: /show an announcement|komunikat/i }));
    await openTab('alerts');
    await replaceNumber(screen.getByRole('spinbutton', { name: /battery below|bateria poniżej/i }), '35');

    expect(tabButton('announcement')).toContainElement(within(tabButton('announcement')).getByTitle(UNSAVED));
    expect(tabButton('alerts')).toContainElement(within(tabButton('alerts')).getByTitle(UNSAVED));
    expect(within(tabButton('artifacts')).queryByTitle(UNSAVED)).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: SAVE }));
    await waitFor(() => expect(api.update).toHaveBeenCalledTimes(1));
    expect(api.update.mock.calls[0][0]).toMatchObject({ 'announcement.enabled': true, 'alerts.batteryPercent': 35 });
  });

  it('while saving the button is disabled and says it is saving', async () => {
    let finish!: (v: unknown) => void;
    api.update.mockImplementation(() => new Promise((r) => (finish = r)));
    await renderForm();
    await userEvent.click(await screen.findByRole('checkbox', { name: /show an announcement|komunikat/i }));
    await userEvent.click(screen.getByRole('button', { name: SAVE }));

    const busy = await screen.findByRole('button', { name: /saving|zapisywanie/i });
    expect(busy).toBeDisabled();
    finish({ settings: { ...DEFAULTS, 'announcement.enabled': true } });
    expect(await screen.findByText(/settings saved|zapisano/i)).toBeInTheDocument();
  });
});

describe('Farm settings - dependent fields', () => {
  it('"Hide password-field text" is inactive while action recording is off', async () => {
    await renderForm();
    await openTab('artifacts');
    const redact = screen.getByRole('checkbox', { name: /hide password-field text|hase/i });
    expect(redact).toBeDisabled();

    await userEvent.click(screen.getByRole('checkbox', { name: /record session actions|nagrywaj/i }));
    expect(redact).toBeEnabled();
    await userEvent.click(redact);
    expect(redact).toBeChecked();

    // Switching recording off again locks the field but keeps its value.
    await userEvent.click(screen.getByRole('checkbox', { name: /record session actions|nagrywaj/i }));
    expect(redact).toBeDisabled();
    expect(redact).toBeChecked();
  });

  it('alert thresholds are inactive while alerts are off', async () => {
    await renderForm();
    await openTab('alerts');
    const thresholds = screen.getAllByRole('spinbutton');
    expect(thresholds).toHaveLength(4);
    thresholds.forEach((f) => expect(f).toBeEnabled());

    await userEvent.click(screen.getByRole('checkbox', { name: /report phone problems|zgłaszaj/i }));
    thresholds.forEach((f) => expect(f).toBeDisabled());
  });

  it('announcement text and level can be prepared while the announcement is off', async () => {
    // By design (settings.service.ts): the text is prepared ahead and switched on later.
    await renderForm();
    expect(await screen.findByRole('checkbox', { name: /show an announcement|komunikat/i })).not.toBeChecked();
    expect(screen.getByPlaceholderText(/saturday 12\.09|sobota 12\.09/i)).toBeEnabled();
    expect(screen.getByRole('combobox', { name: /severity|waga/i })).toBeEnabled();
  });

  it('announcement level has exactly three values from the registry', async () => {
    await renderForm();
    const level = await screen.findByRole('combobox', { name: /severity|waga/i });
    const values = within(level).getAllByRole('option').map((o) => (o as HTMLOptionElement).value);
    expect(values).toEqual(['info', 'warning', 'critical']);
  });

  it('settings and devices cannot be hidden from the bar - they are not on the list', async () => {
    await renderForm();
    await openTab('interface');
    const group = screen.getByRole('group', { name: /navigation tabs|zakładki/i });
    expect(within(group).getAllByRole('checkbox')).toHaveLength(10);
    expect(within(group).queryByRole('checkbox', { name: /^(settings|ustawienia)$/i })).not.toBeInTheDocument();
    expect(within(group).queryByRole('checkbox', { name: /^(devices|urządzenia)$/i })).not.toBeInTheDocument();
  });
});

describe('Farm settings - field bounds', () => {
  it('number fields get min and max from the server definition', async () => {
    await renderForm();
    await openTab('artifacts');
    const retention = screen.getByDisplayValue('14');
    expect(retention).toHaveAttribute('min', '1');
    expect(retention).toHaveAttribute('max', '365');
    const recording = screen.getByDisplayValue('3');
    expect(recording).toHaveAttribute('min', '1');
    expect(recording).toHaveAttribute('max', '30');

    await openTab('alerts');
    const bounds = (name: RegExp) => {
      const f = screen.getByRole('spinbutton', { name });
      return [f.getAttribute('min'), f.getAttribute('max')];
    };
    expect(bounds(/no signal|bez sygnału/i)).toEqual(['1', '120']);
    expect(bounds(/battery below|bateria poniżej/i)).toEqual(['0', '100']);
    expect(bounds(/temperature above|temperatura powyżej/i)).toEqual(['30', '70']);
    expect(bounds(/session longer|sesja dłuższa/i)).toEqual(['1', '48']);
  });

  it('text fields have a length limit from the definition', async () => {
    serve({}, {
      ...DEFINITIONS,
      'announcement.text': { type: 'text', default: '', maxLength: 120 },
      'auth.identifierLabel': { type: 'text', default: '', maxLength: 12 },
      'apps.openUrlDefault': { type: 'text', default: '', maxLength: 300 },
    });
    await renderForm();
    expect(await screen.findByPlaceholderText(/saturday 12\.09|sobota 12\.09/i)).toHaveAttribute('maxLength', '120');
    await openTab('accounts');
    expect(screen.getByRole('textbox', { name: /login field label|etykieta/i })).toHaveAttribute('maxLength', '12');
    await openTab('interface');
    expect(screen.getByRole('textbox', { name: /open url/i })).toHaveAttribute('maxLength', '300');
  });

  it('without server definitions text limits fall back to registry values', async () => {
    serve({}, {});
    await renderForm();
    expect(await screen.findByPlaceholderText(/saturday 12\.09|sobota 12\.09/i)).toHaveAttribute('maxLength', '500');
    await openTab('accounts');
    expect(screen.getByRole('textbox', { name: /login field label|etykieta/i })).toHaveAttribute('maxLength', '40');
    await openTab('interface');
    expect(screen.getByRole('textbox', { name: /open url/i })).toHaveAttribute('maxLength', '2048');
  });

  it('the length limit truncates the typed label text', async () => {
    await renderForm();
    await openTab('accounts');
    const field = screen.getByRole('textbox', { name: /login field label|etykieta/i });
    await userEvent.type(field, 'x'.repeat(45));
    expect((field as HTMLInputElement).value).toHaveLength(40);
  });
});

describe('Farm settings - without permission', () => {
  it.each([
    ['tester', TESTER],
    ['team-lead', { ...TESTER, id: 'lead-1', role: 'team-lead' }],
    ['viewer', { ...TESTER, id: 'viewer-1', role: 'viewer' }],
  ])('%s sees every field in every section, but disabled', async (_role, user) => {
    currentUser = user;
    serve({ 'artifacts.actions.enabled': true });
    await renderForm();
    await screen.findByRole('button', { name: TABS.announcement });

    for (const tab of Object.keys(TABS) as TabId[]) {
      await openTab(tab);
      const card = screen.getByText(/^(only an administrator can change these\.|zmieniać może je wyłącznie administrator\.)$/i).parentElement!;
      const fields = card.querySelectorAll('input, textarea, select');
      expect(fields.length, tab).toBeGreaterThan(0);
      fields.forEach((f) => expect(f, `${tab}: ${f.outerHTML.slice(0, 80)}`).toBeDisabled());
    }
    expect(screen.queryByRole('button', { name: SAVE })).not.toBeInTheDocument();
    expect(api.update).not.toHaveBeenCalled();
  });

  it('an admin has the fields enabled', async () => {
    await renderForm();
    await screen.findByRole('button', { name: SAVE });
    for (const tab of ['announcement', 'accounts', 'cleanup', 'interface'] as TabId[]) {
      await openTab(tab);
      panel().querySelectorAll('input, textarea, select').forEach((f) => expect(f, tab).toBeEnabled());
    }
  });
});

describe('Farm settings - server refusal', () => {
  it('shows the validation error and keeps the unsaved change', async () => {
    api.update.mockRejectedValue(
      new ApiError(400, 'Invalid settings', {
        error: 'Nieprawidłowe ustawienia',
        code: 'invalid_settings',
        problems: ['artifacts.retentionDays: minimum to 1'],
      })
    );
    await renderForm();
    await openTab('artifacts');
    await replaceNumber(screen.getByDisplayValue('14'), '0');
    await userEvent.click(screen.getByRole('button', { name: SAVE }));

    // Names the field the server rejected, not just "invalid".
    expect(await screen.findByText('Invalid settings: Keep artifacts for')).toBeInTheDocument();
    expect(screen.queryByText(/settings saved|zapisano/i)).not.toBeInTheDocument();
    // The change is still there and still marked — nothing was saved.
    expect(screen.getByDisplayValue('0')).toBeInTheDocument();
    expect(within(tabButton('artifacts')).getByTitle(UNSAVED)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: SAVE })).toBeEnabled();
  });

  it('turns an error without content into a generic message', async () => {
    api.update.mockRejectedValue({});
    await renderForm();
    await userEvent.click(await screen.findByRole('checkbox', { name: /show an announcement|komunikat/i }));
    await userEvent.click(screen.getByRole('button', { name: SAVE }));
    expect(await screen.findByText(/could not save settings|nie udało się zapisać/i)).toBeInTheDocument();
  });

  it('a successful save after an error hides the error message', async () => {
    api.update.mockRejectedValueOnce(new ApiError(400, 'Invalid settings'));
    await renderForm();
    await userEvent.click(await screen.findByRole('checkbox', { name: /show an announcement|komunikat/i }));
    await userEvent.click(screen.getByRole('button', { name: SAVE }));
    expect(await screen.findByText('Invalid settings')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: SAVE }));
    expect(await screen.findByText(/settings saved|zapisano/i)).toBeInTheDocument();
    expect(screen.queryByText('Invalid settings')).not.toBeInTheDocument();
  });

  it('a failed settings load does not block the screen', async () => {
    api.get.mockRejectedValue(new Error('offline'));
    await renderForm();
    expect(await screen.findByRole('button', { name: SAVE })).toBeDisabled();
    expect(screen.queryByText(/loading|wczytywanie/i)).not.toBeInTheDocument();
  });
});
