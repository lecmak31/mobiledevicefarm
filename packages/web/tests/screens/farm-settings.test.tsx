import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { renderScreen, ADMIN, TESTER } from '../helpers/render.js';

const saveMock = vi.fn();
let settingsCtx = {
  'artifacts.logcat.enabled': true,
  'artifacts.retentionDays': 14,
  'recording.maxMinutes': 3,
  'nav.hidden': [] as string[],
};
let currentUser: typeof ADMIN | typeof TESTER = ADMIN;

vi.mock('../../src/lib/auth-context.js', () => ({
  useAuth: () => ({ user: currentUser }),
}));

vi.mock('../../src/lib/settings-context.js', () => ({
  useSettings: () => ({
    settings: settingsCtx,
    definitions: {
      'artifacts.retentionDays': { type: 'number', min: 1, max: 365, default: 14 },
      'recording.maxMinutes': { type: 'number', min: 1, max: 30, default: 3 },
    },
    loading: false,
    save: saveMock,
  }),
}));

const { default: FarmSettings } = await import('../../src/pages/FarmSettings.js');

/**
 * Farm settings.
 *
 * These toggles affect the whole farm, so the screen has two properties worth
 * guarding: saving goes through an explicit button, and someone without permission
 * sees the configuration but can't touch it.
 */
/**
 * There are now so many settings that they don't fit on one screen — hence tabs.
 * So each test first navigates to where the thing it checks lives.
 */
async function openTab(name: RegExp) {
  await userEvent.click(await screen.findByRole('button', { name: name }));
}

const ARTIFACTS = /^(artefakty|artifacts)$/i;
const INTERFACE = /^(interfejs|interface)$/i;

describe('Farm settings screen', () => {
  beforeEach(() => {
    saveMock.mockReset().mockResolvedValue(undefined);
    currentUser = ADMIN;
    settingsCtx = {
      'artifacts.logcat.enabled': true,
      'artifacts.retentionDays': 14,
      'recording.maxMinutes': 3,
      'nav.hidden': [],
    };
  });

  it('shows current values', async () => {
    renderScreen(<FarmSettings />);
    await openTab(ARTIFACTS);
    expect(await screen.findByDisplayValue('14')).toBeInTheDocument();
    expect(screen.getByDisplayValue('3')).toBeInTheDocument();
  });

  it('does not save until something has changed', async () => {
    // An enabled button with no changes invites an accidental save of the whole
    // farm's settings.
    renderScreen(<FarmSettings />);
    const saveButton = await screen.findByRole('button', { name: /zapisz|save/i });
    expect(saveButton).toBeDisabled();
  });

  it('saves only after clicking', async () => {
    renderScreen(<FarmSettings />);
    await openTab(ARTIFACTS);
    const toggle = await screen.findByRole('checkbox', { name: /logcat/i });

    await userEvent.click(toggle);
    expect(saveMock).not.toHaveBeenCalled();

    await userEvent.click(screen.getByRole('button', { name: /zapisz|save/i }));
    await waitFor(() => expect(saveMock).toHaveBeenCalledTimes(1));
    expect(saveMock.mock.calls[0][0]['artifacts.logcat.enabled']).toBe(false);
  });

  it('disables fields for a person without permission, but does not hide them', async () => {
    // Better to show how the farm is configured than to leave someone guessing why
    // there are no logs from their session.
    currentUser = TESTER;
    renderScreen(<FarmSettings />);
    await openTab(ARTIFACTS);

    expect(await screen.findByDisplayValue('14')).toBeDisabled();
    expect(screen.queryByRole('button', { name: /zapisz|save/i })).not.toBeInTheDocument();
  });

  it('shows tabs that can be hidden and unchecks hidden ones', async () => {
    settingsCtx['nav.hidden'] = ['/artifacts'];
    renderScreen(<FarmSettings />);
    await openTab(INTERFACE);

    // Query fields within the tabs group, not all on the page: otherwise every new
    // toggle in settings breaks this count.
    const group = await screen.findByRole('group', { name: /tab|zakładk/i });
    const fields = within(group).getAllByRole('checkbox');
    const unchecked = fields.filter((p) => !(p as HTMLInputElement).checked);
    expect(unchecked.length).toBe(1);
  });

  it('removes a tab from the hidden list after checking it', async () => {
    settingsCtx['nav.hidden'] = ['/artifacts'];
    renderScreen(<FarmSettings />);
    await openTab(INTERFACE);

    // Same as above: search within the tabs group, not the whole page — otherwise
    // any new toggle in settings grabs the click.
    const group = await screen.findByRole('group', { name: /tab|zakładk/i });
    const fields = within(group).getAllByRole('checkbox');
    const hidden = fields.find((p) => !(p as HTMLInputElement).checked)!;
    await userEvent.click(hidden);
    await userEvent.click(screen.getByRole('button', { name: /zapisz|save/i }));

    await waitFor(() => expect(saveMock).toHaveBeenCalled());
    expect(saveMock.mock.calls[0][0]['nav.hidden']).toEqual([]);
  });

  it('switching tabs does not lose unsaved changes', async () => {
    // There's one save shared by all sections. If a change were lost when switching
    // tabs, the user would only find out after saving — i.e. when it's already too late.
    renderScreen(<FarmSettings />);
    await openTab(ARTIFACTS);
    await userEvent.click(await screen.findByRole('checkbox', { name: /logcat/i }));

    await openTab(INTERFACE);
    await openTab(ARTIFACTS);
    expect(await screen.findByRole('checkbox', { name: /logcat/i })).not.toBeChecked();

    await userEvent.click(screen.getByRole('button', { name: /zapisz|save/i }));
    await waitFor(() => expect(saveMock).toHaveBeenCalled());
    expect(saveMock.mock.calls[0][0]['artifacts.logcat.enabled']).toBe(false);
  });

  it('says which tab holds an unsaved change', async () => {
    renderScreen(<FarmSettings />);
    await openTab(ARTIFACTS);
    await userEvent.click(await screen.findByRole('checkbox', { name: /logcat/i }));

    const tag = await screen.findByTitle(/unsaved changes|niezapisane zmiany/i);
    expect(tag).toBeInTheDocument();
    // The dot sits by the tab where a value was changed.
    expect(tag.closest('button')).toHaveTextContent(/artefakty|artifacts/i);
  });

  it('the package list accepts Enter - each package on its own line', async () => {
    // Regression: onChange with `.filter(Boolean)` ate the empty line created by
    // Enter, so you couldn't type a second package on a new line.
    renderScreen(<FarmSettings />);
    await openTab(/^(sprzątanie|cleanup)$/i);
    const field = await screen.findByPlaceholderText(/com\.firma\.apka/);

    await userEvent.type(field, 'com.a{Enter}com.b');
    expect(field).toHaveValue('com.a\ncom.b'); // Enter preserved, lines kept separate

    await userEvent.click(screen.getByRole('button', { name: /zapisz|save/i }));
    await waitFor(() => expect(saveMock).toHaveBeenCalled());
    // Saving cleans the list: no empty/whitespace lines.
    expect(saveMock.mock.calls[0][0]['cleanup.keepInstalled']).toEqual(['com.a', 'com.b']);
  });

  it('undoing a change clears the marker', async () => {
    renderScreen(<FarmSettings />);
    await openTab(ARTIFACTS);
    const toggle = await screen.findByRole('checkbox', { name: /logcat/i });
    await userEvent.click(toggle);
    await userEvent.click(toggle);

    expect(
      screen.queryByTitle(/unsaved changes|niezapisane zmiany/i)
    ).not.toBeInTheDocument();
  });
});
