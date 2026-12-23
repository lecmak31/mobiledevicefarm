# E2E scenarios

The tests run against a **live farm**: over the same HTTP the browser uses, and
with a real Chrome for the UI part. There are no mocks here - the point is to
check that permissions, visibility and the UI agree with each other in a real
run.

## Running

```bash
./ops/farm.sh start     # the farm must be running
pnpm e2e                # all scenarios
```

The scenarios do **not** use `ADMIN_EMAIL`/`ADMIN_PASSWORD` from `.env` (only the
`PORT`/`WEB_PORT` ports are read from that file). Each file creates its own
administrator `e2e-<run>-admin@example.com` directly in the database, with the
server's `registerUser` (like `packages/gui-tests`) and a random password, and
signs in with it through the real `POST /auth/login`. That administrator creates
the other accounts through `/auth/register`, also with random passwords. The
database is the one from `DATABASE_URL` in `.env` (read by the server module), so
the farm and the scenarios must point at the same one.

## What is checked

| file | question |
|---|---|
| `widocznosc.test.ts` | who sees which phones, and whether that scope holds beyond the device list (bookings, artifacts, alerts, analytics) |
| `uprawnienia.test.ts` | the "role × route" matrix, both ways: whether anyone reaches too far, and whether anyone can't do what their role is for |
| `interfejs.test.ts` | whether the screen shows exactly what the API allows - tabs, the list, dead ends |
| `przeniesienia.test.ts` | moving people between teams and phones between pools - a "visible where, hidden where" cross-check, and a phone taken away from someone working on it |
| `sciezki.test.ts` | whole journeys people take: creating an account → first sign-in → team → working with a phone → changes on the administrator's side |

## Test data

Everything has the `e2e-` prefix (teams, pools, accounts; account names carry a
random run id), and devices are `E2E-*`. The `e2e-gui-`/`E2E-GUI-` prefixes belong
to `packages/gui-tests` and cleanup leaves them alone. The harness refuses to
write the serials of the farm's real phones (`RZCW82JZ5EK`,
`00008150-001131CA1AE1401C`).
Test phones are fake rows in the database: checking visibility and permissions
doesn't need real hardware, and **real hardware doesn't take kindly to having its
session pulled away mid-work**. Cleanup runs before and after every file, so an
interrupted run doesn't block the next one. Accounts referenced by the audit log
(`audit_logs`) or by `app_settings.updated_by` can't be deleted (foreign key) -
they are **deactivated** (no password, with `deletedAt`, so they disappear from the
administrator's list), and the log entries stay as evidence.
