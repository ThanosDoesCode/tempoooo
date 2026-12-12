import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID, createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";

const db = new PGlite();
const root = new URL("../supabase/migrations/", import.meta.url);
const migration = "20261212120000_community_recognition.sql";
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
    await db.exec(await readFile(new URL(file, root), "utf8"));
    if (file === "20260906180000_public_bulk_workout_sessions.sql")
      await db.exec(`INSERT INTO public.bulk_exercises(id,slug,name,primary_muscle,equipment,movement_pattern,is_system)
      VALUES('system:community-test','community-test','Community press','chest',ARRAY['barbell'],'horizontal_push',true)`);
  }
});
after(() => db.close());
const zone = "UTC";
async function preview(a, ch, code = "running.first-steps", disclosure = "generic") {
  return rpc(a.uid, "preview_community_recognition", [code, ch, zone, disclosure]);
}
const publish = (a, p, token = randomUUID()) =>
  rpc(a.uid, "publish_community_recognition", [p.intent_id, token]);
const v3 = (a, ride = true, recognition = true) =>
  rpc(a.uid, "list_community_activity_events_v3", [null, null, 20, ride, recognition]);
const withdraw = (a, e, token = randomUUID()) =>
  rpc(a.uid, "withdraw_community_recognition", [e, token]);
async function enabled(value = true) {
  await db.query("UPDATE private.community_recognition_capability SET enabled=$1", [value]);
}
async function eligible({ km = 5, type = "run" } = {}) {
  const a = await user(),
    ch = await challenge(a);
  await log(a, ch, { km, type });
  return { a, ch };
}
async function recognition(a, id) {
  return rpc(a.uid, "get_community_activity_event_v3", [id]);
}
async function noAccess(a, id) {
  assert.equal(await recognition(a, id), null);
  assert.ok(!(await v3(a)).events.some((e) => e.id === id));
  for (const val of [true, false])
    await assert.rejects(rpc(a.uid, "set_community_flame", [id, val]), /unavailable/);
}

test("backend creation is OFF by default; source logging never publishes recognition", async () => {
  const { a, ch } = await eligible();
  assert.equal(await scalar("SELECT enabled FROM private.community_recognition_capability"), false);
  await assert.rejects(preview(a, ch), /not available/);
  assert.equal(await scalar("SELECT count(*)::int FROM private.community_recognition_posts"), 0);
  await enabled();
});
test("server catalogue exactly matches all 12 committed endurance definitions", async () => {
  const ts = await import("typescript");
  const source = await readFile(
    new URL("../src/lib/achievement-catalogue.ts", import.meta.url),
    "utf8",
  );
  const js = ts.default.transpileModule(source, {
    compilerOptions: { module: ts.default.ModuleKind.ESNext },
  }).outputText;
  const { ACHIEVEMENTS } = await import(
    "data:text/javascript;base64," + Buffer.from(js).toString("base64")
  );
  const rows = (
    await db.query(
      "SELECT code,name,kind,threshold::float8,unit FROM private.community_recognition_catalogue ORDER BY code",
    )
  ).rows;
  assert.deepEqual(
    rows,
    ACHIEVEMENTS.filter((a) => ["running", "cycling"].includes(a.category))
      .map((a) => ({
        code: a.id,
        name: a.name,
        kind: a.category === "running" ? "run" : "ride",
        threshold: a.threshold,
        unit: a.unit,
      }))
      .sort((a, b) => a.code.localeCompare(b.code)),
  );
});
test("generic consent is exact, private, share-time audience; v1/v2 never return recognition", async () => {
  const { a, ch } = await eligible();
  const b = await user(),
    late = await user();
  const p = await preview(a, ch);
  assert.deepEqual(p.preview, { disclosure: "generic", copy: "Shared a fitness milestone" });
  assert.equal(
    await scalar(
      "SELECT count(*)::int FROM private.community_recognition_posts WHERE owner_id=$1",
      [a.uid],
    ),
    0,
  );
  await accepted(a, b, { old: false });
  const result = await publish(a, p);
  assert.equal(result.state, "active");
  const e = await recognition(b, result.event_id);
  assert.deepEqual(
    Object.keys(e).sort(),
    [
      "id",
      "actor_user_id",
      "username",
      "event_type",
      "published_at",
      "disclosure",
      "copy",
      "flame_count",
      "has_flame",
    ].sort(),
  );
  assert.ok(Date.parse(e.published_at) > Date.parse(p.expires_at) - 10 * 60000 - 1000);
  assert.ok(!(await feed(b)).events.some((x) => x.id === e.id));
  assert.ok(!(await mixed(b)).events.some((x) => x.id === e.id));
  await accepted(a, late, { old: false });
  await noAccess(late, e.id);
  await rpc(b.uid, "set_community_flame", [e.id, true]);
  await rpc(b.uid, "set_community_flame", [e.id, true]);
  assert.equal((await recognition(b, e.id)).flame_count, 1);
  await rpc(b.uid, "set_community_flame", [e.id, false]);
  assert.equal((await recognition(b, e.id)).flame_count, 0);
});
test("named preview parity, raw thresholds and unsupported catalogue rejection", async () => {
  const { a, ch } = await eligible({ km: 24.99 });
  await assert.rejects(preview(a, ch, "running.finding-pace"), /not available/);
  await log(a, ch, { km: 0.01 });
  const p = await preview(a, ch, "running.finding-pace", "named");
  const { event_id } = await publish(a, p);
  const e = await recognition(a, event_id);
  for (const [key, val] of Object.entries(p.preview)) assert.deepEqual(e[key], val);
  assert.equal(e.threshold, 25);
  assert.equal(e.name, "Finding pace");
  for (const code of ["strength.first-rep", "consistency.discipline", "forged"])
    await assert.rejects(preview(a, ch, code), /Unsupported/);
  const ride = await eligible({ type: "cycle", km: 50 });
  const r = await preview(ride.a, ride.ch, "cycling.on-wheels", "named");
  assert.equal(r.preview.threshold, 50);
  assert.equal(r.preview.category, "ride");
});
test("intent expiry, five outstanding intents and owner-scoped opportunistic cleanup", async () => {
  const { a, ch } = await eligible();
  const intents = [];
  for (let i = 0; i < 5; i++) intents.push(await preview(a, ch));
  await assert.rejects(preview(a, ch), /Too many/);
  await db.query(
    "UPDATE private.community_recognition_intents SET expires_at=now()-interval '1 second' WHERE id=$1",
    [intents[0].intent_id],
  );
  await assert.rejects(publish(a, intents[0]), /expired/);
  await preview(a, ch);
  assert.equal(
    await scalar(
      "SELECT count(*)::int FROM private.community_recognition_intents WHERE owner_id=$1",
      [a.uid],
    ),
    5,
  );
  const other = await user();
  await assert.rejects(publish(other, intents[1]), /unavailable/);
});
test("idempotency survives kill switch and withdrawal; claim uniqueness ignores disclosure and cutoff", async () => {
  const { a, ch } = await eligible(),
    p = await preview(a, ch),
    alt = await preview(a, ch, "running.first-steps", "named");
  const token = randomUUID(),
    result = await publish(a, p, token);
  await enabled(false);
  assert.deepEqual(await publish(a, p, token), result);
  await assert.rejects(publish(a, alt), /not available/);
  await assert.rejects(preview(a, ch), /not available/);
  await withdraw(a, result.event_id);
  assert.equal((await publish(a, p, token)).state, "withdrawn");
  assert.equal(
    (await rpc(a.uid, "community_recognition_status", ["running.first-steps", ch])).state,
    "withdrawn",
  );
  await enabled();
  await assert.rejects(publish(a, alt, token), /token already used/);
  await assert.rejects(publish(a, alt), /unique|duplicate/);
  await assert.rejects(preview(a, ch), /already shared/);
  await noAccess(a, result.event_id);
});
test("source correction retracts permanently, deletes flames and preserves private activity", async () => {
  const { a, ch } = await eligible({ km: 25 }),
    b = await user();
  await accepted(a, b);
  const p = await preview(a, ch, "running.finding-pace");
  const result = await publish(a, p);
  await rpc(b.uid, "set_community_flame", [result.event_id, true]);
  const source = await scalar("SELECT id FROM public.challenge_activities WHERE challenge_id=$1", [
    ch,
  ]);
  await as(a.uid, "UPDATE public.challenge_activities SET distance_km=24.99 WHERE id=$1", [source]);
  await noAccess(a, result.event_id);
  await noAccess(b, result.event_id);
  assert.equal(
    await scalar("SELECT count(*)::int FROM private.community_flames WHERE event_id=$1", [
      result.event_id,
    ]),
    0,
  );
  await as(a.uid, "UPDATE public.challenge_activities SET distance_km=25 WHERE id=$1", [source]);
  await noAccess(a, result.event_id);
  assert.equal(
    await scalar("SELECT count(*)::int FROM public.challenge_activities WHERE id=$1", [source]),
    1,
  );
});
test("membership loss permanently retracts even after restoration; metadata and deletion revoke", async () => {
  const { a, ch } = await eligible(),
    p = await preview(a, ch),
    post = await publish(a, p);
  await db.query("DELETE FROM public.challenge_members WHERE user_id=$1 AND challenge_id=$2", [
    a.uid,
    ch,
  ]);
  await db.query("INSERT INTO public.challenge_members(challenge_id,user_id) VALUES($1,$2)", [
    ch,
    a.uid,
  ]);
  await noAccess(a, post.event_id);
  const next = await eligible(),
    post2 = await publish(next.a, await preview(next.a, next.ch));
  await db.query("UPDATE public.challenges SET start_date=start_date-1 WHERE id=$1", [next.ch]);
  await noAccess(next.a, post2.event_id);
});
test("remove/re-friend and bilateral blocking deny known-ID reads and both flame operations", async () => {
  for (const reverse of [false, true]) {
    const { a, ch } = await eligible(),
      b = await user();
    const token = randomUUID();
    await accepted(reverse ? b : a, reverse ? a : b, { token });
    const post = await publish(a, await preview(a, ch));
    await rpc(a.uid, "remove_community_friend", [b.uid, token]);
    await noAccess(b, post.event_id);
    await accepted(reverse ? a : b, reverse ? b : a, { token, old: false });
    await noAccess(b, post.event_id);
  }
  for (const reverse of [false, true]) {
    const { a, ch } = await eligible(),
      b = await user();
    await accepted(a, b);
    const post = await publish(a, await preview(a, ch));
    await rpc((reverse ? b : a).uid, "block_community_user", [(reverse ? a : b).uid]);
    await noAccess(b, post.event_id);
  }
});
test("anonymous, forged owner and direct private writers are denied", async () => {
  const { a, ch } = await eligible(),
    b = await user(),
    p = await preview(a, ch),
    post = await publish(a, p);
  await assert.rejects(
    rpc(null, "community_recognition_status", ["running.first-steps", ch]),
    /authenticated/,
  );
  await assert.rejects(withdraw(b, post.event_id), /unavailable/);
  for (const table of ["posts", "receipts", "intents", "requests", "capability", "catalogue"])
    await assert.rejects(
      as(a.uid, `SELECT * FROM private.community_recognition_${table}`),
      /permission denied/,
    );
  await assert.rejects(
    as(a.uid, "SELECT private.community_recognition_actor()"),
    /permission denied/,
  );
});
test("capability filtering precedes pagination; exact cursor and withdrawn cursor remain usable", async () => {
  const { a, ch } = await eligible({ km: 1000 });
  const posts = [];
  for (const code of ["running.first-steps", "running.finding-pace", "running.road-runner"])
    posts.push(await publish(a, await preview(a, ch, code)));
  const hidden = await v3(a, false, false);
  assert.ok(hidden.events.every((e) => e.event_type === "workout"));
  const first = await rpc(a.uid, "list_community_activity_events_v3", [null, null, 1, false, true]);
  assert.equal(first.events.length, 1);
  assert.ok(first.next_cursor);
  await withdraw(a, first.events[0].id);
  const next = await rpc(a.uid, "list_community_activity_events_v3", [
    first.next_cursor.published_at,
    first.next_cursor.id,
    1,
    false,
    true,
  ]);
  assert.equal(next.events.length, 1);
  assert.notEqual(next.events[0].id, first.events[0].id);
});

const catalogue = [
  ["running.first-steps", 1, "runs"],
  ["running.finding-pace", 25, "km"],
  ["running.road-runner", 100, "km"],
  ["running.going-further", 250, "km"],
  ["running.endurance", 500, "km"],
  ["running.thousand-club", 1000, "km"],
  ["cycling.first-ride", 1, "rides"],
  ["cycling.on-wheels", 50, "km"],
  ["cycling.explorer", 250, "km"],
  ["cycling.long-road", 500, "km"],
  ["cycling.road-veteran", 1000, "km"],
  ["cycling.tour-legend", 5000, "km"],
];
for (const [code, threshold, unit] of catalogue)
  for (const offset of [-0.01, 0, 0.01])
    test(`${code}: exact raw threshold ${offset}`, async () => {
      const a = await user(),
        ch = await challenge(a),
        type = code.startsWith("running") ? "run" : "cycle";
      let km = unit === "km" ? threshold + offset : offset < 0 ? 0 : 1;
      while (km > 0) {
        const part = Math.min(1000, km);
        await log(a, ch, { type, km: part });
        km = Number((km - part).toFixed(2));
      }
      if (offset < 0) await assert.rejects(preview(a, ch, code), /not available/);
      else {
        const p = await preview(a, ch, code, "named");
        assert.equal(p.preview.threshold, threshold);
        const post = await publish(a, p);
        assert.equal(post.state, "active");
      }
    });
test("current Challenge ambiguity, foreign scope and unknown timezone fail closed", async () => {
  const { a, ch } = await eligible(),
    b = await user();
  await assert.rejects(preview(b, ch), /unavailable/);
  await assert.rejects(
    rpc(a.uid, "preview_community_recognition", [
      "running.first-steps",
      ch,
      "Not/AZone",
      "generic",
    ]),
    /timezone/,
  );
  const second = await challenge(a);
  await db.query("UPDATE public.challenge_members SET joined_at=$1 WHERE user_id=$2", [
    new Date().toISOString(),
    a.uid,
  ]);
  await assert.rejects(preview(a, ch), /ambiguous/);
  await assert.rejects(preview(a, second), /ambiguous/);
});
test("stale preview day, stale scope and changed public claim reject confirmation", async () => {
  for (const field of ["as_of", "range_start", "preview"]) {
    const { a, ch } = await eligible(),
      p = await preview(a, ch);
    const assignment =
      field === "preview"
        ? `preview=jsonb_build_object('disclosure','named','name','FORGED')`
        : `${field}=${field}-1`;
    await db.query(`UPDATE private.community_recognition_intents SET ${assignment} WHERE id=$1`, [
      p.intent_id,
    ]);
    await assert.rejects(publish(a, p), /changed or expired/);
    assert.equal(
      await scalar(
        "SELECT count(*)::int FROM private.community_recognition_posts WHERE owner_id=$1",
        [a.uid],
      ),
      0,
    );
  }
});
test("ordinary improvements and private-note corrections preserve the consented threshold claim", async () => {
  const { a, ch } = await eligible({ km: 25 }),
    p = await preview(a, ch, "running.finding-pace");
  await log(a, ch, { km: 1 }); // Changed totals alone do not stale consent.
  const post = await publish(a, p),
    source = await scalar(
      "SELECT id FROM public.challenge_activities WHERE challenge_id=$1 LIMIT 1",
      [ch],
    );
  await as(a.uid, "UPDATE public.challenge_activities SET note='PRIVATE CHANGE' WHERE id=$1", [
    source,
  ]);
  assert.ok(await recognition(a, post.event_id));
  await log(a, ch, { km: 10 });
  assert.ok(await recognition(a, post.event_id));
});
test("source deletion and transaction rollback preserve atomic claim state", async () => {
  const { a, ch } = await eligible(),
    post = await publish(a, await preview(a, ch));
  const source = await scalar("SELECT id FROM public.challenge_activities WHERE challenge_id=$1", [
    ch,
  ]);
  await db.exec("BEGIN");
  await as(a.uid, "DELETE FROM public.challenge_activities WHERE id=$1", [source]);
  assert.equal(
    await scalar("SELECT state FROM private.community_recognition_posts WHERE event_id=$1", [
      post.event_id,
    ]),
    "retracted",
  );
  await db.exec("ROLLBACK");
  assert.ok(await recognition(a, post.event_id));
  await as(a.uid, "DELETE FROM public.challenge_activities WHERE id=$1", [source]);
  await noAccess(a, post.event_id);
});
test("publication rollback leaves intent reusable and no audience/event/request half-state", async () => {
  const { a, ch } = await eligible(),
    p = await preview(a, ch),
    token = randomUUID();
  await db.exec("BEGIN");
  const first = await publish(a, p, token);
  await db.exec("ROLLBACK");
  assert.equal(
    await scalar(
      "SELECT count(*)::int FROM private.community_recognition_requests WHERE owner_id=$1",
      [a.uid],
    ),
    0,
  );
  assert.equal(
    await scalar("SELECT count(*)::int FROM private.community_activity_events WHERE id=$1", [
      first.event_id,
    ]),
    0,
  );
  assert.equal((await publish(a, p, token)).state, "active");
});
test("account erasure cascades consent, intents, requests, receipts and events", async () => {
  const { a, ch } = await eligible(),
    b = await user();
  await accepted(a, b);
  const p = await preview(a, ch),
    post = await publish(a, p);
  await db.query("DELETE FROM auth.users WHERE id=$1", [a.uid]);
  for (const table of ["posts", "intents", "requests"])
    assert.equal(
      await scalar(
        `SELECT count(*)::int FROM private.community_recognition_${table} WHERE owner_id=$1`,
        [a.uid],
      ),
      0,
    );
  assert.equal(
    await scalar("SELECT count(*)::int FROM private.community_activity_events WHERE id=$1", [
      post.event_id,
    ]),
    0,
  );
});
test("no-post recording path does no recognition aggregate; grouped source lookup query plan is recorded", async (t) => {
  const { a, ch } = await eligible({ km: 25 });
  const sql = await scalar(
    "SELECT pg_get_functiondef('private.community_revalidate_recognition(uuid)'::regprocedure)",
  );
  assert.ok(sql.indexOf("IF NOT EXISTS") < sql.indexOf("WITH scopes"));
  const plan = (
    await db.query(
      "EXPLAIN (ANALYZE,FORMAT TEXT) SELECT activity_type,sum(distance_km) FROM public.challenge_activities WHERE challenge_id=$1 AND user_id=$2 AND activity_date BETWEEN CURRENT_DATE-2 AND CURRENT_DATE GROUP BY activity_type",
      [ch, a.uid],
    )
  ).rows;
  t.diagnostic(plan.map((x) => x["QUERY PLAN"]).join("\n"));
});

test("representative local recording and grouped validation measurements (PGlite, not PostgreSQL concurrency)", async (t) => {
  const a = await user(),
    ch = await challenge(a);
  const started = performance.now();
  await as(
    a.uid,
    `INSERT INTO public.challenge_activities(challenge_id,user_id,activity_type,distance_km,duration_seconds,activity_date,evidence_path)
 SELECT $1,$2,'run',1,300,private.challenge_today($1),'PRIVATE' FROM generate_series(1,2000)`,
    [ch, a.uid],
  );
  const insertMs = performance.now() - started;
  const source = await scalar(
    "SELECT id FROM public.challenge_activities WHERE challenge_id=$1 LIMIT 1",
    [ch],
  );
  let at = performance.now();
  await as(a.uid, "UPDATE public.challenge_activities SET note='private measurement' WHERE id=$1", [
    source,
  ]);
  const noPostMs = performance.now() - at;
  at = performance.now();
  await as(a.uid, "UPDATE public.challenge_activities SET distance_km=1.01 WHERE id=$1", [source]);
  const noPostPredicateMs = performance.now() - at;
  for (const [code] of catalogue.filter(([code]) => code.startsWith("running")))
    await publish(a, await preview(a, ch, code));
  at = performance.now();
  await as(a.uid, "UPDATE public.challenge_activities SET distance_km=0.99 WHERE id=$1", [source]);
  const sixClaimsMs = performance.now() - at;
  t.diagnostic(
    JSON.stringify({
      activities: 2000,
      claims: 6,
      insertMs,
      noPostNoteUpdateMs: noPostMs,
      noPostPredicateDistanceUpdateMs: noPostPredicateMs,
      groupedSixClaimCorrectionMs: sixClaimsMs,
    }),
  );
  const plan = (
    await db.query(
      "EXPLAIN (ANALYZE,FORMAT TEXT) SELECT activity_type,sum(distance_km) FROM public.challenge_activities WHERE challenge_id=$1 AND user_id=$2 GROUP BY activity_type",
      [ch, a.uid],
    )
  ).rows;
  t.diagnostic(plan.map((x) => x["QUERY PLAN"]).join("\n"));
});

test("missing capability row fails closed; successful intents are removed but durable results remain", async () => {
  const { a, ch } = await eligible(),
    p = await preview(a, ch),
    token = randomUUID(),
    post = await publish(a, p, token);
  assert.equal(
    await scalar("SELECT count(*)::int FROM private.community_recognition_intents WHERE id=$1", [
      p.intent_id,
    ]),
    0,
  );
  await db.exec("DELETE FROM private.community_recognition_capability");
  const another = await eligible();
  await assert.rejects(preview(another.a, another.ch), /not available/);
  assert.deepEqual(await publish(a, p, token), post);
  await db.exec("INSERT INTO private.community_recognition_capability VALUES(true,true)");
});

async function sourceSnapshot(owner, ch) {
  return scalar(
    `SELECT jsonb_build_object(
 'activities',(SELECT jsonb_agg(to_jsonb(a) ORDER BY id) FROM public.challenge_activities a WHERE challenge_id=$1),
 'posts',(SELECT jsonb_agg(to_jsonb(p) ORDER BY id) FROM private.community_recognition_posts p WHERE challenge_id=$1),
 'receipts',(SELECT jsonb_agg(to_jsonb(r) ORDER BY recognition_id,viewer_id) FROM private.community_recognition_receipts r JOIN private.community_recognition_posts p ON p.id=r.recognition_id WHERE p.challenge_id=$1),
 'flames',(SELECT jsonb_agg(to_jsonb(f) ORDER BY f.event_id,f.user_id) FROM private.community_flames f JOIN private.community_recognition_posts p ON p.event_id=f.event_id WHERE p.challenge_id=$1),
 'weeks',(SELECT jsonb_agg(to_jsonb(w) ORDER BY id) FROM public.challenge_weeks w WHERE challenge_id=$1),
 'notifications',(SELECT jsonb_agg(to_jsonb(n) ORDER BY id) FROM public.challenge_notification_events n WHERE challenge_id=$1),
 'audit',(SELECT jsonb_agg(to_jsonb(x) ORDER BY id) FROM public.challenge_activity_audit x WHERE challenge_id=$1))`,
    [ch],
  );
}
for (const role of ["authenticated", "service_role"])
  for (const field of ["challenge_id", "user_id"])
    test(`${role} actual guard rejects ${field} transfer with no source/recognition/scoring/notification changes`, async () => {
      const { a, ch } = await eligible({ km: 25 }),
        b = await user();
      await accepted(a, b);
      const post = await publish(a, await preview(a, ch, "running.finding-pace"));
      await rpc(b.uid, "set_community_flame", [post.event_id, true]);
      const id = await scalar("SELECT id FROM public.challenge_activities WHERE challenge_id=$1", [
        ch,
      ]);
      const other = field === "challenge_id" ? await challenge(a) : b.uid;
      const before = await sourceSnapshot(a, ch);
      await assert.rejects(
        as(
          a.uid,
          `UPDATE public.challenge_activities SET ${field}=$1 WHERE id=$2`,
          [other, id],
          role,
        ),
        /Immutable activity identity/,
      );
      assert.deepEqual(await sourceSnapshot(a, ch), before);
    });
test("supported source rekey preserves cumulative claim and source deletion retracts it", async () => {
  const { a, ch } = await eligible({ km: 25 }),
    post = await publish(a, await preview(a, ch, "running.finding-pace"));
  const before = await scalar("SELECT id FROM public.challenge_activities WHERE challenge_id=$1", [
      ch,
    ]),
    next = randomUUID();
  await as(a.uid, "UPDATE public.challenge_activities SET id=$1 WHERE id=$2", [next, before]);
  assert.ok(await recognition(a, post.event_id));
  assert.equal(
    await scalar("SELECT id FROM public.challenge_activities WHERE id=$1", [next]),
    next,
  );
  await as(a.uid, "DELETE FROM public.challenge_activities WHERE id=$1", [next]);
  await noAccess(a, post.event_id);
});
test("supported multi-row distance changes across immutable Challenge scopes retract both frozen claims", async () => {
  const { a, ch } = await eligible({ km: 25 });
  const one = await publish(a, await preview(a, ch, "running.finding-pace"));
  const twoCh = await challenge(a);
  await log(a, twoCh, { km: 25 });
  const two = await publish(a, await preview(a, twoCh, "running.finding-pace"));
  assert.ok(await recognition(a, one.event_id)); // New selected Challenge did not rewrite the old post.
  await as(
    a.uid,
    "UPDATE public.challenge_activities SET distance_km=1 WHERE challenge_id=ANY($1::uuid[])",
    [[ch, twoCh]],
  );
  await noAccess(a, one.event_id);
  await noAccess(a, two.event_id);
});
test("new latest membership and joined_at update invalidate old consent without rewriting old shared posts", async () => {
  const { a, ch } = await eligible({ km: 25 }),
    p = await preview(a, ch),
    post = await publish(a, await preview(a, ch, "running.finding-pace"));
  const next = await challenge(a);
  await assert.rejects(publish(a, p), /changed or expired/);
  assert.ok(await recognition(a, post.event_id));
  await db.query(
    "UPDATE public.challenge_members SET joined_at=clock_timestamp()+interval '1 second' WHERE user_id=$1 AND challenge_id=$2",
    [a.uid, ch],
  );
  const fresh = await preview(a, ch);
  assert.ok(fresh.intent_id);
  await db.query(
    "UPDATE public.challenge_members SET joined_at=clock_timestamp()+interval '2 seconds' WHERE user_id=$1 AND challenge_id=$2",
    [a.uid, next],
  );
  await assert.rejects(publish(a, fresh), /changed or expired/);
});
test("revocation helper is private; empty future Challenge leave/cancel and profile cascades remain usable sequentially", async () => {
  const a = await user(),
    ch = await scalar(
      `INSERT INTO public.challenges(created_by,name,start_date,timezone) VALUES($1,'future',date_trunc('week',CURRENT_DATE)::date+7,'UTC') RETURNING id`,
      [a.uid],
    );
  await db.query("INSERT INTO public.challenge_members(challenge_id,user_id) VALUES($1,$2)", [
    ch,
    a.uid,
  ]);
  await assert.rejects(
    as(a.uid, "SELECT private.community_recognition_revocation_lock($1,$2)", [a.uid, ch]),
    /permission denied/,
  );
  await as(a.uid, "DELETE FROM public.challenge_members WHERE user_id=$1 AND challenge_id=$2", [
    a.uid,
    ch,
  ]);
  assert.equal(await scalar("SELECT public.cancel_pending_challenge($1,$2)", [a.uid, ch]), true);
  const { a: owner, ch: scope } = await eligible();
  const post = await publish(owner, await preview(owner, scope));
  await db.query("DELETE FROM public.profiles WHERE id=$1", [owner.uid]);
  await noAccess(owner, post.event_id);
  assert.equal(
    (await rpc(owner.uid, "community_recognition_status", ["running.first-steps", scope])).state,
    "retracted",
  );
});
