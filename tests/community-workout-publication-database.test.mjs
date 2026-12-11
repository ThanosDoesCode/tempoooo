import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID, createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";

const db = new PGlite();
const root = new URL("../supabase/migrations/", import.meta.url);
const migration = "20261202120000_community_workout_publication.sql";
const scalar = async (sql, args = []) => Object.values((await db.query(sql, args)).rows[0])[0];
let oldSession;
let membershipOnlyStart;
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
async function completed(a) {
  const day = await plan(a);
  const id = await start(a, day);
  await finish(a, id);
  return { id, event: await event(id), day };
}
async function assertDenied(a, id) {
  assert.deepEqual(await details(a, id), []);
  assert.ok(!(await feed(a)).events.some((e) => e.id === id));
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
      const a = await user();
      const day = await plan(a);
      oldSession = { ...a, id: await start(a, day) };
      // Exercise the ORIGINAL start RPC before Phase 3A with an owner membership
      // whose user differs from the profile's canonical owner (trusted fixture).
      const caller = await user(),
        owner = await user(caller.uid),
        viewer = await user(),
        membershipDay = await plan(owner);
      await friends(caller, viewer);
      const baselineId = await rpc(caller.uid, "start_bulk_training_session", [membershipDay]);
      await finish(caller, baselineId);
      membershipOnlyStart = { owner, caller, viewer, day: membershipDay, baselineId };
    }
    await db.exec(await readFile(new URL(file, root), "utf8"));
    if (file === "20260906180000_public_bulk_workout_sessions.sql") {
      // System library seed remains a fixture; all session lifecycles below use production RPCs.
      await db.query(`INSERT INTO public.bulk_exercises(id,slug,name,primary_muscle,equipment,movement_pattern,is_system)
        VALUES('system:community-test','community-test','Community press','chest',ARRAY['barbell'],'horizontal_push',true)`);
    }
  }
});
after(() => db.close());

test("Phase 1 stays byte-for-byte unchanged; no backfill including a pre-migration in-progress workout", async () => {
  assert.equal(
    createHash("sha256")
      .update(await readFile(new URL("20261127120000_community_v2_privacy_foundation.sql", root)))
      .digest("hex"),
    "361d52732f99e9aa1bfc666dc539934f27bf068ae6811f63cfecdaaf229dd34b",
  );
  assert.equal(await scalar("SELECT count(*)::int FROM private.community_workout_lifecycles"), 0);
  await finish(oldSession, oldSession.id);
  assert.equal(await scalar("SELECT count(*)::int FROM private.community_activity_events"), 0);
});

test("accepted before server start receives a private lifecycle receipt and safe event; self access works", async () => {
  const a = await user(),
    b = await user();
  await friends(a, b);
  const day = await plan(a),
    id = await start(a, day);
  assert.equal(await receipts(id), 1);
  assert.equal(
    await scalar(
      "SELECT count(*)::int FROM private.community_activity_events WHERE workout_session_id=$1",
      [id],
    ),
    0,
  );
  await finish(a, id);
  const e = await event(id);
  assert.ok(e);
  assert.equal((await details(a, e)).length, 1);
  assert.equal((await details(b, e)).length, 1);
  const row = (await details(b, e))[0];
  assert.deepEqual(
    Object.keys(row).sort(),
    [
      "id",
      "actor_user_id",
      "username",
      "event_type",
      "activity_date",
      "occurred_at",
      "published_at",
      "duration_seconds",
      "flame_count",
      "has_flame",
    ].sort(),
  );
  assert.doesNotMatch(
    JSON.stringify(row),
    /Private|bodyweight|note|evidence|nutrition|payment|session|sets/,
  );
  assert.equal(row.actor_user_id, a.uid);
});

for (const when of ["during", "after"])
  test(`acceptance ${when} workout never authorizes the older start, even with a backdated acceptance timestamp`, async () => {
    const a = await user(),
      b = await user(),
      day = await plan(a);
    const token = await request(a, b);
    const id = await start(a, day);
    if (when === "after") await finish(a, id);
    await rpc(b.uid, "accept_community_friend_request", [a.uid, token]);
    await db.query(
      "UPDATE public.community_relationships SET responded_at=now()-interval '1 day' WHERE request_id=$1",
      [token],
    );
    if (when === "during") await finish(a, id);
    assert.equal(await receipts(id), 0);
    await assertDenied(b, await event(id));
    assert.equal(await start(a, day).then(receipts), 1); // A genuinely new lifecycle may capture this friendship.
  });

test("resuming a workout never recaptures friendships accepted after the original start", async () => {
  const a = await user(),
    b = await user(),
    day = await plan(a);
  const id = await start(a, day);
  await friends(a, b);
  assert.equal(await start(a, day), id);
  assert.equal(await receipts(id), 0);
  await finish(a, id);
  await assertDenied(b, await event(id));
});

for (const direction of ["owner", "viewer"])
  test(`blocking by ${direction} revokes known event IDs and both flame operations`, async () => {
    const a = await user(),
      b = await user();
    await friends(a, b);
    const w = await completed(a);
    await rpc(b.uid, "set_community_flame", [w.event, true]);
    await rpc(direction === "owner" ? a.uid : b.uid, "block_community_user", [
      direction === "owner" ? b.uid : a.uid,
    ]);
    await assertDenied(b, w.event);
    // Even an inconsistent accepted relationship must not override a block.
    await db.query(
      "UPDATE public.community_relationships SET status='accepted' WHERE $1 IN(requester_id,recipient_id)",
      [a.uid],
    );
    await assertDenied(b, w.event);
  });

test("removal and a new accepted request lifecycle never restore the old receipt", async () => {
  const a = await user(),
    b = await user();
  const token = await friends(a, b);
  const w = await completed(a);
  await rpc(a.uid, "remove_community_friend", [b.uid, token]);
  await assertDenied(b, w.event);
  await friends(b, a);
  await db.query(
    "UPDATE public.community_relationships SET responded_at=now()-interval '1 day' WHERE $1 IN(requester_id,recipient_id)",
    [a.uid],
  );
  await assertDenied(b, w.event);
  const next = await rpc(a.uid, "repeat_completed_bulk_training_session", [
    w.id,
    new Date().toISOString().slice(0, 10),
  ]);
  await finish(a, next);
  assert.equal((await details(b, await event(next))).length, 1);
});

test("pending, rejected, strangers and unknown acceptance timestamps cannot gain receipts", async () => {
  const a = await user(),
    b = await user(),
    c = await user(),
    d = await user(),
    stranger = await user();
  await request(a, b);
  const token = await request(a, c);
  await rpc(c.uid, "decline_community_friend_request", [a.uid, token]);
  await friends(a, d);
  await db.query(
    "UPDATE public.community_relationships SET responded_at=NULL WHERE $1 IN(requester_id,recipient_id)",
    [d.uid],
  );
  const w = await completed(a);
  assert.equal(await receipts(w.id), 0);
  for (const u of [b, c, d, stranger]) await assertDenied(u, w.event);
});

test("first successful Finish publishes once; failed validation and rolled-back completion publish nothing", async () => {
  const a = await user(),
    day = await plan(a),
    id = await start(a, day);
  await assert.rejects(finish(a, id, false), /incomplete/i);
  assert.equal(
    await scalar(
      "SELECT count(*)::int FROM private.community_activity_events WHERE workout_session_id=$1",
      [id],
    ),
    0,
  );
  await db.exec("BEGIN");
  await finish(a, id);
  await db.exec("ROLLBACK");
  assert.equal(
    await scalar("SELECT status FROM public.bulk_training_sessions WHERE id=$1", [id]),
    "in_progress",
  );
  assert.equal(
    await scalar(
      "SELECT completion_observed_at FROM private.community_workout_lifecycles WHERE workout_session_id=$1",
      [id],
    ),
    null,
  );
  await finish(a, id);
  const first = await event(id);
  for (let i = 0; i < 3; i++) await finish(a, id);
  await db.query(
    "UPDATE public.bulk_training_sessions SET updated_at=clock_timestamp(),bodyweight_kg=72 WHERE id=$1",
    [id],
  );
  assert.equal(await event(id), first);
  assert.equal(
    await scalar(
      "SELECT count(*)::int FROM private.community_activity_events WHERE workout_session_id=$1",
      [id],
    ),
    1,
  );
});

for (const field of ["started_at", "completed_at", "workout_date"])
  test(`${field} correction retracts event/flames permanently, even if reversed`, async () => {
    const a = await user(),
      b = await user();
    await friends(a, b);
    const w = await completed(a);
    await rpc(b.uid, "set_community_flame", [w.event, true]);
    const original = (
      await db.query(
        "SELECT workout_date::text,started_at::text,completed_at::text FROM public.bulk_training_sessions WHERE id=$1",
        [w.id],
      )
    ).rows[0];
    if (field === "workout_date")
      await db.query(
        "UPDATE public.bulk_training_sessions SET workout_date=workout_date-1 WHERE id=$1",
        [w.id],
      );
    else
      await db.query(
        `UPDATE public.bulk_training_sessions SET ${field}=${field}-interval '1 second' WHERE id=$1`,
        [w.id],
      );
    assert.equal(
      await scalar("SELECT count(*)::int FROM private.community_activity_events WHERE id=$1", [
        w.event,
      ]),
      0,
    );
    assert.equal(
      await scalar("SELECT count(*)::int FROM private.community_flames WHERE event_id=$1", [
        w.event,
      ]),
      0,
    );
    assert.ok(
      await scalar(
        "SELECT retracted_at FROM private.community_workout_lifecycles WHERE workout_session_id=$1",
        [w.id],
      ),
    );
    await db.query(
      "UPDATE public.bulk_training_sessions SET workout_date=$2,started_at=$3,completed_at=$4 WHERE id=$1",
      [w.id, original.workout_date, original.started_at, original.completed_at],
    );
    await finish(a, w.id);
    await assertDenied(b, w.event);
    assert.equal(
      await scalar(
        "SELECT count(*)::int FROM private.community_activity_events WHERE workout_session_id=$1",
        [w.id],
      ),
      0,
    );
  });

test("the real owner time-correction RPC retracts, without changing workout content or history availability", async () => {
  const a = await user(),
    w = await completed(a);
  const times = (
    await db.query(
      "SELECT workout_date::text,started_at::text,completed_at::text FROM public.bulk_training_sessions WHERE id=$1",
      [w.id],
    )
  ).rows[0];
  await rpc(a.uid, "correct_completed_bulk_training_time", [
    w.id,
    times.workout_date,
    times.started_at,
    new Date(new Date(times.completed_at).getTime() + 60000).toISOString(),
    "UTC",
  ]);
  assert.equal(
    await scalar(
      "SELECT count(*)::int FROM private.community_activity_events WHERE workout_session_id=$1",
      [w.id],
    ),
    0,
  );
  assert.equal(
    (await as(a.uid, "SELECT * FROM public.bulk_training_sessions WHERE id=$1", [w.id])).rows
      .length,
    1,
  );
});

test("source deletion cascades events, flames, admission and receipts", async () => {
  const a = await user(),
    b = await user();
  await friends(a, b);
  const w = await completed(a);
  await rpc(b.uid, "set_community_flame", [w.event, true]);
  await db.query("DELETE FROM public.bulk_training_sessions WHERE id=$1", [w.id]);
  for (const table of [
    "community_workout_lifecycles",
    "community_workout_receipts",
    "community_activity_events",
  ])
    assert.equal(
      await scalar(`SELECT count(*)::int FROM private.${table} WHERE workout_session_id=$1`, [
        w.id,
      ]),
      0,
    );
  assert.equal(
    await scalar("SELECT count(*)::int FROM private.community_flames WHERE event_id=$1", [w.event]),
    0,
  );
  await assertDenied(b, w.event);
});

test("clients cannot forge admission, receipts, actor identity or source rows; anonymous is denied", async () => {
  const a = await user(),
    b = await user(),
    day = await plan(a);
  const w = await start(a, day);
  for (const role of ["authenticated", "anon"]) {
    for (const sql of [
      "SELECT private.community_capture_workout_start($1,$2)",
      "INSERT INTO private.community_workout_lifecycles VALUES($1,$2,now(),NULL,NULL)",
      "INSERT INTO private.community_workout_receipts(workout_session_id,viewer_user_id,relationship_id,request_id) VALUES($1,$2,gen_random_uuid(),gen_random_uuid())",
    ])
      await assert.rejects(as(b.uid, sql, [w, b.profile], role), /permission denied/);
  }
  await assert.rejects(rpc(b.uid, "finish_bulk_training_session", [w, true]), /not found/i);
  await assert.rejects(rpc(b.uid, "start_bulk_training_session", [day]), /not found/i);
  await assert.rejects(
    as(null, "SELECT public.list_community_activity_events()", [], "anon"),
    /permission denied/,
  );
  await assert.rejects(
    as(b.uid, "SELECT public.get_community_activity_event($1,_viewer=>$2)", [randomUUID(), a.uid]),
    /does not exist/,
  );
});

test("raw imported normalized records never publish, including direct imported completion", async () => {
  const a = await user();
  const id = await scalar(
    `INSERT INTO public.bulk_training_sessions(bulk_profile_id,plan_name_snapshot,workout_day_name_snapshot,workout_day_order_snapshot)
    VALUES($1,'Imported plan','Imported day',1) RETURNING id`,
    [a.profile],
  );
  await finish(a, id);
  assert.equal(
    await scalar(
      "SELECT count(*)::int FROM private.community_activity_events WHERE workout_session_id=$1",
      [id],
    ),
    0,
  );
  assert.equal(
    await scalar(
      "SELECT count(*)::int FROM private.community_workout_lifecycles WHERE workout_session_id=$1",
      [id],
    ),
    0,
  );
});

test("new private tables have fail-closed RLS and private helper/trigger grants", async () => {
  for (const name of ["community_workout_lifecycles", "community_workout_receipts"]) {
    assert.equal(
      await scalar("SELECT relrowsecurity FROM pg_class WHERE oid=$1::regclass", [
        "private." + name,
      ]),
      true,
    );
    for (const role of ["anon", "authenticated"])
      for (const op of ["SELECT", "INSERT", "UPDATE", "DELETE"])
        assert.equal(
          await scalar("SELECT has_table_privilege($1,$2,$3)", [role, "private." + name, op]),
          false,
        );
  }
  for (const signature of [
    "private.community_capture_workout_start(uuid,uuid)",
    "private.community_observe_workout_completion()",
  ])
    for (const role of ["anon", "authenticated", "service_role"])
      assert.equal(
        await scalar("SELECT has_function_privilege($1,$2,'EXECUTE')", [role, signature]),
        false,
      );
});

test("Legacy writes, imported completions and Planner intentions/links never publish historical activities", async () => {
  const a = await user(),
    b = await user();
  await friends(a, b);
  await db.query(
    `INSERT INTO public.bulk_workouts(bulk_profile_id,day,payload)
    VALUES($1,CURRENT_DATE-1,'{"status":"completed","type":"Chest & Back","entries":[]}'::jsonb)`,
    [a.profile],
  );
  const imported = await scalar(
    `INSERT INTO public.bulk_training_sessions(bulk_profile_id,plan_name_snapshot,workout_day_name_snapshot,
    workout_day_order_snapshot,status,started_at,completed_at)
    VALUES($1,'Imported plan','Imported day',1,'completed',now()-interval '1 hour',now()-interval '1 minute') RETURNING id`,
    [a.profile],
  );
  for (const type of ["run", "ride"])
    await db.query(
      `INSERT INTO public.planned_activities(bulk_profile_id,activity_type,planned_date,note)
    VALUES($1,$2,CURRENT_DATE,'Private planner note')`,
      [a.profile, type],
    );
  await db.query(
    `INSERT INTO public.planned_activities(bulk_profile_id,activity_type,planned_date,workout_source_type,workout_name_snapshot,workout_session_id)
    VALUES($1,'workout',CURRENT_DATE,'plan_day','Private planned workout',$2)`,
    [a.profile, imported],
  );
  assert.deepEqual((await feed(b)).events, []);
  assert.equal(
    await scalar(
      "SELECT count(*)::int FROM private.community_activity_events e JOIN public.bulk_training_sessions s ON s.id=e.workout_session_id WHERE s.bulk_profile_id=$1",
      [a.profile],
    ),
    0,
  );
});

test("explicitly repeating Legacy history admits only the NEW normalized lifecycle, never the saved Legacy source", async () => {
  const a = await user(),
    b = await user();
  await friends(a, b);
  const day = await scalar("SELECT (CURRENT_DATE-1)::text");
  await db.query(
    `INSERT INTO public.bulk_workouts(bulk_profile_id,day,payload) VALUES($1,$2,
    '{"status":"completed","type":"Chest & Back","entries":[{"exercise":"Community press","weight":20,"reps":[8,9,10]}]}'::jsonb)`,
    [a.profile, day],
  );
  assert.deepEqual((await feed(b)).events, []);
  const id = await rpc(a.uid, "repeat_legacy_bulk_workout", [
    day,
    new Date().toISOString().slice(0, 10),
  ]);
  assert.equal(await receipts(id), 1);
  assert.deepEqual((await feed(b)).events, []);
  await finish(a, id);
  assert.equal((await details(b, await event(id))).length, 1);
  assert.equal(
    await scalar("SELECT count(*)::int FROM public.bulk_workouts WHERE bulk_profile_id=$1", [
      a.profile,
    ]),
    1,
  );
});

test("failed start rolls back its admission, receipts and source; no extra captured lifecycle survives", async () => {
  const a = await user(),
    b = await user();
  await friends(a, b);
  const day = await plan(a);
  const count = await scalar("SELECT count(*)::int FROM private.community_workout_lifecycles");
  await db.exec(`CREATE FUNCTION public.test_reject_exercise() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN RAISE EXCEPTION 'fixture failure after source insertion'; END $$;
    CREATE TRIGGER test_reject_exercise BEFORE INSERT ON public.bulk_training_session_exercises
      FOR EACH ROW EXECUTE FUNCTION public.test_reject_exercise();`);
  try {
    await assert.rejects(start(a, day), /fixture failure/);
  } finally {
    await db.exec(
      "DROP TRIGGER test_reject_exercise ON public.bulk_training_session_exercises; DROP FUNCTION public.test_reject_exercise()",
    );
  }
  assert.equal(
    await scalar("SELECT count(*)::int FROM private.community_workout_lifecycles"),
    count,
  );
  assert.equal(
    await scalar(
      "SELECT count(*)::int FROM public.bulk_training_sessions WHERE bulk_profile_id=$1",
      [a.profile],
    ),
    0,
  );
  const id = await start(a, day);
  assert.equal(await receipts(id), 1);
});

test("ambiguous completion timing fails closed without breaking Finish or permitting retry publication", async () => {
  const a = await user(),
    day = await plan(a),
    id = await start(a, day);
  // Trusted fixture simulates a corrupt future timestamp; clients cannot write it.
  await db.query(
    "UPDATE public.bulk_training_sessions SET started_at=now()+interval '1 day' WHERE id=$1",
    [id],
  );
  await finish(a, id);
  await finish(a, id);
  assert.equal(
    await scalar("SELECT status FROM public.bulk_training_sessions WHERE id=$1", [id]),
    "completed",
  );
  assert.equal(
    await scalar(
      "SELECT count(*)::int FROM private.community_activity_events WHERE workout_session_id=$1",
      [id],
    ),
    0,
  );
});

test("account switches cannot reuse receipts; current graph and finite acceptance remain necessary", async () => {
  const a = await user(),
    b = await user(),
    c = await user();
  await friends(a, b);
  const w = await completed(a);
  assert.equal((await details(b, w.event)).length, 1);
  await assertDenied(c, w.event);
  assert.equal((await details(b, w.event)).length, 1);
  await db.query(
    "UPDATE public.community_relationships SET responded_at='infinity' WHERE $1 IN(requester_id,recipient_id)",
    [a.uid],
  );
  await assertDenied(b, w.event);
  assert.equal((await details(a, w.event)).length, 1);
});

test("many-friend capture is set based; known-ID and viewer receipt lookups use indexes", async (t) => {
  const a = await user(),
    day = await plan(a);
  // Bulk trusted graph fixture avoids request rate limits; actual admission/Finish/read RPCs run below.
  const friendsCount = 1000;
  const ids = (
    await db.query(
      "INSERT INTO auth.users SELECT gen_random_uuid() FROM generate_series(1,$1) RETURNING id",
      [friendsCount],
    )
  ).rows.map((r) => r.id);
  await db.query(
    "INSERT INTO public.profiles(id,username) SELECT id,'f_'||substr(replace(id::text,'-',''),1,17) FROM auth.users WHERE id=ANY($1::uuid[])",
    [ids],
  );
  await db.query(
    `INSERT INTO public.community_relationships(requester_id,recipient_id,request_id,status,responded_at)
    SELECT $1,id,gen_random_uuid(),'accepted',now() FROM auth.users WHERE id=ANY($2::uuid[])`,
    [a.uid, ids],
  );
  const began = performance.now(),
    id = await start(a, day),
    elapsed = performance.now() - began;
  assert.equal(await receipts(id), friendsCount);
  await finish(a, id);
  const e = await event(id);
  assert.equal((await details({ uid: ids[0] }, e)).length, 1);
  await db.exec(
    "ANALYZE private.community_workout_receipts; ANALYZE private.community_workout_lifecycles; ANALYZE private.community_activity_events",
  );
  for (const [label, sql, args] of [
    [
      "known event receipt",
      "SELECT * FROM private.community_workout_receipts WHERE workout_session_id=$1 AND viewer_user_id=$2",
      [id, ids[0]],
    ],
    [
      "viewer sessions",
      "SELECT workout_session_id FROM private.community_workout_receipts WHERE viewer_user_id=$1",
      [ids[0]],
    ],
  ]) {
    const plan = await scalar("EXPLAIN (ANALYZE,BUFFERS,FORMAT JSON) " + sql, args);
    assert.match(JSON.stringify(plan), /Index (Only )?Scan|Bitmap Index Scan/);
    t.diagnostic(label + ": " + JSON.stringify(plan[0].Plan));
  }
  // Inspect the real authorized view, not an unrestricted raw-source proxy.
  await db.query("SELECT set_config('request.jwt.claim.sub',$1,false)", [ids[0]]);
  const feedPlan = await scalar(
    "EXPLAIN (ANALYZE,BUFFERS,FORMAT JSON) SELECT * FROM private.community_workout_event_details ORDER BY published_at DESC,id DESC LIMIT 21",
  );
  await service();
  t.diagnostic("authorized feed plan: " + JSON.stringify(feedPlan[0].Plan));
  t.diagnostic(
    `1000-friend start + snapshot RPC: ${elapsed.toFixed(2)} ms in isolated PGlite (not a production latency claim)`,
  );
  const page = await feed({ uid: ids[0] });
  assert.equal(page.events.length, 1);
});

test("a failure after publication rolls back source completion, event and lifecycle observation together", async () => {
  const a = await user(),
    day = await plan(a),
    id = await start(a, day);
  await db.exec(`CREATE FUNCTION public.test_reject_completion() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN RAISE EXCEPTION 'fixture failure after publication'; END $$;
    CREATE TRIGGER z_test_reject_completion AFTER UPDATE ON public.bulk_training_sessions
      FOR EACH ROW EXECUTE FUNCTION public.test_reject_completion();`);
  try {
    await assert.rejects(finish(a, id), /fixture failure/);
  } finally {
    await db.exec(
      "DROP TRIGGER z_test_reject_completion ON public.bulk_training_sessions; DROP FUNCTION public.test_reject_completion()",
    );
  }
  assert.equal(
    await scalar("SELECT status FROM public.bulk_training_sessions WHERE id=$1", [id]),
    "in_progress",
  );
  assert.equal(
    await scalar(
      "SELECT completion_observed_at FROM private.community_workout_lifecycles WHERE workout_session_id=$1",
      [id],
    ),
    null,
  );
  assert.equal(
    await scalar(
      "SELECT count(*)::int FROM private.community_activity_events WHERE workout_session_id=$1",
      [id],
    ),
    0,
  );
  await finish(a, id);
  assert.ok(await event(id));
});

test("membership-authorized noncanonical owner can still start and finish privately without Community admission", async () => {
  const { owner, caller, viewer, day, baselineId } = membershipOnlyStart;
  assert.equal(
    await scalar("SELECT status FROM public.bulk_training_sessions WHERE id=$1", [baselineId]),
    "completed",
  );
  assert.deepEqual(
    (
      await db.query(
        `SELECT m.user_id=$2::uuid AND m.role='owner' AS workout_authorized,
          p.owner_id=$2::uuid AS canonical_owner
        FROM public.bulk_profiles p JOIN public.bulk_members m ON m.bulk_profile_id=p.id
        WHERE p.id=$1 AND m.user_id=$2`,
        [owner.profile, caller.uid],
      )
    ).rows,
    [{ workout_authorized: true, canonical_owner: false }],
  );
  // The canonical owner without owner membership still fails the unchanged RPC guard.
  await assert.rejects(rpc(owner.uid, "start_bulk_training_session", [day]), /not found/i);
  const id = await rpc(caller.uid, "start_bulk_training_session", [day]);
  assert.notEqual(id, baselineId);
  assert.equal(
    await scalar("SELECT status FROM public.bulk_training_sessions WHERE id=$1", [id]),
    "in_progress",
  );
  for (const phase of ["start", "finish"]) {
    if (phase === "finish") await finish(caller, id);
    for (const table of [
      "community_workout_lifecycles",
      "community_workout_receipts",
      "community_activity_events",
    ])
      assert.equal(
        await scalar(`SELECT count(*)::int FROM private.${table} WHERE workout_session_id=$1`, [
          id,
        ]),
        0,
        `${phase}: ${table} must remain empty for this private session`,
      );
  }
  assert.equal(
    await scalar("SELECT status FROM public.bulk_training_sessions WHERE id=$1", [id]),
    "completed",
  );
  assert.deepEqual((await feed(caller)).events, []);
  assert.deepEqual((await feed(viewer)).events, []);
});

test("relationship receipt lookup uses its leading index and relationship deletion still cascades", async (t) => {
  const a = await user(),
    b = await user();
  await friends(a, b);
  const w = await completed(a);
  const relationship = await scalar(
    "SELECT relationship_id FROM private.community_workout_receipts WHERE workout_session_id=$1 AND viewer_user_id=$2",
    [w.id, b.uid],
  );
  await db.exec("ANALYZE private.community_workout_receipts");
  const plan = await scalar(
    "EXPLAIN (ANALYZE,BUFFERS,FORMAT JSON) SELECT * FROM private.community_workout_receipts WHERE relationship_id=$1",
    [relationship],
  );
  assert.match(JSON.stringify(plan), /community_workout_receipts_relationship_idx/);
  assert.equal(plan[0].Plan["Actual Rows"], 1);
  t.diagnostic("relationship receipt lookup: " + JSON.stringify(plan[0].Plan));
  for (const name of [
    "community_workout_receipts_pkey",
    "community_workout_receipts_viewer_idx",
    "community_workout_receipts_relationship_idx",
  ])
    assert.ok(await scalar("SELECT to_regclass($1)", ["private." + name]));
  await db.query("DELETE FROM public.community_relationships WHERE id=$1", [relationship]);
  assert.equal(await receipts(w.id), 0);
  assert.equal(await event(w.id), w.event);
  assert.equal((await details(a, w.event)).length, 1);
  await assertDenied(b, w.event);
});

// A withheld completion still saves normally. Retrying or correcting its date/time
// to the trusted UTC start afterwards must never turn it into a published event.
async function assertDateWithheld(a, id, recordedDate) {
  await finish(a, id);
  assert.deepEqual(
    (
      await db.query(
        "SELECT status,workout_date::text FROM public.bulk_training_sessions WHERE id=$1",
        [id],
      )
    ).rows,
    [{ status: "completed", workout_date: recordedDate }],
  );
  const unpublished = async () =>
    assert.equal(
      await scalar(
        "SELECT count(*)::int FROM private.community_activity_events WHERE workout_session_id=$1",
        [id],
      ),
      0,
    );
  await unpublished();
  assert.ok(
    await scalar(
      "SELECT completion_observed_at FROM private.community_workout_lifecycles WHERE workout_session_id=$1",
      [id],
    ),
  );
  await finish(a, id);
  await unpublished();
  const times = (
    await db.query(
      `SELECT (l.start_observed_at AT TIME ZONE 'UTC')::date::text AS utc_date,
    l.start_observed_at::text AS start,s.completed_at::text AS end
    FROM private.community_workout_lifecycles l JOIN public.bulk_training_sessions s ON s.id=l.workout_session_id
    WHERE s.id=$1`,
      [id],
    )
  ).rows[0];
  await rpc(a.uid, "correct_completed_bulk_training_time", [
    id,
    times.utc_date,
    times.start,
    times.end,
    "UTC",
  ]);
  assert.ok(
    await scalar(
      "SELECT retracted_at FROM private.community_workout_lifecycles WHERE workout_session_id=$1",
      [id],
    ),
  );
  await finish(a, id);
  await unpublished();
}

for (const offset of [-1, 0, 1])
  test(`date-aware start with UTC day offset ${offset} finishes successfully and ${offset === 0 ? "publishes" : "stays private"}`, async () => {
    const a = await user(),
      b = await user();
    await friends(a, b);
    const day = await plan(a);
    const date = await scalar("SELECT (CURRENT_DATE+$1::integer)::text", [offset]);
    const id = await rpc(a.uid, "start_bulk_training_session_for_date", [day, date]);
    assert.equal(await receipts(id), 1);
    if (offset === 0) {
      await finish(a, id);
      const e = await event(id);
      assert.equal((await feed(b)).events.find((row) => row.id === e).activity_date, date);
      assert.equal(
        await scalar(
          "SELECT workout_date=(l.start_observed_at AT TIME ZONE 'UTC')::date FROM public.bulk_training_sessions s JOIN private.community_workout_lifecycles l ON l.workout_session_id=s.id WHERE s.id=$1",
          [id],
        ),
        true,
      );
    } else {
      await assertDateWithheld(a, id, date);
      assert.deepEqual((await feed(b)).events, []);
    }
  });

for (const kind of ["normalized", "Legacy"])
  for (const offset of [-1, 1])
    test(`${kind} repeat with selected ${offset < 0 ? "previous" : "future"} day remains private after Finish, retry and correction`, async () => {
      const a = await user(),
        b = await user();
      await friends(a, b);
      const date = await scalar("SELECT (CURRENT_DATE+$1::integer)::text", [offset]);
      let id;
      if (kind === "normalized") {
        const source = await completed(a);
        id = await rpc(a.uid, "repeat_completed_bulk_training_session", [source.id, date]);
        assert.equal(await event(source.id), source.event);
      } else {
        const sourceDate = await scalar("SELECT (CURRENT_DATE-2)::text");
        await db.query(
          `INSERT INTO public.bulk_workouts(bulk_profile_id,day,payload) VALUES($1,$2,
      '{"status":"completed","type":"Chest & Back","entries":[{"exercise":"Community press","weight":20,"reps":[8,9,10]}]}'::jsonb)`,
          [a.profile, sourceDate],
        );
        id = await rpc(a.uid, "repeat_legacy_bulk_workout", [sourceDate, date]);
        assert.equal(
          await scalar(
            "SELECT count(*)::int FROM public.bulk_workouts WHERE bulk_profile_id=$1 AND day=$2",
            [a.profile, sourceDate],
          ),
          1,
        );
      }
      assert.equal(await receipts(id), 1);
      await assertDateWithheld(a, id, date);
    });

// Trusted fixture time travel only: model a server start at a fixed instant while
// leaving production RPCs and the publication trigger unchanged. No client can
// update these private observations or rewrite the friendship receipt.
async function simulateStartInstant(a, id, instant, recordedDate) {
  await db.query(
    "UPDATE public.bulk_training_sessions SET started_at=$2,workout_date=$3 WHERE id=$1",
    [id, instant, recordedDate],
  );
  await db.query(
    "UPDATE private.community_workout_lifecycles SET start_observed_at=$2 WHERE workout_session_id=$1",
    [id, instant],
  );
  await db.query(
    `UPDATE public.community_relationships SET responded_at=$2::timestamptz-interval '1 hour'
    WHERE id IN (SELECT relationship_id FROM private.community_workout_receipts WHERE workout_session_id=$1)`,
    [id, instant],
  );
}

for (const [zone, instant, localDate, eligible] of [
  ["UTC", "2026-01-15T23:30:00Z", "2026-01-15", true],
  ["America/Los_Angeles", "2026-01-15T00:30:00Z", "2026-01-14", false],
  ["Pacific/Kiritimati", "2026-01-15T23:30:00Z", "2026-01-16", false],
  ["Europe/Stockholm", "2026-01-15T23:30:00Z", "2026-01-16", false],
])
  test(`${zone} local/UTC date boundary uses the observed UTC start day; publication=${eligible}`, async () => {
    const a = await user(),
      b = await user();
    await friends(a, b);
    const day = await plan(a),
      id = await start(a, day);
    assert.equal(
      await scalar("SELECT ($1::timestamptz AT TIME ZONE $2)::date::text", [instant, zone]),
      localDate,
    );
    await simulateStartInstant(a, id, instant, localDate);
    // Deliberately change the DB timezone too: it must not authorize a mismatched
    // date by casting the trusted timestamptz in the session's local timezone.
    await db.exec(`SET TIME ZONE '${zone}'`);
    try {
      if (eligible) {
        await finish(a, id);
        const e = await event(id);
        assert.equal((await feed(b)).events.find((row) => row.id === e).activity_date, localDate);
      } else await assertDateWithheld(a, id, localDate);
    } finally {
      await db.exec("SET TIME ZONE 'UTC'");
    }
  });

test("editing the source start to match a historical date cannot substitute for the trusted observed start", async () => {
  const a = await user(),
    b = await user();
  await friends(a, b);
  const day = await plan(a);
  const date = await scalar("SELECT (CURRENT_DATE-1)::text");
  const id = await rpc(a.uid, "start_bulk_training_session_for_date", [day, date]);
  await db.query(
    "UPDATE public.bulk_training_sessions SET started_at=started_at-interval '1 day' WHERE id=$1",
    [id],
  );
  assert.equal(
    await scalar(
      "SELECT workout_date=(started_at AT TIME ZONE 'UTC')::date FROM public.bulk_training_sessions WHERE id=$1",
      [id],
    ),
    true,
  );
  await assertDateWithheld(a, id, date);
  assert.deepEqual((await feed(b)).events, []);
});

test("completion on a later UTC day compares the recorded date with START, not Finish", async () => {
  const a = await user(),
    b = await user();
  await friends(a, b);
  const day = await plan(a),
    id = await start(a, day);
  const startInstant = "2026-01-15T23:30:00Z",
    date = "2026-01-15";
  await simulateStartInstant(a, id, startInstant, date);
  await finish(a, id);
  const e = await event(id);
  assert.equal(
    await scalar(
      "SELECT (completed_at AT TIME ZONE 'UTC')::date>workout_date FROM public.bulk_training_sessions WHERE id=$1",
      [id],
    ),
    true,
  );
  assert.equal((await feed(b)).events.find((row) => row.id === e).activity_date, date);
});
