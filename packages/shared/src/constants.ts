export const APP_NAME = 'MobileDeviceFarm';

export const USER_ROLES = [
  'super-admin',
  'admin',
  'team-lead',
  'tester',
  'ci-bot',
  'viewer',
] as const;

export type UserRole = (typeof USER_ROLES)[number];

export const DEVICE_STATUSES = [
  'online',
  'offline',
  'busy',
  'unauthorized',
  'preparing',
] as const;

export type DeviceStatus = (typeof DEVICE_STATUSES)[number];

export const SESSION_STATUSES = [
  'active',
  'ended',
  'timed_out',
  'error',
] as const;

export type SessionStatus = (typeof SESSION_STATUSES)[number];

export const USAGE_TYPES = ['manual', 'ci', 'automation'] as const;

export type UsageType = (typeof USAGE_TYPES)[number];

export const AUTH_PROVIDERS = ['local', 'ldap', 'oauth2'] as const;

export type AuthProvider = (typeof AUTH_PROVIDERS)[number];

export const ROLE_PERMISSIONS: Record<UserRole, string[]> = {
  'super-admin': ['*'],
  admin: [
    'device:view',
    'device:control',
    'device:install',
    'device:manage',
    'user:view',
    'user:manage',
    'team:view',
    'team:manage',
    'pool:view',
    'pool:manage',
    'audit:view',
    'analytics:view',
    // Global settings affect the whole farm, so we keep them with the admin role
    // rather than with managing individual resources.
    'settings:manage',
  ],
  'team-lead': [
    'device:view',
    'device:control',
    'device:install',
    'user:view',
    'analytics:view',
  ],
  tester: ['device:view', 'device:control', 'device:install'],
  'ci-bot': [
    'device:view',
    'device:control',
    'device:install',
    'queue:create',
  ],
  viewer: ['device:view'],
};

/**
 * Whether a role has a given permission.
 *
 * The same function serves the server for guarding routes and the UI for deciding
 * what to show at all. If each side computed this its own way, the screen would
 * sooner or later offer an action that ends in a denial — exactly how opening a
 * phone as the `viewer` role looked.
 */
export function roleHasPermission(role: UserRole, permission: string): boolean {
  const permissions = ROLE_PERMISSIONS[role];
  if (!permissions) return false;
  return permissions.includes('*') || permissions.includes(permission);
}

/**
 * Tabs an admin can hide in the farm settings.
 *
 * The list lives in the shared package because two sides guard it: the UI draws a
 * checkbox from it, and the server rejects saving a path that isn't in it.
 * Keeping it in one place means a new tab becomes hideable by adding one line.
 *
 * Devices and settings themselves aren't here: the former is the start page, and
 * hiding the latter would take away the admin's access to the very switch they
 * just used to hide it.
 */
export const HIDEABLE_NAV_PATHS = [
  '/dashboard',
  '/bookings',
  '/admin/users',
  '/admin/teams',
  '/admin/pools',
  '/settings/adb-keys',
  '/artifacts',
  '/settings/tokens',
  '/audit',
  '/feedback',
] as const;

export type HideableNavPath = (typeof HIDEABLE_NAV_PATHS)[number];
