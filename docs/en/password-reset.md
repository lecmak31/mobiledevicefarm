# Password reset

**English** · [Polski](../pl/password-reset.md)

The farm offers two ways to regain access when someone forgets their password.
Both end the same way: with a one-time **reset code** that the user enters on the
login screen in the "Forgot your password?" section and sets a new password there.

## Two ways to get a code

1. **A code from an administrator (always available).** In the accounts panel the
   administrator picks "Generate reset code", copies it, and passes it out of band
   (phone, messenger). This path works without any mail configuration.
2. **A code by email (self-service).** If the farm has mail configured, a
   "Send code by email" field appears on the login screen. The user enters an
   address, and the code arrives in their mailbox. The address is the same one
   people use to log in to the farm — so there's nothing extra to remember.

Mail is disabled by default. Until you enable it, only the first path works, and
the "Send code by email" field is not shown.

## Code properties

- **one-time** — it's deleted after use; it won't be accepted a second time,
- **short-lived** — valid for 60 minutes from issuance,
- earlier, unused codes for this account are deleted when a new one is issued,
- in the database we keep only its hash (SHA-256), never the value itself,
- a reset bumps the *password epoch*, so all existing sessions for the account
  (JWT tokens) stop working immediately.

## Resistance to account-existence probing

Both `POST /auth/forgot-password` and `POST /auth/reset-password` return **the same
message** regardless of whether the account exists. Sending mail to an unknown
address ends with the same "if the account exists, we've sent a code" as sending
to an address with an account — the endpoint is not an oracle for "does this email
have an account". Both endpoints have a tight rate limit (like login).

## Mail configuration

A typical internal relay with no authentication and no TLS. The email feature
turns on when **SMTP_HOST** and **SMTP_FROM** are set:

```
SMTP_HOST=smtp.example.internal
SMTP_PORT=25
SMTP_USE_TLS=false
SMTP_FROM=MobileDeviceFarm_Reporter@example.com
# SMTP_USER / SMTP_PASSWORD empty — the relay requires no login
```

| Key             | Default   | Meaning |
|-----------------|-----------|---------|
| `SMTP_HOST`     | *(empty)* | Relay address. Empty = mail disabled. |
| `SMTP_PORT`     | `25`      | Relay port. |
| `SMTP_FROM`     | *(empty)* | Sender address. Empty = mail disabled. |
| `SMTP_USE_TLS`  | `false`   | `true` = connect over TLS immediately. The relay sits on plain 25. |
| `SMTP_USER`     | *(empty)* | Relay login. Empty = no authentication. |
| `SMTP_PASSWORD` | *(empty)* | Relay password. |

Sending is handled by `packages/server/src/services/mailer.ts` — a minimal,
dependency-free SMTP client aimed exactly at this relay. We deliberately do **not**
do STARTTLS; with `SMTP_USE_TLS=true` it connects directly over TLS.
