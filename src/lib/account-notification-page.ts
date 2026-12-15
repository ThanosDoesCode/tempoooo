import { z } from "zod";
import type { AccountNotification } from "./account-notification-model.ts";

export const NOTIFICATION_PAGE_SIZE = 20;
const MAX_PAGE_SIZE = 50;
const uuid = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
const timestamp = z
  .string()
  .datetime({ offset: true })
  .regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/)
  .refine((value) => !value.startsWith("0000") && Number.isFinite(Date.parse(value)));
const cursor = z.object({ version: z.literal(1), createdAt: timestamp, id: uuid }).strict();
export type NotificationCursor = z.infer<typeof cursor>;

export const notificationPageInput = z
  .object({
    expectedUserId: uuid,
    pageSize: z.number().int().min(1).max(MAX_PAGE_SIZE),
    cursor: cursor.nullable(),
  })
  .strict();

const item = z
  .object({
    id: uuid,
    recipient_user_id: uuid,
    actor_user_id: uuid,
    actor_username: z.string().nullable(),
    event_type: z.enum([
      "challenge_invitation_received",
      "challenge_invitation_accepted",
      "challenge_invitation_declined",
      "friend_request_received",
      "friend_request_accepted",
    ]),
    challenge_id: uuid.nullable(),
    invitation_id: uuid.nullable(),
    community_relationship_id: uuid.nullable(),
    community_request_id: uuid.nullable(),
    created_at: timestamp,
    read_at: timestamp.nullable(),
    invitation_expires_at: z.union([timestamp, z.literal("")]),
    invitation_pending: z.boolean(),
  })
  .strict();
const page = z
  .object({
    items: z.array(item).max(MAX_PAGE_SIZE),
    hasMore: z.boolean(),
    nextCursor: cursor.nullable(),
  })
  .strict();
export type NotificationPage = z.infer<typeof page>;

function micros(value: string) {
  const subMs = (/\.(\d{1,6})/.exec(value)?.[1] ?? "").padEnd(6, "0").slice(3);
  return BigInt(Date.parse(value)) * 1000n + BigInt(subMs);
}

function before(row: AccountNotification, anchor: NotificationCursor) {
  const time = micros(row.created_at);
  const boundary = micros(anchor.createdAt);
  return time < boundary || (time === boundary && row.id.toLowerCase() < anchor.id.toLowerCase());
}

export function parseNotificationPage(
  value: unknown,
  caller: string,
  size: number,
  anchor: NotificationCursor | null,
): NotificationPage {
  const result = page.parse(value);
  let previous = anchor;
  const ids = new Set<string>();
  for (const row of result.items) {
    if (
      row.recipient_user_id.toLowerCase() !== caller.toLowerCase() ||
      ids.has(row.id.toLowerCase()) ||
      (previous && !before(row, previous))
    )
      throw new Error("Invalid notification page source order or account");
    previous = { version: 1, createdAt: row.created_at, id: row.id };
    ids.add(row.id.toLowerCase());
  }
  const last = result.items.at(-1);
  if (
    result.items.length > size ||
    result.hasMore !== (result.nextCursor !== null) ||
    (result.nextCursor &&
      (result.items.length !== size ||
        result.nextCursor.id !== last?.id ||
        result.nextCursor.createdAt !== last.created_at))
  )
    throw new Error("Invalid notification page continuation");
  return result;
}
