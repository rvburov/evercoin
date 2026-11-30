import type { Client } from "../context.js";
import type { Exec } from "../db/client.js";
import { auditLog } from "../db/schema.js";

export async function audit(
  db: Exec,
  client: Client,
  action: string,
  entry: { actorId?: number | null; targetUserId?: number | null; details?: Record<string, unknown> } = {},
) {
  await db.insert(auditLog).values({
    action,
    source: client.source,
    actorId: entry.actorId ?? null,
    targetUserId: entry.targetUserId ?? null,
    ip: client.ip,
    details: entry.details ?? {},
  });
}
