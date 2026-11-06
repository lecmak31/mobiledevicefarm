import { db } from '../db/client.js';
import { auditLogs } from '../db/schema.js';

export interface AuditEntry {
  userId?: string;
  userEmail?: string;
  action: string;
  resourceType?: string;
  resourceId?: string;
  details?: Record<string, unknown>;
  ipAddress?: string;
  userAgent?: string;
}

export async function writeAuditLog(entry: AuditEntry): Promise<void> {
  await db.insert(auditLogs).values({
    userId: entry.userId,
    userEmail: entry.userEmail,
    action: entry.action,
    resourceType: entry.resourceType,
    resourceId: entry.resourceId,
    details: entry.details ?? {},
    ipAddress: entry.ipAddress,
    userAgent: entry.userAgent,
  });
}
