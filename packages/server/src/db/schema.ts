import { sql } from 'drizzle-orm';
import {
  pgTable,
  uuid,
  varchar,
  text,
  boolean,
  timestamp,
  jsonb,
  integer,
  real,
  bigserial,
  inet,
  index,
  uniqueIndex,
} from 'drizzle-orm/pg-core';

export const teams = pgTable('teams', {
  id: uuid('id').defaultRandom().primaryKey(),
  name: varchar('name', { length: 255 }).notNull().unique(),
  description: text('description'),
  createdAt: timestamp('created_at', { withTimezone: true })
    .defaultNow()
    .notNull(),
});

export const users = pgTable('users', {
  id: uuid('id').defaultRandom().primaryKey(),
  email: varchar('email', { length: 255 }).notNull().unique(),
  /**
   * The name is a login credential on par with the email, so it must be unique.
   * Enforced in the DB, not just in code: two concurrent writes would both pass
   * an "is it free?" check and create two accounts with the same name.
   */
  name: varchar('name', { length: 255 }).notNull().unique(),
  passwordHash: varchar('password_hash', { length: 255 }),
  authProvider: varchar('auth_provider', { length: 50 })
    .notNull()
    .default('local'),
  role: varchar('role', { length: 50 }).notNull().default('tester'),
  teamId: uuid('team_id').references(() => teams.id),
  isActive: boolean('is_active').default(true).notNull(),
  /**
   * Blocks API use until the password is changed. Set for the account created
   * automatically on first start — anyone who has seen the .env file knows its
   * configured password.
   */
  mustChangePassword: boolean('must_change_password').default(false).notNull(),
  /**
   * Timestamp of the last password change — the session "epoch". JWTs carry a
   * copy of it (claim `pca`); a token older than this timestamp is rejected, so
   * a password change/reset instantly invalidates already-issued sessions
   * (JWTs are stateless).
   */
  passwordChangedAt: timestamp('password_changed_at', { withTimezone: true })
    .defaultNow()
    .notNull(),
  /**
   * When the account was deleted by an administrator.
   *
   * Deletion doesn't remove the row, because device sessions, bookings and the
   * event log all reference the user — dropping it with them would erase the
   * answer to "who held this phone last week". Instead the email and name are
   * freed (the person can sign up again), the password and keys are cleared,
   * and the row stops appearing in lists.
   */
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
  lastLoginAt: timestamp('last_login_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true })
    .defaultNow()
    .notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true })
    .defaultNow()
    .notNull(),
});

export const devicePools = pgTable('device_pools', {
  id: uuid('id').defaultRandom().primaryKey(),
  name: varchar('name', { length: 255 }).notNull(),
  description: text('description'),
  teamId: uuid('team_id').references(() => teams.id),
  createdAt: timestamp('created_at', { withTimezone: true })
    .defaultNow()
    .notNull(),
});

export const devices = pgTable('devices', {
  id: uuid('id').defaultRandom().primaryKey(),
  serial: varchar('serial', { length: 255 }).notNull().unique(),
  platform: varchar('platform', { length: 10 }).notNull().default('android'),
  model: varchar('model', { length: 255 }),
  manufacturer: varchar('manufacturer', { length: 255 }),
  marketName: varchar('market_name', { length: 255 }),
  sdkVersion: varchar('sdk_version', { length: 10 }),
  osVersion: varchar('os_version', { length: 20 }),
  abi: varchar('abi', { length: 50 }),
  displayWidth: integer('display_width'),
  displayHeight: integer('display_height'),
  /**
   * Device form factor: `phone` or `tablet` (`null` = not yet known).
   *
   * Derived by the provider from `ro.build.characteristics` and the smallest
   * screen width in dp (≥ 600 dp = tablet, per Android's definition) — because
   * pixel resolution alone, without density, can't tell a dense phone from a
   * sparser tablet. The list and dashboard show at a glance what you're testing
   * on: a tablet layout is a different case than a phone.
   */
  formFactor: varchar('form_factor', { length: 20 }),
  status: varchar('status', { length: 50 }).notNull().default('offline'),
  providerId: varchar('provider_id', { length: 255 }),
  streamUrl: varchar('stream_url', { length: 500 }),
  poolId: uuid('pool_id').references(() => devicePools.id),
  tags: jsonb('tags').$type<string[]>().default([]),
  metadata: jsonb('metadata').$type<Record<string, unknown>>().default({}),
  /**
   * Device health, refreshed from the provider heartbeat (every ~60s). Separate
   * columns rather than jsonb, because these values get filtered and sorted on —
   * "show devices below 20% battery" is a query the farm runs daily.
   */
  batteryLevel: integer('battery_level'),
  batteryPowered: boolean('battery_powered'),
  batteryTemperature: real('battery_temperature'),
  storageUsedPercent: integer('storage_used_percent'),
  /**
   * SIM cards the phone sees.
   *
   * The device list lacked an answer to the question asked on every SMS-login
   * test: "is there a card in this phone?". We keep the provider's shape (slots,
   * operator, physical/eSIM), because the slot count varies by model and jsonb
   * saves us inventing columns up front.
   *
   * Deliberately no phone number or ICCID — the farm has no reason to know them.
   */
  sim: jsonb('sim').$type<{
    slots: Array<{
      slot: number;
      present: boolean;
      state: string;
      operator: string | null;
      type: 'physical' | 'esim' | 'unknown';
    }>;
    hasCard: boolean;
  } | null>(),
  healthUpdatedAt: timestamp('health_updated_at', { withTimezone: true }),
  lastHeartbeat: timestamp('last_heartbeat', { withTimezone: true }),
  /**
   * Version of the provider handling this device.
   *
   * Kept on the device, since there's no provider entity in the DB and every
   * phone knows who handles it anyway. Used to detect version skew: a server
   * past an update and a provider from before it can run "almost right", which
   * is worse than an outright failure.
   */
  providerVersion: varchar('provider_version', { length: 100 }),
  /**
   * Last known adb connection state: `device`, `offline`, `unauthorized`.
   *
   * Without it, a phone waiting for a debugging-authorization prompt looked
   * identical to one with an unplugged cable — two different actions: tap the
   * screen vs. walk over to the rack.
   */
  connectionState: varchar('connection_state', { length: 30 }),
  /**
   * Retirement from the farm — phone unplugged for good.
   *
   * `null` means "active". Done softly, not by deleting the row: history
   * (sessions, log, artifacts) references `device_id` and must outlive the
   * hardware. "Offline" is automatic and temporary (recovers on its own once
   * replugged); retirement is a deliberate decision by the keeper — and if the
   * phone does come back on the bus, the subscriber clears this marker and the
   * device revives.
   */
  retiredAt: timestamp('retired_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true })
    .defaultNow()
    .notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true })
    .defaultNow()
    .notNull(),
});

export const deviceSessions = pgTable('device_sessions', {
  id: uuid('id').defaultRandom().primaryKey(),
  deviceId: uuid('device_id')
    .references(() => devices.id)
    .notNull(),
  userId: uuid('user_id')
    .references(() => users.id)
    .notNull(),
  status: varchar('status', { length: 50 }).notNull().default('active'),
  usageType: varchar('usage_type', { length: 50 }),
  startedAt: timestamp('started_at', { withTimezone: true })
    .defaultNow()
    .notNull(),
  endedAt: timestamp('ended_at', { withTimezone: true }),
  /**
   * Last trace of work: an action on the device, a tap in the preview, or
   * traffic over the ADB bridge.
   *
   * The idle timeout used to count from `startedAt`, so a forty-minute
   * debugging run got cut off halfway through even though someone was working
   * the whole time. A session should expire when nobody is using it — not
   * simply from age.
   */
  lastActivityAt: timestamp('last_activity_at', { withTimezone: true })
    .defaultNow()
    .notNull(),
  durationSecs: integer('duration_secs'),
  metadata: jsonb('metadata').$type<Record<string, unknown>>().default({}),
}, (table) => [
  /**
   * A device has at most one active session.
   *
   * An "is someone already holding it?" check in application code isn't enough:
   * two concurrent requests both see no session and both create one. This
   * happened daily, because React strict mode mounts the screen twice — the DB
   * ended up with two sessions sharing the same start second, then a release
   * ended one and the other click got "no such session".
   *
   * A DB-level constraint is the only one that can't be raced.
   */
  uniqueIndex('device_sessions_one_active_per_device')
    .on(table.deviceId)
    .where(sql`${table.status} = 'active'`),
]);

export const deviceQueue = pgTable('device_queue', {
  id: uuid('id').defaultRandom().primaryKey(),
  userId: uuid('user_id')
    .references(() => users.id)
    .notNull(),
  deviceFilter: jsonb('device_filter')
    .$type<Record<string, unknown>>()
    .notNull(),
  priority: integer('priority').notNull().default(5),
  status: varchar('status', { length: 50 }).notNull().default('waiting'),
  createdAt: timestamp('created_at', { withTimezone: true })
    .defaultNow()
    .notNull(),
  matchedAt: timestamp('matched_at', { withTimezone: true }),
  expiresAt: timestamp('expires_at', { withTimezone: true }),
  deviceId: uuid('device_id').references(() => devices.id),
});

/**
 * Open and closed alerts about farm health.
 *
 * We'd been collecting phone health for ages — battery, temperature, storage
 * usage — and nobody looked at it. With thirty phones, "which one is broken?"
 * has to raise itself, not wait for someone to scan the list.
 *
 * An alert closes itself once its cause is gone: a drained phone plugged into
 * a charger shouldn't leave a trace for someone to dismiss by hand.
 */
export const deviceAlerts = pgTable('device_alerts', {
  id: uuid('id').defaultRandom().primaryKey(),
  deviceId: uuid('device_id')
    .references(() => devices.id)
    .notNull(),
  /** offline | battery_low | overheating | session_stuck */
  kind: varchar('kind', { length: 40 }).notNull(),
  severity: varchar('severity', { length: 20 }).notNull().default('warning'),
  message: text('message').notNull(),
  details: jsonb('details').$type<Record<string, unknown>>().default({}),
  openedAt: timestamp('opened_at', { withTimezone: true }).defaultNow().notNull(),
  closedAt: timestamp('closed_at', { withTimezone: true }),
}, (table) => [
  /**
   * One open alert of a given kind per device.
   *
   * Without it, a check running every minute would produce sixty entries an
   * hour about the same drained phone — noise that teaches people to ignore
   * alerts.
   */
  uniqueIndex('device_alerts_one_open_per_kind')
    .on(table.deviceId, table.kind)
    .where(sql`closed_at is null`),
]);

export const auditLogs = pgTable('audit_logs', {
  id: bigserial('id', { mode: 'number' }).primaryKey(),
  timestamp: timestamp('timestamp', { withTimezone: true })
    .defaultNow()
    .notNull(),
  userId: uuid('user_id').references(() => users.id),
  userEmail: varchar('user_email', { length: 255 }),
  action: varchar('action', { length: 100 }).notNull(),
  resourceType: varchar('resource_type', { length: 50 }),
  resourceId: varchar('resource_id', { length: 255 }),
  details: jsonb('details').$type<Record<string, unknown>>().default({}),
  ipAddress: inet('ip_address'),
  userAgent: text('user_agent'),
}, (table) => [
  // The log grows faster than anything else in the DB, and the view filters by
  // date range, device and event kind. Without indexes each of those filters is
  // a full table scan — the indexes keep them fast despite the growth.
  index('audit_logs_timestamp_idx').on(table.timestamp),
  index('audit_logs_resource_id_idx').on(table.resourceId),
  index('audit_logs_action_idx').on(table.action),
]);

/**
 * Session feedback — a rating and comment left when releasing a device.
 *
 * This is PRODUCT feedback (what to improve in future versions), separate from
 * `audit_logs` (the security trail). Context (session, device, person) is
 * filled in automatically so a reviewer can spot patterns without asking the
 * user for anything beyond the rating. `status` lets an entry be marked as
 * reviewed, so it's clear what has already been taken into account.
 */
export const sessionFeedback = pgTable('session_feedback', {
  id: bigserial('id', { mode: 'number' }).primaryKey(),
  createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
  sessionId: uuid('session_id').references(() => deviceSessions.id),
  deviceSerial: varchar('device_serial', { length: 255 }),
  userId: uuid('user_id').references(() => users.id),
  userEmail: varchar('user_email', { length: 255 }),
  /** 1–5; `null` means "no rating, comment only". */
  rating: integer('rating'),
  comment: text('comment'),
  /** `new` or `reviewed` — to mark what has already been reviewed. */
  status: varchar('status', { length: 20 }).notNull().default('new'),
  reviewedBy: uuid('reviewed_by').references(() => users.id),
  reviewedAt: timestamp('reviewed_at', { withTimezone: true }),
}, (table) => [
  index('session_feedback_created_idx').on(table.createdAt),
  index('session_feedback_status_idx').on(table.status),
]);

export const accessTokens = pgTable('access_tokens', {
  id: uuid('id').defaultRandom().primaryKey(),
  userId: uuid('user_id')
    .references(() => users.id)
    .notNull(),
  title: varchar('title', { length: 255 }).notNull(),
  tokenHash: varchar('token_hash', { length: 255 }).notNull(),
  lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
  expiresAt: timestamp('expires_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true })
    .defaultNow()
    .notNull(),
});

/**
 * One-time password-reset codes — no email: an admin generates a code, hands it
 * over out of band (chat/in person), and the user enters it at login and sets a
 * new password. We store ONLY the hash (as with API tokens); single-use
 * (`usedAt`) and short-lived (`expiresAt`).
 */
export const passwordResetTokens = pgTable('password_reset_tokens', {
  id: uuid('id').defaultRandom().primaryKey(),
  userId: uuid('user_id')
    .references(() => users.id)
    .notNull(),
  tokenHash: varchar('token_hash', { length: 255 }).notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  usedAt: timestamp('used_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true })
    .defaultNow()
    .notNull(),
});

export const adbKeys = pgTable('adb_keys', {
  id: uuid('id').defaultRandom().primaryKey(),
  userId: uuid('user_id')
    .references(() => users.id)
    .notNull(),
  title: varchar('title', { length: 255 }),
  fingerprint: varchar('fingerprint', { length: 255 }).notNull().unique(),
  publicKey: text('public_key').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true })
    .defaultNow()
    .notNull(),
});

/**
 * Device bookings.
 *
 * Without them the farm runs first-come-first-served, which across many teams
 * means a planned test session can't be guaranteed — someone grabs the phone
 * five minutes earlier and the whole schedule falls apart.
 *
 * A booking isn't just a calendar entry: when its time comes, the scheduler
 * takes the device away from whoever is holding it ad hoc.
 */
/**
 * A recurring booking series.
 *
 * Occurrences are materialized as plain rows in device_bookings — so collision
 * detection, the scheduler, the calendar and the list all work unchanged. A
 * rule computed on the fly would require rewriting every one of them.
 *
 * The series keeps the rule so we can show the user where their bookings came
 * from and cancel all future ones in a single move.
 */
export const bookingSeries = pgTable('booking_series', {
  id: uuid('id').defaultRandom().primaryKey(),
  deviceId: uuid('device_id')
    .references(() => devices.id)
    .notNull(),
  userId: uuid('user_id')
    .references(() => users.id)
    .notNull(),
  /** daily | weekdays | weekly */
  pattern: varchar('pattern', { length: 20 }).notNull(),
  /** First occurrence — sets the time of day and duration for the whole series. */
  startsAt: timestamp('starts_at', { withTimezone: true }).notNull(),
  endsAt: timestamp('ends_at', { withTimezone: true }).notNull(),
  /** Day after which the series ends. */
  until: timestamp('until', { withTimezone: true }).notNull(),
  note: text('note'),
  createdAt: timestamp('created_at', { withTimezone: true })
    .defaultNow()
    .notNull(),
});

export const deviceBookings = pgTable('device_bookings', {
  id: uuid('id').defaultRandom().primaryKey(),
  deviceId: uuid('device_id')
    .references(() => devices.id)
    .notNull(),
  userId: uuid('user_id')
    .references(() => users.id)
    .notNull(),
  startsAt: timestamp('starts_at', { withTimezone: true }).notNull(),
  endsAt: timestamp('ends_at', { withTimezone: true }).notNull(),
  /** scheduled → active → completed, or cancelled at any point. */
  status: varchar('status', { length: 50 }).notNull().default('scheduled'),
  /** Set for occurrences of a recurring series; empty for a one-off booking. */
  seriesId: uuid('series_id').references(() => bookingSeries.id),
  note: text('note'),
  createdAt: timestamp('created_at', { withTimezone: true })
    .defaultNow()
    .notNull(),
});

/**
 * Global farm settings, editable from the UI by an administrator.
 *
 * Key-value rather than columns, because settings come and go faster than it's
 * worth migrating the schema for. Typing and defaults live in code
 * (services/settings.service.ts), and only what someone deliberately changed
 * lands here — a missing row means "default value", not "empty".
 */
export const appSettings = pgTable('app_settings', {
  key: varchar('key', { length: 100 }).primaryKey(),
  value: jsonb('value').notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true })
    .defaultNow()
    .notNull(),
  updatedBy: uuid('updated_by').references(() => users.id),
});

/**
 * Logcat collected during a session.
 *
 * The file stays on the provider that collected it — the server keeps only a
 * pointer. Same pattern as the rest of device operations: the server decides,
 * the provider executes and stores. This avoids piping megabytes through the
 * server or standing up separate storage before we know artifacts are used.
 */
export const sessionArtifacts = pgTable('session_artifacts', {
  id: uuid('id').defaultRandom().primaryKey(),
  sessionId: uuid('session_id')
    .references(() => deviceSessions.id)
    .notNull(),
  deviceId: uuid('device_id')
    .references(() => devices.id)
    .notNull(),
  /** logcat — the only kind for now; video will arrive the same way. */
  kind: varchar('kind', { length: 20 }).notNull(),
  /** Provider that stores the file — without it we don't know whom to ask. */
  providerId: varchar('provider_id', { length: 255 }).notNull(),
  sizeBytes: integer('size_bytes').notNull(),
  /** Logcat line count; for an empty set it saves opening the file. */
  lineCount: integer('line_count'),
  createdAt: timestamp('created_at', { withTimezone: true })
    .defaultNow()
    .notNull(),
});
