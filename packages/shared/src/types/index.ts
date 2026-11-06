import type {
  UserRole,
  DeviceStatus,
  SessionStatus,
  UsageType,
  AuthProvider,
} from '../constants.js';

export interface User {
  id: string;
  email: string;
  name: string;
  authProvider: AuthProvider;
  role: UserRole;
  teamId: string | null;
  isActive: boolean;
  lastLoginAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface Team {
  id: string;
  name: string;
  description: string | null;
  createdAt: Date;
}

export interface Device {
  id: string;
  serial: string;
  platform: 'android' | 'ios';
  model: string | null;
  manufacturer: string | null;
  marketName: string | null;
  sdkVersion: string | null;
  osVersion: string | null;
  abi: string | null;
  displayWidth: number | null;
  displayHeight: number | null;
  status: DeviceStatus;
  providerId: string | null;
  streamUrl: string | null;
  poolId: string | null;
  tags: string[];
  metadata: Record<string, unknown>;
  lastHeartbeat: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface DeviceSession {
  id: string;
  deviceId: string;
  userId: string;
  status: SessionStatus;
  usageType: UsageType | null;
  startedAt: Date;
  endedAt: Date | null;
  durationSecs: number | null;
  metadata: Record<string, unknown>;
}

export interface AuditLog {
  id: number;
  timestamp: Date;
  userId: string | null;
  userEmail: string | null;
  action: string;
  resourceType: string | null;
  resourceId: string | null;
  details: Record<string, unknown>;
  ipAddress: string | null;
  userAgent: string | null;
}

export interface AccessToken {
  id: string;
  userId: string;
  title: string;
  lastUsedAt: Date | null;
  expiresAt: Date | null;
  createdAt: Date;
}

export interface TouchAction {
  type: 'down' | 'up' | 'move';
  x: number;
  y: number;
  pointerId?: number;
}

export interface KeyAction {
  type: 'down' | 'up';
  keyCode: number;
  metaState?: number;
}

export interface HealthStatus {
  status: 'ok' | 'degraded' | 'error';
  version: string;
  uptime: number;
  checks: {
    database: 'ok' | 'error';
    redis: 'ok' | 'error';
  };
}
