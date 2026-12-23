import { describe, it, expect } from 'vitest';
import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { USER_ROLES, ROLE_PERMISSIONS } from '@mdf/shared';
import { renderScreen } from '../helpers/render.js';
import RolesReference from '../../src/components/admin/RolesReference.js';
import { en } from '../../src/lib/i18n/en.js';
import { pl } from '../../src/lib/i18n/pl.js';

/**
 * Role reference.
 *
 * The meaning of roles lived only in code, so an admin assigning a role had to
 * know it from memory — the real effect: a `viewer` account saw phones and bounced
 * off the first takeover attempt.
 *
 * The key property: the reference must derive from the same map the server checks.
 * A second, hand-written list would drift at the first permission change and lie
 * with full confidence.
 */
describe('Role reference', () => {
  it('lists every role that exists in the system', async () => {
    renderScreen(<RolesReference />);
    await userEvent.click(screen.getByRole('button'));

    for (const role of USER_ROLES) {
      expect(screen.getByText(role), `brak roli ${role}`).toBeInTheDocument();
    }
  });

  it('shows permissions in plain language, not as technical names', async () => {
    renderScreen(<RolesReference />);
    await userEvent.click(screen.getByRole('button'));

    // `device:control` stays in the tooltip, but the screen should show a sentence.
    expect(screen.getAllByText('takes over and controls').length).toBeGreaterThan(0);
    expect(screen.queryByText('device:control')).not.toBeInTheDocument();
  });

  it('says plainly what a viewer can NOT do', async () => {
    // This is the sentence that was missing: a role without control looks
    // full-fledged until someone tries to take a phone.
    renderScreen(<RolesReference />);
    await userEvent.click(screen.getByRole('button'));

    expect(screen.getByText(/CANNOT take over/i)).toBeInTheDocument();
  });

  it('is collapsed until someone opens it', () => {
    // The accounts screen is for managing accounts; a wall of text at the top
    // would get in the way of daily work.
    renderScreen(<RolesReference />);

    expect(screen.queryByText('tester')).not.toBeInTheDocument();
  });
});

/**
 * Guard against the description drifting from reality.
 *
 * A new permission added to the role map but left undescribed would show as a raw
 * key — i.e. the reference would start speaking technical jargon exactly where it
 * was meant to explain.
 */
describe('Permission descriptions', () => {
  const all = new Set(Object.values(ROLE_PERMISSIONS).flat());

  it.each([...all])('permission %s has a description in both languages', (permission) => {
    const key = `perm.${permission}` as keyof typeof en;

    expect(en[key], `brak opisu EN dla ${permission}`).toBeTruthy();
    expect(pl[key], `brak opisu PL dla ${permission}`).toBeTruthy();
  });

  it.each([...USER_ROLES])('role %s has a description in both languages', (role) => {
    const key = `role.${role}.description` as keyof typeof en;

    expect(en[key], `brak opisu EN dla roli ${role}`).toBeTruthy();
    expect(pl[key], `brak opisu PL dla roli ${role}`).toBeTruthy();
  });
});
