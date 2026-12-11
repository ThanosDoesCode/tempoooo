import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID, createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";

const db = new PGlite();
const root = new URL("../supabase/migrations/", import.meta.url);
const migration = "20261211120000_community_run_ride_publication.sql";
const scalar = async (sql, args = []) =>
  Object.values((await db.query(sql, args)).rows[0] ?? {})[0];
async function service() {
  await db.exec("RESET ROLE");
  await db.query("SELECT set_config('request.jwt.claim.sub','',false)");
}
async function as(uid, sql, args = [], role = "authenticated") {
  await service();
  await db.query("SELECT set_config('request.jwt.claim.sub',$1,false)", [uid ?? ""]);
  await db.exec(`SET ROLE ${role}`);
  try {
    return await db.query(sql, args);
  } finally {
    await service();
  }
}
const rpc = async (uid, fn, args = []) =>
  (
    await as(
      uid,
      `SELECT public.${fn}(${args.map((_, i) => `$${i + 1}`).join(",")}) AS result`,
      args,
    )
  ).rows[0].result;
async function user(memberUserId = null) {
  const uid = randomUUID();
  await service();
  await db.query("INSERT INTO auth.users VALUES($1)", [uid]);
  await db.query("INSERT INTO public.profiles(id,username) VALUES($1,$2)", [
    uid,
    "u_" + uid.replaceAll("-", "").slice(0, 17),
  ]);
  const profile = await scalar(
    "INSERT INTO public.bulk_profiles(owner_id) VALUES($1) RETURNING id",
    [uid],
  );
  await db.query(
    "INSERT INTO public.bulk_members(bulk_profile_id,user_id,role) VALUES($1,$2,'owner')",
    [profile, memberUserId ?? uid],
  );
  return { uid, profile };
}
async function request(a, b) {
  const id = randomUUID();
  await rpc(a.uid, "send_community_friend_request", [b.uid, id]);
  return id;
}
async function friends(a, b) {
  const id = await request(a, b);
  await rpc(b.uid, "accept_community_friend_request", [a.uid, id]);
  return id;
}
async function plan(a) {
  const id = await scalar(
    `INSERT INTO public.bulk_training_plans(bulk_profile_id,plan_type,name,training_days_per_week,active)
    VALUES($1,'custom','Private plan',3,true) RETURNING id`,
    [a.profile],
  );
  const day = await scalar(
    "INSERT INTO public.bulk_training_plan_days(plan_id,day_order,name) VALUES($1,1,'Private day') RETURNING id",
    [id],
  );
  await db.query(
    `INSERT INTO public.bulk_training_plan_exercises(plan_day_id,exercise_id,exercise_name,exercise_order,sets,rep_min,rep_max,notes)
    VALUES($1,'system:community-test','Private exercise',1,3,8,12,'Private note')`,
    [day],
  );
  return day;
}
const start = (a, day) =>
  rpc(a.uid, "start_bulk_training_session_for_date", [day, new Date().toISOString().slice(0, 10)]);
const finish = (a, id, confirm = true) => rpc(a.uid, "finish_bulk_training_session", [id, confirm]);
const event = (id) =>
  scalar("SELECT id FROM private.community_activity_events WHERE workout_session_id=$1", [id]);
const details = async (a, id) =>
  (await as(a.uid, "SELECT * FROM public.get_community_activity_event($1)", [id])).rows;
const feed = (a) => rpc(a.uid, "list_community_activity_events");
const receipts = (id) =>
  scalar(
    "SELECT count(*)::int FROM private.community_workout_receipts WHERE workout_session_id=$1",
    [id],
  );
async function completed(a, existingDay = null) {
  const day = existingDay ?? (await plan(a));
  const id = await start(a, day);
  await finish(a, id);
  return { id, event: await event(id), day };
}

let historical, beforeContracts, beforeWorkoutView, legacyWorkout;
const contracts = () =>
  scalar(`SELECT jsonb_object_agg(name,definition) FROM (
  SELECT p.oid::regprocedure::text AS name,pg_get_functiondef(p.oid) AS definition FROM pg_proc p
  JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname='public'
  AND p.proname IN ('guard_activity','get_community_activity_event','list_community_activity_events')
) d`);
async function challenge(a, timezone = "UTC") {
  const id = await scalar(
    `INSERT INTO public.challenges(created_by,name,start_date,timezone)
    VALUES($1,'Private source',CURRENT_DATE-2,$2) RETURNING id`,
    [a.uid, timezone],
  );
  await db.query("INSERT INTO public.challenge_members(challenge_id,user_id) VALUES($1,$2)", [
    id,
    a.uid,
  ]);
  return id;
}
async function accepted(a, b, { token = randomUUID(), old = true } = {}) {
  await rpc(a.uid, "send_community_friend_request", [b.uid, token]);
  await rpc(b.uid, "accept_community_friend_request", [a.uid, token]);
  if (old)
    await db.query(
      "UPDATE public.community_relationships SET responded_at=now()-interval '2 days' WHERE requester_id=$1 AND recipient_id=$2",
      [a.uid, b.uid],
    );
  return token;
}
async function log(
  a,
  ch,
  {
    id = randomUUID(),
    type = "run",
    km = 5,
    duration = 1500,
    date = null,
    created = "1900-01-01T00:00:00Z",
    role = "authenticated",
  } = {},
) {
  await as(
    a.uid,
    `INSERT INTO public.challenge_activities(id,challenge_id,user_id,activity_type,distance_km,duration_seconds,
    activity_date,evidence_path,note,created_at) VALUES($1,$2,$3,$4,$5,$6,coalesce($7::date,private.challenge_today($2)),
    'PRIVATE EVIDENCE','PRIVATE NOTE',$8)`,
    [id, ch, a.uid, type, km, duration, date, created],
    role,
  );
  return id;
}
const rideEvent = (id) =>
  scalar("SELECT id FROM private.community_activity_events WHERE challenge_activity_id=$1", [id]);
const mixed = (a, ...args) => rpc(a.uid, "list_community_activity_events_v2", args);
const detail2 = async (a, id) =>
  (await as(a.uid, "SELECT * FROM public.get_community_activity_event_v2($1)", [id])).rows;
async function denied(a, id) {
  assert.deepEqual(await detail2(a, id), []);
  assert.ok(!(await mixed(a)).events.some((e) => e.id === id));
  for (const enabled of [true, false])
    await assert.rejects(
      rpc(a.uid, "set_community_flame", [id, enabled]),
      /Event unavailable|Person unavailable/,
    );
}
before(async () => {
  await db.exec(`SET TIME ZONE 'UTC';
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
    CREATE SCHEMA auth; CREATE SCHEMA storage; CREATE SCHEMA extensions;
    CREATE TABLE auth.users(id uuid PRIMARY KEY);
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
      SELECT nullif(current_setting('request.jwt.claim.sub', true),'')::uuid $$;
    CREATE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS $$ SELECT '{}'::jsonb $$;
    CREATE TABLE storage.buckets(id text PRIMARY KEY,public boolean NOT NULL DEFAULT false,
      file_size_limit bigint,allowed_mime_types text[]);
    INSERT INTO storage.buckets(id,public) VALUES('challenge-evidence',true),('bulk-progress-photos',true),('payment-evidence',true);
    CREATE TABLE storage.objects(id uuid PRIMARY KEY,bucket_id text,name text);
    ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
    CREATE FUNCTION storage.foldername(text) RETURNS text[] LANGUAGE sql AS $$ SELECT string_to_array($1,'/') $$;
    GRANT SELECT,INSERT,UPDATE,DELETE ON storage.objects TO authenticated,service_role;
    GRANT USAGE ON SCHEMA auth,public,storage TO authenticated,anon,service_role;
    GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA auth TO authenticated,anon,service_role;`);
  for (const file of (await readdir(root)).filter((f) => f.endsWith(".sql")).sort()) {
    if (file === migration) {
      const a = await user(),
        ch = await challenge(a),
        id = await log(a, ch);
      historical = { a, ch, id };
      beforeContracts = await contracts();
      beforeWorkoutView = await scalar(
        "SELECT pg_get_viewdef('private.community_workout_event_details'::regclass,true)",
      );
      // Actual Phase 3A captures BEFORE the hardening column/helper/view exist.
      // Do not synthesize requester identity from the current relationship later.
      const owner = await user(),
        viewer = await user(),
        lateViewer = await user();
      const token = await accepted(owner, viewer, { old: false }),
        day = await plan(owner);
      const finished = [];
      for (let i = 0; i < 3; i++) {
        const session = await start(owner, day);
        await finish(owner, session);
        const id = await event(session);
        await rpc(viewer.uid, "set_community_flame", [id, true]);
        finished.push({
          session,
          event: id,
          source: (
            await db.query("SELECT * FROM public.bulk_training_sessions WHERE id=$1", [session])
          ).rows[0],
        });
      }
      const pending = await start(owner, day);
      const pendingReceipt = (
        await db.query(
          "SELECT * FROM private.community_workout_receipts WHERE workout_session_id=$1",
          [pending],
        )
      ).rows[0];
      assert.equal(Object.hasOwn(pendingReceipt, "requester_user_id"), false);
      await accepted(owner, lateViewer, { old: false });
      legacyWorkout = { owner, viewer, lateViewer, token, day, finished, pending, pendingReceipt };
    }
    await db.exec(await readFile(new URL(file, root), "utf8"));
    if (file === "20260906180000_public_bulk_workout_sessions.sql")
      await db.query(`INSERT INTO public.bulk_exercises(id,slug,name,primary_muscle,equipment,movement_pattern,is_system)
      VALUES('system:community-test','community-test','Community press','chest',ARRAY['barbell'],'horizontal_push',true)`);
  }
});
after(() => db.close());

test("no backfill; public workout v1/Challenge guards stay identical while internal authorization tightens", async () => {
  assert.deepEqual(await contracts(), beforeContracts);
  const afterView = await scalar(
    "SELECT pg_get_viewdef('private.community_workout_event_details'::regclass,true)",
  );
  assert.notEqual(afterView, beforeWorkoutView);
  assert.doesNotMatch(beforeWorkoutView, /requester_user_id/);
  assert.match(afterView, /r\.requester_id = receipt\.requester_user_id/);
  assert.equal(await rideEvent(historical.id), undefined);
  await as(historical.a.uid, "UPDATE public.challenge_activities SET note='edit' WHERE id=$1", [
    historical.id,
  ]);
  assert.equal(await rideEvent(historical.id), undefined);
});
test("new Run and Ride use raw distance and safe allowlists; self and prior-day accepted friend can read", async () => {
  const a = await user(),
    b = await user(),
    ch = await challenge(a);
  await accepted(a, b);
  for (const [type, km, duration] of [
    ["run", 5, 1500],
    ["cycle", 30, 3600],
  ]) {
    const id = await log(a, ch, { type, km, duration }),
      e = await rideEvent(id);
    assert.ok(e);
    const [d] = await detail2(b, e);
    assert.equal(Number(d.distance_km), km);
    assert.equal(d.event_type, type === "run" ? "run" : "ride");
    assert.equal(d.occurred_at, null);
    assert.equal(Number(d.duration_seconds), duration);
    assert.equal(
      Number(d[type === "run" ? "pace_seconds_per_km" : "speed_kmh"]),
      type === "run" ? 300 : 30,
    );
    assert.deepEqual(
      (await detail2(a, e)).map((x) => x.id),
      [e],
    );
    assert.deepEqual(
      Object.keys(d).sort(),
      [
        "id",
        "actor_user_id",
        "username",
        "event_type",
        "activity_date",
        "occurred_at",
        "published_at",
        "duration_seconds",
        "distance_km",
        "pace_seconds_per_km",
        "speed_kmh",
        "flame_count",
        "has_flame",
      ].sort(),
    );
    assert.doesNotMatch(
      JSON.stringify(d),
      /PRIVATE|challenge_id|evidence|note|equivalent|qualified|subscription/,
    );
    assert.ok(!(await feed(b)).events.some((x) => x.id === e));
    assert.deepEqual(await details(b, e), []);
  }
});
test("same-day friendship excluded; acceptance recorded on earlier day becomes eligible only for a NEW log", async () => {
  const a = await user(),
    b = await user(),
    ch = await challenge(a);
  await accepted(a, b, { old: false });
  const first = await rideEvent(await log(a, ch));
  await denied(b, first);
  await db.query(
    "UPDATE public.community_relationships SET responded_at=now()-interval '2 days' WHERE requester_id=$1 AND recipient_id=$2",
    [a.uid, b.uid],
  );
  // No old receipt is synthesized by changing graph dates or source notes.
  await denied(b, first);
  assert.equal((await detail2(b, await rideEvent(await log(a, ch)))).length, 1);
});
for (const type of ["pending", "declined", "stranger", "unknown"])
  test(`${type} has no receipt or known-ID access`, async () => {
    const a = await user(),
      b = await user(),
      ch = await challenge(a);
    if (type !== "stranger") {
      const token = randomUUID();
      await rpc(a.uid, "send_community_friend_request", [b.uid, token]);
      if (type === "declined") await rpc(b.uid, "decline_community_friend_request", [a.uid, token]);
      if (type === "unknown") {
        await rpc(b.uid, "accept_community_friend_request", [a.uid, token]);
        await db.query(
          "UPDATE public.community_relationships SET responded_at=NULL WHERE requester_id=$1",
          [a.uid],
        );
      }
    }
    await denied(b, await rideEvent(await log(a, ch)));
  });
for (const reverse of [false, true])
  test(`blocking in direction reverse=${reverse} revokes known event and flames`, async () => {
    const a = await user(),
      b = await user(),
      ch = await challenge(a);
    await accepted(a, b);
    const e = await rideEvent(await log(a, ch));
    await rpc(b.uid, "set_community_flame", [e, true]);
    await rpc((reverse ? b : a).uid, "block_community_user", [(reverse ? a : b).uid]);
    await denied(b, e);
    await rpc((reverse ? b : a).uid, "unblock_community_user", [(reverse ? a : b).uid]);
    await denied(b, e);
  });
test("reverse-direction reuse of requester-scoped token cannot restore old receipts, even with ambiguous timestamps", async () => {
  const a = await user(),
    b = await user(),
    ch = await challenge(a),
    token = await accepted(a, b);
  const e = await rideEvent(await log(a, ch));
  await rpc(a.uid, "remove_community_friend", [b.uid, token]);
  // B may legitimately reuse A's request UUID: receipts must also bind requester identity.
  await accepted(b, a, { token });
  await denied(b, e);
  const e2 = await rideEvent(await log(a, ch));
  assert.equal((await detail2(b, e2)).length, 1);
  await rpc(a.uid, "send_community_friend_request", [b.uid, token]);
  await denied(b, e);
});
test("same-requester retry after removal cannot recreate the lifecycle; a fresh request cannot restore old receipts", async () => {
  const a = await user(),
    b = await user(),
    ch = await challenge(a),
    token = await accepted(a, b);
  const e = await rideEvent(await log(a, ch));
  await rpc(a.uid, "remove_community_friend", [b.uid, token]);
  await rpc(a.uid, "send_community_friend_request", [b.uid, token]);
  assert.equal(
    await scalar("SELECT status FROM public.community_relationships WHERE requester_id=$1", [
      a.uid,
    ]),
    "removed",
  );
  await accepted(a, b);
  await denied(b, e);
});
for (const [field, value] of [
  ["distance_km", 6],
  ["duration_seconds", 1700],
  ["activity_type", "cycle"],
  ["activity_date", "previous"],
])
  test(`shared ${field} correction permanently retracts and deletes flames`, async () => {
    const a = await user(),
      b = await user(),
      ch = await challenge(a);
    await accepted(a, b);
    const id = await log(a, ch),
      e = await rideEvent(id);
    await rpc(b.uid, "set_community_flame", [e, true]);
    const original = await scalar(`SELECT ${field} FROM public.challenge_activities WHERE id=$1`, [
      id,
    ]);
    await as(
      a.uid,
      `UPDATE public.challenge_activities SET ${field}=${value === "previous" ? "CURRENT_DATE-1" : "$2"} WHERE id=$1`,
      value === "previous" ? [id] : [id, value],
    );
    assert.equal(await rideEvent(id), undefined);
    assert.equal(
      await scalar("SELECT count(*)::int FROM private.community_flames WHERE event_id=$1", [e]),
      0,
    );
    await as(a.uid, `UPDATE public.challenge_activities SET ${field}=$2 WHERE id=$1`, [
      id,
      original,
    ]);
    await as(a.uid, "UPDATE public.challenge_activities SET note='again' WHERE id=$1", [id]);
    assert.equal(await rideEvent(id), undefined);
    await denied(b, e);
  });
test("private-note/evidence-only edits keep event identity and reactions", async () => {
  const a = await user(),
    ch = await challenge(a),
    id = await log(a, ch),
    e = await rideEvent(id);
  await rpc(a.uid, "set_community_flame", [e, true]);
  await rpc(a.uid, "set_community_flame", [e, true]);
  await as(
    a.uid,
    "UPDATE public.challenge_activities SET note='changed',evidence_path='new private evidence' WHERE id=$1",
    [id],
  );
  assert.equal(await rideEvent(id), e);
  assert.equal(Number((await detail2(a, e))[0].flame_count), 1);
  await rpc(a.uid, "set_community_flame", [e, false]);
  await rpc(a.uid, "set_community_flame", [e, false]);
  assert.equal(Number((await detail2(a, e))[0].flame_count), 0);
});
test("source rekey cascades metadata, retracts once and never re-arms via UPDATE", async () => {
  const a = await user(),
    b = await user(),
    ch = await challenge(a);
  await accepted(a, b);
  const id = await log(a, ch),
    e = await rideEvent(id),
    next = randomUUID();
  await as(a.uid, "UPDATE public.challenge_activities SET id=$2 WHERE id=$1", [id, next]);
  assert.equal(await rideEvent(next), undefined);
  assert.equal(
    await scalar(
      "SELECT count(*)::int FROM private.community_run_ride_receipts WHERE challenge_activity_id=$1",
      [next],
    ),
    1,
  );
  assert.ok(
    await scalar(
      "SELECT retracted_at FROM private.community_run_ride_lifecycles WHERE challenge_activity_id=$1",
      [next],
    ),
  );
  await as(a.uid, "UPDATE public.challenge_activities SET id=$2 WHERE id=$1", [next, id]);
  assert.equal(await rideEvent(id), undefined);
  await denied(b, e);
});
test("source deletion cascades; reinserting the UUID gets independent event/receipts and no old flames", async () => {
  const a = await user(),
    b = await user(),
    ch = await challenge(a),
    token = await accepted(a, b);
  const id = await log(a, ch),
    e = await rideEvent(id);
  await rpc(b.uid, "set_community_flame", [e, true]);
  await as(a.uid, "DELETE FROM public.challenge_activities WHERE id=$1", [id]);
  assert.equal(
    await scalar(
      "SELECT count(*)::int FROM private.community_run_ride_lifecycles WHERE challenge_activity_id=$1",
      [id],
    ),
    0,
  );
  await rpc(a.uid, "remove_community_friend", [b.uid, token]);
  await log(a, ch, { id });
  const next = await rideEvent(id);
  assert.notEqual(next, e);
  assert.equal(Number((await detail2(a, next))[0].flame_count), 0);
  await denied(b, next);
  await denied(b, e);
});
test("spoofed created_at cannot affect trusted observation and duplicate source insertion cannot create another event", async () => {
  const a = await user(),
    ch = await challenge(a);
  for (const created of ["1900-01-01T00:00:00Z", "2999-01-01T00:00:00Z"]) {
    const id = await log(a, ch, { created }),
      e = await rideEvent(id);
    assert.ok(e);
    const observed = await scalar(
      "SELECT observed_at::text FROM private.community_run_ride_lifecycles WHERE challenge_activity_id=$1",
      [id],
    );
    assert.ok(Math.abs(Date.parse(observed) - Date.now()) < 10000);
    await assert.rejects(log(a, ch, { id }), /duplicate key/);
    assert.equal(await rideEvent(id), e);
  }
});
test("backdated source remains private after a correction; future save still follows existing rejection", async () => {
  const a = await user(),
    ch = await challenge(a),
    date = await scalar("SELECT (CURRENT_DATE-1)::text");
  const id = await log(a, ch, { date });
  assert.equal(await rideEvent(id), undefined);
  await as(a.uid, "UPDATE public.challenge_activities SET activity_date=CURRENT_DATE WHERE id=$1", [
    id,
  ]);
  assert.equal(await rideEvent(id), undefined);
  await assert.rejects(
    log(a, ch, { date: await scalar("SELECT (CURRENT_DATE+1)::text") }),
    /invalid|closed|policy/,
  );
});
test("invalid timezone withholds publication; later timezone repair and source edit cannot admit", async () => {
  const a = await user(),
    ch = await challenge(a, "invalid/zone");
  // Trusted fixture bypasses source date validation only; Community still runs and must not throw.
  await db.exec(
    "ALTER TABLE public.challenge_activities DISABLE TRIGGER challenge_activities_guard; ALTER TABLE public.challenge_activities DISABLE TRIGGER challenge_activity_insert_push",
  );
  let id;
  try {
    id = await log(a, ch, { date: await scalar("SELECT CURRENT_DATE::text"), role: "postgres" });
  } finally {
    await db.exec(
      "ALTER TABLE public.challenge_activities ENABLE TRIGGER challenge_activities_guard; ALTER TABLE public.challenge_activities ENABLE TRIGGER challenge_activity_insert_push",
    );
  }
  assert.equal(await rideEvent(id), undefined);
  await db.query("UPDATE public.challenges SET timezone='UTC' WHERE id=$1", [ch]);
  await as(a.uid, "UPDATE public.challenge_activities SET note='fixed context' WHERE id=$1", [id]);
  assert.equal(await rideEvent(id), undefined);
});
test("Challenge timezone changes never reinterpret captured day or existing receipts", async () => {
  const a = await user(),
    b = await user(),
    ch = await challenge(a);
  await accepted(a, b);
  const id = await log(a, ch),
    e = await rideEvent(id);
  await db.query("UPDATE public.challenges SET timezone='Pacific/Kiritimati' WHERE id=$1", [ch]);
  assert.equal((await detail2(b, e)).length, 1);
  assert.equal(
    await scalar(
      "SELECT logging_timezone FROM private.community_run_ride_lifecycles WHERE challenge_activity_id=$1",
      [id],
    ),
    "UTC",
  );
});
test("failed insert transaction rolls back admission, event and receipts", async () => {
  const a = await user(),
    b = await user(),
    ch = await challenge(a);
  await accepted(a, b);
  const id = randomUUID();
  await db.exec("BEGIN");
  await log(a, ch, { id });
  await db.exec("ROLLBACK");
  await service();
  assert.equal(await rideEvent(id), undefined);
  assert.equal(
    await scalar(
      "SELECT count(*)::int FROM private.community_run_ride_lifecycles WHERE challenge_activity_id=$1",
      [id],
    ),
    0,
  );
});
test("anonymous, forged actors, strangers and direct private writes are denied", async () => {
  const a = await user(),
    b = await user(),
    ch = await challenge(a),
    id = await log(a, ch),
    e = await rideEvent(id);
  await denied(b, e);
  await assert.rejects(
    as(null, "SELECT public.list_community_activity_events_v2()", [], "anon"),
    /permission denied/,
  );
  await assert.rejects(
    as(null, "SELECT public.list_community_activity_events_v2()"),
    /Not authenticated/,
  );
  await assert.rejects(
    as(
      b.uid,
      `INSERT INTO public.challenge_activities(challenge_id,user_id,activity_type,distance_km,duration_seconds,activity_date,evidence_path) VALUES($1,$2,'run',5,1500,CURRENT_DATE,'x')`,
      [ch, a.uid],
    ),
    /own activities|policy/,
  );
  for (const table of [
    "community_run_ride_lifecycles",
    "community_run_ride_receipts",
    "community_activity_events",
    "community_flames",
  ])
    for (const action of ["SELECT * FROM", "DELETE FROM"])
      await assert.rejects(as(a.uid, `${action} private.${table}`), /permission denied/);
  for (const fn of ["community_observe_run_ride_insert", "community_retract_run_ride"])
    assert.equal(
      await scalar("SELECT has_function_privilege('authenticated',$1,'EXECUTE')", [
        `private.${fn}()`,
      ]),
      false,
    );
  assert.equal(
    await scalar(
      "SELECT bool_and(relrowsecurity) FROM pg_class WHERE oid IN ('private.community_run_ride_lifecycles'::regclass,'private.community_run_ride_receipts'::regclass)",
    ),
    true,
  );
});
test("event XOR constraints reject missing or mixed sources and preserve unique source identity", async () => {
  const a = await user(),
    ch = await challenge(a),
    id = await log(a, ch),
    w = await completed(a);
  await assert.rejects(
    db.exec("INSERT INTO private.community_activity_events DEFAULT VALUES"),
    /community_event_one_source/,
  );
  await assert.rejects(
    db.query(
      "INSERT INTO private.community_activity_events(workout_session_id,challenge_activity_id) VALUES($1,$2)",
      [w.id, id],
    ),
    /community_event_one_source/,
  );
  await assert.rejects(
    db.query("INSERT INTO private.community_activity_events(challenge_activity_id) VALUES($1)", [
      id,
    ]),
    /duplicate key/,
  );
  assert.equal((await details(a, w.event)).length, 1);
  assert.equal((await detail2(a, w.event)).length, 1);
});
test("mixed pagination traverses workouts/runs/rides once with exact paired cursors", async () => {
  const a = await user(),
    ch = await challenge(a),
    ids = [];
  ids.push((await completed(a)).event);
  for (let i = 0; i < 24; i++)
    ids.push(await rideEvent(await log(a, ch, { type: i % 2 ? "cycle" : "run" })));
  let cursor = null;
  const seen = [];
  do {
    const p = await mixed(a, ...(cursor ? [cursor.published_at, cursor.id, 7] : [null, null, 7]));
    seen.push(...p.events.map((e) => e.id));
    cursor = p.next_cursor;
  } while (cursor);
  assert.equal(new Set(seen).size, 25);
  assert.deepEqual(new Set(seen), new Set(ids));
  assert.equal((await feed(a)).events.length, 1);
  await assert.rejects(mixed(a, null, randomUUID(), 20), /Invalid feed/);
});
test("known IDs and flames use the same authorization for workouts, runs and rides", async () => {
  const a = await user(),
    b = await user(),
    ch = await challenge(a),
    token = await accepted(a, b);
  const ids = [
    (await completed(a)).event,
    await rideEvent(await log(a, ch)),
    await rideEvent(await log(a, ch, { type: "cycle" })),
  ];
  for (const id of ids) {
    await rpc(b.uid, "set_community_flame", [id, true]);
    assert.equal((await detail2(b, id))[0].has_flame, true);
  }
  await rpc(a.uid, "remove_community_friend", [b.uid, token]);
  for (const id of ids) await denied(b, id);
});

// Time travel only in this isolated DB: patch the production trigger's clock call,
// not its admission logic; bypass source calendar validation for DST fixture dates.
async function atClock(instant, action) {
  assert.match(instant, /^\d{4}-\d{2}-\d{2}T[0-9:.]+Z$/);
  const original = await scalar(
    "SELECT pg_get_functiondef('private.community_observe_run_ride_insert()'::regprocedure)",
  );
  await db.exec(original.replaceAll("clock_timestamp()", `('${instant}'::timestamptz)`));
  await db.exec(
    "ALTER TABLE public.challenge_activities DISABLE TRIGGER challenge_activities_guard; ALTER TABLE public.challenge_activities DISABLE TRIGGER challenge_activity_insert_push",
  );
  try {
    return await action();
  } finally {
    await service();
    await db.exec(original);
    await db.exec(
      "ALTER TABLE public.challenge_activities ENABLE TRIGGER challenge_activities_guard; ALTER TABLE public.challenge_activities ENABLE TRIGGER challenge_activity_insert_push",
    );
  }
}
for (const [zone, instant, day] of [
  ["America/Los_Angeles", "2026-03-08T07:30:00Z", "2026-03-07"],
  ["America/Los_Angeles", "2026-03-08T10:30:00Z", "2026-03-08"],
  ["Europe/Stockholm", "2026-10-25T00:30:00Z", "2026-10-25"],
  ["Europe/Stockholm", "2026-10-25T01:30:00Z", "2026-10-25"],
  ["Pacific/Kiritimati", "2026-12-10T12:30:00Z", "2026-12-11"],
])
  test(`frozen ${zone} observed day and DST/UTC boundary at ${instant}`, async () => {
    const a = await user(),
      b = await user(),
      ch = await challenge(a, zone);
    await accepted(a, b);
    await db.query(
      "UPDATE public.community_relationships SET responded_at=$2::timestamptz-interval '2 days' WHERE requester_id=$1",
      [a.uid, instant],
    );
    await atClock(instant, async () => {
      const id = await log(a, ch, { date: day, role: "postgres" }),
        e = await rideEvent(id);
      assert.ok(e);
      assert.equal((await detail2(b, e)).length, 1);
      assert.equal(
        await scalar(
          "SELECT observed_day::text FROM private.community_run_ride_lifecycles WHERE challenge_activity_id=$1",
          [id],
        ),
        day,
      );
      const previous = await scalar("SELECT ($1::date-1)::text", [day]);
      const hidden = await log(a, ch, { date: previous, role: "postgres" });
      assert.equal(await rideEvent(hidden), undefined);
      const future = await scalar("SELECT ($1::date+1)::text", [day]);
      assert.equal(
        await rideEvent(await log(a, ch, { date: future, role: "postgres" })),
        undefined,
      );
    });
  });
test("same-local-day acceptance is excluded across UTC midnight; prior-local-day acceptance is eligible", async () => {
  const a = await user(),
    b = await user(),
    ch = await challenge(a, "Pacific/Kiritimati");
  await accepted(a, b);
  await atClock("2026-12-10T12:30:00Z", async () => {
    await db.query(
      "UPDATE public.community_relationships SET responded_at='2026-12-10T10:01:00Z' WHERE requester_id=$1",
      [a.uid],
    );
    const e = await rideEvent(await log(a, ch, { date: "2026-12-11", role: "postgres" }));
    await denied(b, e);
    await db.query(
      "UPDATE public.community_relationships SET responded_at='2026-12-10T09:59:00Z' WHERE requester_id=$1",
      [a.uid],
    );
    const next = await rideEvent(await log(a, ch, { date: "2026-12-11", role: "postgres" }));
    assert.equal((await detail2(b, next)).length, 1);
  });
});
test("missing timing yields null metrics without inventing timing or changing source validation", async () => {
  const a = await user(),
    ch = await challenge(a),
    today = await scalar("SELECT CURRENT_DATE::text");
  await atClock(new Date().toISOString(), async () => {
    const id = await log(a, ch, { date: today, duration: null, role: "postgres" }),
      [d] = await detail2(a, await rideEvent(id));
    assert.equal(d.duration_seconds, null);
    assert.equal(d.pace_seconds_per_km, null);
    assert.equal(d.speed_kmh, null);
  });
});
test("trusted historical imports without authenticated logging actor never admit", async () => {
  const a = await user(),
    ch = await challenge(a),
    id = randomUUID();
  await db.exec(
    "ALTER TABLE public.challenge_activities DISABLE TRIGGER challenge_activities_guard",
  );
  try {
    await db.query(
      `INSERT INTO public.challenge_activities(id,challenge_id,user_id,activity_type,distance_km,duration_seconds,activity_date,evidence_path)
    VALUES($1,$2,$3,'run',5,1500,CURRENT_DATE,'import')`,
      [id, ch, a.uid],
    );
  } finally {
    await db.exec(
      "ALTER TABLE public.challenge_activities ENABLE TRIGGER challenge_activities_guard",
    );
  }
  assert.equal(await rideEvent(id), undefined);
  assert.equal(
    await scalar(
      "SELECT count(*)::int FROM private.community_run_ride_lifecycles WHERE challenge_activity_id=$1",
      [id],
    ),
    0,
  );
});
test("1000-friend capture is set-based; receipt indexes serve relationship and viewer lookups", async () => {
  const a = await user(),
    ch = await challenge(a);
  // Trusted graph fixture only, not a bypass used by any production publisher.
  const users = (
    await db.query(
      "INSERT INTO auth.users SELECT gen_random_uuid() FROM generate_series(1,1000) RETURNING id",
    )
  ).rows;
  for (const u of users)
    await db.query("INSERT INTO public.profiles(id,username) VALUES($1,$2)", [
      u.id,
      "p_" + u.id.replaceAll("-", "").slice(0, 17),
    ]);
  await db.query(
    `INSERT INTO public.community_relationships(requester_id,recipient_id,request_id,status,responded_at)
    SELECT $1,id,gen_random_uuid(),'accepted',now()-interval '2 days' FROM auth.users WHERE id=ANY($2::uuid[])`,
    [a.uid, users.map((x) => x.id)],
  );
  const id = await log(a, ch);
  assert.equal(
    await scalar(
      "SELECT count(*)::int FROM private.community_run_ride_receipts WHERE challenge_activity_id=$1",
      [id],
    ),
    1000,
  );
  const relation = await scalar(
    "SELECT relationship_id FROM private.community_run_ride_receipts WHERE challenge_activity_id=$1 LIMIT 1",
    [id],
  );
  await db.exec("ANALYZE private.community_run_ride_receipts");
  const plan = JSON.stringify(
    (
      await db.query(
        "EXPLAIN SELECT * FROM private.community_run_ride_receipts WHERE relationship_id=$1",
        [relation],
      )
    ).rows,
  );
  assert.match(plan, /community_run_ride_receipts_relationship_idx/);
  const capture = await scalar(
    "SELECT pg_get_functiondef('private.community_observe_run_ride_insert()'::regprocedure)",
  );
  assert.doesNotMatch(capture, /FOR .* LOOP/i);
  assert.match(capture, /INSERT INTO private.community_run_ride_receipts/);
  for (let i = 0; i < 30; i++)
    await log(a, ch, { date: await scalar("SELECT (CURRENT_DATE-1)::text") });
  assert.equal((await mixed(a, null, null, 20)).events.length, 1);
});
async function denyWorkoutEverywhere(viewer, id) {
  assert.deepEqual(await details(viewer, id), []);
  assert.ok(!(await feed(viewer)).events.some((e) => e.id === id));
  await denied(viewer, id); // v2 detail/list and both flame operations
}
for (const originalRequesterIsOwner of [true, false])
  test(`workout reverse request-ID reuse fails closed on every API; originalRequesterIsOwner=${originalRequesterIsOwner}`, async () => {
    const owner = await user(),
      viewer = await user();
    const sender = originalRequesterIsOwner ? owner : viewer,
      recipient = originalRequesterIsOwner ? viewer : owner;
    const token = await accepted(sender, recipient),
      w = await completed(owner);
    assert.equal(
      await scalar(
        "SELECT requester_user_id FROM private.community_workout_receipts WHERE workout_session_id=$1 AND viewer_user_id=$2",
        [w.id, viewer.uid],
      ),
      sender.uid,
    );
    await rpc(viewer.uid, "set_community_flame", [w.event, true]);
    await rpc(owner.uid, "remove_community_friend", [viewer.uid, token]);
    await accepted(recipient, sender, { token }); // Explicit fixture backdates recorded acceptance.
    await denyWorkoutEverywhere(viewer, w.event);
    assert.equal((await details(owner, w.event)).length, 1);
    assert.equal((await detail2(owner, w.event)).length, 1);
    assert.equal(Number((await detail2(owner, w.event))[0].flame_count), 1);
    const fresh = await completed(owner, w.day);
    assert.equal(
      await scalar(
        "SELECT requester_user_id FROM private.community_workout_receipts WHERE workout_session_id=$1 AND viewer_user_id=$2",
        [fresh.id, viewer.uid],
      ),
      recipient.uid,
    );
    assert.equal((await details(viewer, fresh.event)).length, 1);
    assert.equal((await detail2(viewer, fresh.event)).length, 1);
    assert.ok((await feed(viewer)).events.some((e) => e.id === fresh.event));
    assert.ok((await mixed(viewer)).events.some((e) => e.id === fresh.event));
    await rpc(viewer.uid, "set_community_flame", [fresh.event, true]);
    await rpc(viewer.uid, "set_community_flame", [fresh.event, false]);
  });

test("bounded mixed-feed reads over realistic historical source/index fixtures", async (t) => {
  const a = await user(),
    ch = await challenge(a);
  // Scale fixture, not publication/backfill code: existing historical source rows plus
  // historical index entries are inserted explicitly by the trusted local test role.
  await db.exec("ALTER TABLE public.challenge_activities DISABLE TRIGGER USER");
  try {
    await db.query(
      `INSERT INTO public.challenge_activities(challenge_id,user_id,activity_type,distance_km,duration_seconds,activity_date,evidence_path)
      SELECT $1,$2,CASE WHEN n%2=0 THEN 'run'::public.activity_kind ELSE 'cycle'::public.activity_kind END,
        5+n%20,1800,CURRENT_DATE-n%365,'private scale fixture' FROM generate_series(1,1000) n`,
      [ch, a.uid],
    );
  } finally {
    await db.exec("ALTER TABLE public.challenge_activities ENABLE TRIGGER USER");
  }
  await db.query(
    `INSERT INTO private.community_run_ride_lifecycles(challenge_activity_id,owner_user_id,observed_at,logging_timezone,observed_day,admitted)
    SELECT id,user_id,activity_date::timestamptz,'UTC',activity_date,true FROM public.challenge_activities WHERE challenge_id=$1`,
    [ch],
  );
  await db.query(
    `INSERT INTO private.community_activity_events(challenge_activity_id,published_at)
    SELECT id,activity_date::timestamptz FROM public.challenge_activities WHERE challenge_id=$1`,
    [ch],
  );
  const result = await mixed(a, null, null, 20);
  assert.equal(result.events.length, 20);
  assert.ok(result.next_cursor);
  const plan = await as(
    a.uid,
    `EXPLAIN (ANALYZE,BUFFERS,FORMAT JSON) SELECT * FROM private.community_activity_event_details_v2
    WHERE (published_at,id)<($1::timestamptz,$2::uuid) ORDER BY published_at DESC,id DESC LIMIT 21`,
    [result.next_cursor.published_at, result.next_cursor.id],
    "postgres",
  );
  t.diagnostic("Local PGlite 1000-history pagination plan: " + JSON.stringify(plan.rows));
  assert.match(JSON.stringify(plan.rows), /Index|Bitmap/);
});

test("derived metrics rounded to zero stay unavailable rather than poisoning the feed", async () => {
  const a = await user(),
    ch = await challenge(a);
  for (const options of [
    { type: "run", km: 1000, duration: 1 },
    { type: "cycle", km: 0.01, duration: 100000 },
  ]) {
    const id = await log(a, ch, options),
      [d] = await detail2(a, await rideEvent(id));
    assert.equal(d.pace_seconds_per_km, null);
    assert.equal(d.speed_kmh, null);
    assert.equal(Number(d.distance_km), options.km);
  }
});

test("migration preserves real pre-hardening sources/events/reactions and leaves requester unknown", async () => {
  const { owner, viewer, finished, pending } = legacyWorkout;
  for (const w of finished) {
    assert.deepEqual(
      (await db.query("SELECT * FROM public.bulk_training_sessions WHERE id=$1", [w.session]))
        .rows[0],
      w.source,
    );
    assert.equal(await event(w.session), w.event);
    assert.equal(
      await scalar(
        "SELECT requester_user_id FROM private.community_workout_receipts WHERE workout_session_id=$1 AND viewer_user_id=$2",
        [w.session, viewer.uid],
      ),
      null,
    );
    await denyWorkoutEverywhere(viewer, w.event);
    assert.equal((await details(owner, w.event)).length, 1);
    assert.equal((await detail2(owner, w.event)).length, 1);
    assert.equal(Number((await detail2(owner, w.event))[0].flame_count), 1);
  }
  assert.equal(
    await scalar(
      "SELECT requester_user_id FROM private.community_workout_receipts WHERE workout_session_id=$1",
      [pending],
    ),
    null,
  );
});
test("pre-hardening in-progress workout resumes and finishes without recapturing any friendship", async () => {
  const { owner, viewer, lateViewer, day, pending, pendingReceipt } = legacyWorkout;
  assert.equal(await start(owner, day), pending);
  await finish(owner, pending);
  const id = await event(pending);
  assert.ok(id);
  const rows = (
    await db.query("SELECT * FROM private.community_workout_receipts WHERE workout_session_id=$1", [
      pending,
    ])
  ).rows;
  assert.equal(rows.length, 1);
  const { requester_user_id, ...original } = rows[0];
  assert.equal(requester_user_id, null);
  assert.deepEqual(original, pendingReceipt);
  await denyWorkoutEverywhere(viewer, id);
  await denyWorkoutEverywhere(lateViewer, id);
  assert.equal((await details(owner, id)).length, 1);
});
test("pre-hardening NULL receipt cannot be rebound through a new accepted direction or token", async () => {
  const { owner, viewer, token, finished } = legacyWorkout;
  await rpc(owner.uid, "remove_community_friend", [viewer.uid, token]);
  await accepted(viewer, owner, { token });
  for (const w of finished) await denyWorkoutEverywhere(viewer, w.event);
  await rpc(owner.uid, "remove_community_friend", [viewer.uid, token]);
  await accepted(owner, viewer);
  for (const w of finished) await denyWorkoutEverywhere(viewer, w.event);
});
test("owner date/time correction still retracts pre-hardening event without deleting private source", async () => {
  const { owner, finished } = legacyWorkout,
    w = finished[1];
  const times = (
    await db.query(
      "SELECT workout_date::text,started_at::text,completed_at::text FROM public.bulk_training_sessions WHERE id=$1",
      [w.session],
    )
  ).rows[0];
  await rpc(owner.uid, "correct_completed_bulk_training_time", [
    w.session,
    times.workout_date,
    times.started_at,
    new Date(Date.parse(times.completed_at) + 60000).toISOString(),
    "UTC",
  ]);
  assert.equal(await event(w.session), undefined);
  assert.ok(
    await scalar(
      "SELECT retracted_at FROM private.community_workout_lifecycles WHERE workout_session_id=$1",
      [w.session],
    ),
  );
  assert.equal(
    await scalar("SELECT count(*)::int FROM private.community_flames WHERE event_id=$1", [w.event]),
    0,
  );
  assert.equal(
    (await as(owner.uid, "SELECT * FROM public.bulk_training_sessions WHERE id=$1", [w.session]))
      .rows.length,
    1,
  );
  await finish(owner, w.session);
  assert.equal(await event(w.session), undefined);
});
test("owner deletion still cascades pre-hardening source, event, flames and NULL receipts", async () => {
  const { owner, finished } = legacyWorkout,
    w = finished[2];
  await rpc(owner.uid, "delete_completed_bulk_training_session", [w.session]);
  for (const table of [
    "community_workout_lifecycles",
    "community_workout_receipts",
    "community_activity_events",
  ])
    assert.equal(
      await scalar(`SELECT count(*)::int FROM private.${table} WHERE workout_session_id=$1`, [
        w.session,
      ]),
      0,
    );
  assert.equal(
    await scalar("SELECT count(*)::int FROM private.community_flames WHERE event_id=$1", [w.event]),
    0,
  );
});
test("consumed same-requester retry or fresh token never restores old workout receipts", async () => {
  const owner = await user(),
    viewer = await user(),
    token = await accepted(owner, viewer),
    w = await completed(owner);
  await rpc(owner.uid, "remove_community_friend", [viewer.uid, token]);
  await rpc(owner.uid, "send_community_friend_request", [viewer.uid, token]);
  assert.equal(
    await scalar("SELECT status FROM public.community_relationships WHERE requester_id=$1", [
      owner.uid,
    ]),
    "removed",
  );
  await denyWorkoutEverywhere(viewer, w.event);
  await accepted(owner, viewer);
  await denyWorkoutEverywhere(viewer, w.event);
  const fresh = await completed(owner, w.day);
  assert.equal((await details(viewer, fresh.event)).length, 1);
});
test("requester-bound capture and source roll back as one transaction", async () => {
  const owner = await user(),
    viewer = await user();
  await accepted(owner, viewer);
  const day = await plan(owner);
  await db.exec("BEGIN");
  const session = await start(owner, day);
  assert.equal(
    await scalar(
      "SELECT requester_user_id FROM private.community_workout_receipts WHERE workout_session_id=$1",
      [session],
    ),
    owner.uid,
  );
  await db.exec("ROLLBACK");
  await service();
  assert.equal(
    await scalar(
      "SELECT count(*)::int FROM private.community_workout_receipts WHERE workout_session_id=$1",
      [session],
    ),
    0,
  );
  assert.equal(
    await scalar(
      "SELECT count(*)::int FROM private.community_workout_lifecycles WHERE workout_session_id=$1",
      [session],
    ),
    0,
  );
  assert.equal(
    await scalar("SELECT count(*)::int FROM public.bulk_training_sessions WHERE id=$1", [session]),
    0,
  );
});
test("workout receipt identity column keeps private RLS/grants and noncanonical workout availability", async () => {
  assert.equal(
    await scalar(
      "SELECT relrowsecurity FROM pg_class WHERE oid='private.community_workout_receipts'::regclass",
    ),
    true,
  );
  for (const role of ["anon", "authenticated"])
    for (const privilege of ["SELECT", "INSERT", "UPDATE", "DELETE"])
      assert.equal(
        await scalar("SELECT has_table_privilege($1,$2,$3)", [
          role,
          "private.community_workout_receipts",
          privilege,
        ]),
        false,
      );
  const owner = await user(),
    viewer = await user();
  await accepted(owner, viewer);
  const w = await completed(owner);
  await assert.rejects(
    as(viewer.uid, "UPDATE private.community_workout_receipts SET requester_user_id=$1", [
      viewer.uid,
    ]),
    /permission denied/,
  );
  await assert.rejects(
    as(null, "SELECT public.list_community_activity_events()", [], "anon"),
    /permission denied/,
  );
  await assert.rejects(
    as(null, "SELECT public.list_community_activity_events_v2()", [], "anon"),
    /permission denied/,
  );
  const caller = await user(),
    profileOwner = await user(caller.uid),
    day = await plan(profileOwner);
  const session = await rpc(caller.uid, "start_bulk_training_session", [day]);
  await finish(caller, session);
  assert.equal(
    await scalar("SELECT status FROM public.bulk_training_sessions WHERE id=$1", [session]),
    "completed",
  );
  assert.equal(
    await scalar(
      "SELECT count(*)::int FROM private.community_workout_lifecycles WHERE workout_session_id=$1",
      [session],
    ),
    0,
  );
  assert.equal(await event(session), undefined);
  assert.equal((await details(owner, w.event)).length, 1);
});

test("owner date correction of pre-hardening source remains available and permanently retracts", async () => {
  const { owner, viewer, finished } = legacyWorkout,
    w = finished[0];
  const times = (
    await db.query(
      "SELECT started_at::text,completed_at::text FROM public.bulk_training_sessions WHERE id=$1",
      [w.session],
    )
  ).rows[0];
  const shiftedStart = new Date(Date.parse(times.started_at) - 86400000).toISOString();
  const shiftedEnd = new Date(Date.parse(times.completed_at) - 86400000).toISOString();
  await rpc(owner.uid, "correct_completed_bulk_training_time", [
    w.session,
    shiftedStart.slice(0, 10),
    shiftedStart,
    shiftedEnd,
    "UTC",
  ]);
  assert.equal(await event(w.session), undefined);
  await denyWorkoutEverywhere(viewer, w.event);
  assert.equal(
    (await as(owner.uid, "SELECT * FROM public.bulk_training_sessions WHERE id=$1", [w.session]))
      .rows.length,
    1,
  );
  assert.equal(
    await scalar(
      "SELECT requester_user_id FROM private.community_workout_receipts WHERE workout_session_id=$1",
      [w.session],
    ),
    null,
  );
  await finish(owner, w.session);
  assert.equal(await event(w.session), undefined);
});
