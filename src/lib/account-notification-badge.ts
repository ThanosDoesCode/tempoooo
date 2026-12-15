export type AccountNotificationBadge = {
  count: number;
  asOf: string;
  nextExpiry: string | null;
};

const isoTimestamp =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,6}))?(Z|[+-]\d{2}:\d{2})$/;

function timestampMicros(value: unknown): bigint {
  const match = typeof value === "string" ? isoTimestamp.exec(value) : null;
  if (!match) throw new Error("Invalid notification badge timestamp");
  const [, y, m, d, h, min, s, fraction = ""] = match;
  const [year, month, day, hour, minute, second] = [y, m, d, h, min, s].map(Number) as [
    number,
    number,
    number,
    number,
    number,
    number,
  ];
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const last = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1];
  const millis = Date.parse(value as string);
  if (
    !year ||
    !last ||
    day < 1 ||
    day > last ||
    hour > 23 ||
    minute > 59 ||
    second > 59 ||
    !Number.isFinite(millis)
  )
    throw new Error("Invalid notification badge timestamp");
  return BigInt(millis) * 1_000n + BigInt(fraction.padEnd(6, "0").slice(3) || "0");
}

export function parseAccountNotificationBadge(value: unknown): AccountNotificationBadge {
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.keys(value).length !== 3 ||
    !("count" in value) ||
    typeof value.count !== "number" ||
    !Number.isSafeInteger(value.count) ||
    value.count < 0 ||
    !("asOf" in value) ||
    typeof value.asOf !== "string" ||
    !("nextExpiry" in value) ||
    (value.nextExpiry !== null && typeof value.nextExpiry !== "string")
  )
    throw new Error("Invalid notification badge response");
  const asOf = timestampMicros(value.asOf);
  if (value.nextExpiry !== null && timestampMicros(value.nextExpiry) <= asOf)
    throw new Error("Invalid notification badge expiry");
  return { count: value.count, asOf: value.asOf, nextExpiry: value.nextExpiry };
}

type ClockReading = { wall: number; monotonic: number };
export const badgeClock = (): ClockReading => ({ wall: Date.now(), monotonic: performance.now() });

export type BadgeSnapshot = {
  badge: AccountNotificationBadge;
  started: ClockReading;
  expiryAfterMs: number | null;
  expiredAtReceipt: boolean;
};

export function badgeRemaining(
  snapshot: Pick<BadgeSnapshot, "started" | "expiryAfterMs">,
  now = badgeClock(),
): number {
  if (snapshot.expiryAfterMs === null) return Infinity;
  return (
    snapshot.expiryAfterMs -
    Math.max(0, now.monotonic - snapshot.started.monotonic, now.wall - snapshot.started.wall)
  );
}

export function badgeSnapshot(
  value: unknown,
  started: ClockReading,
  received = badgeClock(),
): BadgeSnapshot {
  const badge = parseAccountNotificationBadge(value);
  // Start charging the TTL before transport, including the whole request in its age.
  // Never subtract a device wall time from a server timestamp.
  const snapshot = {
    badge,
    started,
    expiryAfterMs:
      badge.nextExpiry === null
        ? null
        : Math.floor(
            Number(timestampMicros(badge.nextExpiry) - timestampMicros(badge.asOf)) / 1_000,
          ),
  };
  return { ...snapshot, expiredAtReceipt: badgeRemaining(snapshot, received) <= 0 };
}

export const MAX_BADGE_TIMER_MS = 2_147_483_647;

export function watchBadgeExpiry(
  snapshot: BadgeSnapshot,
  onExpiry: () => void,
  runtime: {
    now: () => ClockReading;
    setTimer: (fn: () => void, delay: number) => ReturnType<typeof setTimeout>;
    clearTimer: (timer: ReturnType<typeof setTimeout>) => void;
    onWake: (fn: () => void) => () => void;
  },
) {
  if (snapshot.expiryAfterMs === null || snapshot.expiredAtReceipt) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let finished = false;
  const inspect = () => {
    if (finished) return;
    if (timer !== undefined) runtime.clearTimer(timer);
    const remaining = badgeRemaining(snapshot, runtime.now());
    if (remaining <= 0) {
      finished = true;
      onExpiry();
    } else {
      timer = runtime.setTimer(inspect, Math.min(MAX_BADGE_TIMER_MS, Math.ceil(remaining)));
    }
  };
  const dispose = runtime.onWake(inspect);
  inspect();
  return () => {
    finished = true;
    if (timer !== undefined) runtime.clearTimer(timer);
    dispose();
  };
}

export const accountBadgeKey = (userId: string | undefined) =>
  ["account-notifications", userId, "badge-v1"] as const;
