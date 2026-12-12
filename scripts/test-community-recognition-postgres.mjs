/** Explicit local-only integration runner. Never imported by npm test; no install or shared DB path. */
import { spawn, execFileSync } from "node:child_process";
import { mkdtemp, mkdir, writeFile, readFile, rm, access, realpath } from "node:fs/promises";
import { constants } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID, createHash } from "node:crypto";
import assert from "node:assert/strict";
const repo = fileURLToPath(new URL("../", import.meta.url));
const expectedHead = "b8d15914377206959ba5dc9996f05167059ef732";
const migration = "supabase/migrations/20261212120000_community_recognition.sql";
const reviewedHash = "e669b1de5e30ac0056a6eca327d731b58d8015d82e1ea7c5e2c5d5e7f87206f7";
const args = process.argv.slice(2);
let checkOnly = false,
  reviewedFile;
for (let i = 0; i < args.length; i++) {
  if (args[i] === "--check") checkOnly = true;
  else if (args[i] === "--reviewed-migration" && args[i + 1])
    reviewedFile = path.resolve(args[++i]);
  else
    throw new Error(
      "Only --check and --reviewed-migration <local file> are accepted. No connection URL/host is accepted.",
    );
}
const forbidden = Object.keys(process.env).filter(
  (n) => n.startsWith("PG") || /DATABASE_URL$|SUPABASE.*(?:DB|DATABASE)/i.test(n),
);
if (forbidden.length)
  throw new Error(
    "Refusing inherited database configuration: " +
      forbidden.join(", ") +
      " (values omitted). Unset these variables first.",
  );
const bin = path.resolve(process.env.TEMPO_PG_BIN ?? "/opt/homebrew/opt/postgresql@17/bin");
const missing = [];
for (const name of ["postgres", "initdb", "pg_ctl", "psql"])
  try {
    await access(path.join(bin, name), constants.X_OK);
  } catch {
    missing.push(name);
  }
if (missing.length) {
  console.log(
    JSON.stringify({
      status: "UNAVAILABLE",
      bin,
      missing,
      installAfterSeparateApproval: "brew install postgresql@17",
      note: "17 is a local test target, not a claim about production. No cluster created or software installed.",
    }),
  );
  process.exitCode = 2;
} else if (checkOnly) {
  console.log(
    JSON.stringify({
      status: "TOOLS_AVAILABLE",
      bin,
      version: execFileSync(path.join(bin, "postgres"), ["--version"], { encoding: "utf8" }).trim(),
      note: "No cluster created or matrix executed.",
    }),
  );
} else await main();
async function main() {
  const git = (...a) => execFileSync("git", a, { cwd: repo, encoding: "utf8" });
  assert.equal(git("rev-parse", "HEAD").trim(), expectedHead, "Unexpected baseline HEAD");
  let reviewed;
  if (reviewedFile) reviewed = await readFile(reviewedFile, "utf8");
  else
    reviewed = await readFile(
      new URL("../tests/fixtures/community-recognition-reviewed.sql", import.meta.url),
      "utf8",
    );
  assert.equal(
    createHash("sha256").update(reviewed).digest("hex"),
    reviewedHash,
    "Reviewed migration is not the independently reviewed source",
  );
  const resolved = await readFile(path.join(repo, migration), "utf8");
  const fixtureSource = await readFile(
    path.join(repo, "tests/community-recognition-database.test.mjs"),
    "utf8",
  );
  const match = fixtureSource.match(/await db\.exec\(`(SET TIME ZONE 'UTC';[\s\S]*?)`\)/);
  assert.ok(match, "Fake auth/storage fixture not found");
  assert.ok(!match[1].includes("${"), "Fixture must be literal SQL, never evaluated JavaScript");
  const bootstrap = match[1].replace(
    /CREATE ROLE (?:anon|authenticated|service_role)(?: BYPASSRLS)?;/g,
    "",
  );
  const root = await mkdtemp("/private/tmp/tempo-recognition-pg-"),
    runId = randomUUID();
  const cluster = path.join(root, "cluster"),
    socket = path.join(root, "socket"),
    marker = path.join(root, "owned-run");
  await mkdir(socket);
  await writeFile(marker, runId);
  await writeFile(path.join(root, "empty-pgpass"), "", { mode: 0o600 });
  const env = {
    PATH: process.env.PATH ?? "/usr/bin:/bin",
    LC_ALL: "C",
    PGPASSFILE: path.join(root, "empty-pgpass"),
  };
  const sessions = new Set();
  let server = false;
  let interrupted = false;
  const interrupt = () => {
    interrupted = true;
    for (const session of sessions) session.child.kill("SIGTERM");
  };
  process.once("SIGINT", interrupt);
  process.once("SIGTERM", interrupt);
  const log = (event, details = {}) =>
    console.log(JSON.stringify({ at: new Date().toISOString(), event, ...details }));
  const command = (name, argv) =>
    execFileSync(path.join(bin, name), argv, {
      cwd: root,
      env,
      encoding: "utf8",
      timeout: 30_000,
      stdio: ["ignore", "pipe", "pipe"],
    });
  const pgargs = (db) => {
    assert.ok(socket.startsWith(root + "/") && /^[a-z0-9_]+$/.test(db));
    return ["-X", "--no-password", "-h", socket, "-p", "55439", "-U", "postgres", "-d", db];
  };
  class Session {
    constructor(db, name) {
      this.name = name;
      this.queue = [];
      this.current = null;
      this.buffer = "";
      this.child = spawn(
        path.join(bin, "psql"),
        [...pgargs(db), "-q", "-A", "-t", "-v", "ON_ERROR_STOP=off", "-v", "VERBOSITY=verbose"],
        { cwd: root, env, stdio: ["pipe", "pipe", "pipe"] },
      );
      sessions.add(this);
      this.child.stdout.on("data", (data) => {
        this.buffer += data.toString();
        let index;
        while ((index = this.buffer.indexOf("\n")) >= 0) {
          const line = this.buffer.slice(0, index).trim();
          this.buffer = this.buffer.slice(index + 1);
          this.line(line);
        }
      });
      this.child.stderr.on("data", (data) =>
        log("psql-stderr", { session: name, text: data.toString() }),
      );
      this.child.on("error", (e) => this.fail(e));
      this.child.stdin.on("error", (e) => this.fail(e));
      this.child.on("close", (code) => {
        this.closed = true;
        if (this.current || this.queue.length) this.fail(new Error("psql exited: " + code));
      });
    }
    fail(e) {
      this.current?.reject(e);
      this.current = null;
      for (const q of this.queue) q.reject(e);
      this.queue = [];
    }
    line(line) {
      if (!this.current) return;
      if (line.startsWith(this.current.marker + " ")) {
        const item = this.current;
        this.current = null;
        const code = line.slice(item.marker.length + 1);
        log("statement", {
          session: this.name,
          label: item.label,
          transaction: item.transaction,
          sqlstate: code,
        });
        if (code === "00000") item.resolve(item.lines);
        else item.reject(Object.assign(new Error(item.label + ": PostgreSQL " + code), { code }));
        this.next();
      } else if (line) this.current.lines.push(line);
    }
    run(sql, label = "SQL") {
      if (interrupted || this.closed) return Promise.reject(new Error("Session already closed"));
      return new Promise((resolve, reject) => {
        this.queue.push({
          sql,
          label,
          transaction:
            sql
              .trim()
              .match(/^(BEGIN|COMMIT|ROLLBACK)\s*;?$/i)?.[1]
              ?.toUpperCase() ?? null,
          resolve,
          reject,
          marker: "tempo_" + randomUUID().replaceAll("-", ""),
          lines: [],
        });
        this.next();
      });
    }
    next() {
      if (this.current || !this.queue.length) return;
      this.current = this.queue.shift();
      this.child.stdin.write(
        this.current.sql.trim().replace(/;?$/, ";") +
          "\n\\echo " +
          this.current.marker +
          " :SQLSTATE\n",
      );
    }
    async json(sql, label) {
      const lines = await this.run(sql, label);
      assert.ok(lines.length, "Expected JSON result");
      return JSON.parse(lines.at(-1));
    }
    async user(id, role = "authenticated") {
      await this.run(
        `SELECT set_config('request.jwt.claim.sub',${q(id)},false)`,
        "fixture identity",
      );
      await this.run("SET ROLE " + role, "fixture role");
    }
    async end() {
      if (this.closed) return;
      this.child.stdin.end();
      await new Promise((resolve) => {
        const timer = setTimeout(() => {
          this.child.kill("SIGTERM");
          resolve();
        }, 2000);
        this.child.once("close", () => {
          clearTimeout(timer);
          resolve();
        });
      });
      sessions.delete(this);
    }
  }
  const open = async (db, name) => {
    const s = new Session(db, name);
    s.pid = await s.json("SELECT to_json(pg_backend_pid())", "independent session PID");
    await s.run("SET statement_timeout='8s'", "bounded statement timeout");
    await s.run("SET lock_timeout='5s'", "bounded lock timeout");
    await s.run("SET deadlock_timeout='250ms'", "bounded deadlock detection");
    await s.run("SET TIME ZONE 'UTC'", "fixture timezone");
    return s;
  };
  const q = (v) => "'" + String(v).replaceAll("'", "''") + "'";
  const settle = (p) =>
    p.then(
      (value) => ({ ok: true, value }),
      (error) => ({ ok: false, error }),
    );
  const blocked = async (observer, waiter, holder) => {
    const deadline = Date.now() + 3000;
    while (Date.now() < deadline) {
      const pids = await observer.json(
        `SELECT to_json(pg_blocking_pids(${waiter.pid}))`,
        "observe blocking PIDs",
      );
      if (pids.includes(holder.pid)) {
        const locks = await observer.json(
          `SELECT coalesce(json_agg(jsonb_build_object('pid',pid,'type',locktype,'mode',mode)),'[]'::json) FROM pg_locks WHERE pid IN (${waiter.pid},${holder.pid}) AND NOT granted`,
          "observe ungranted locks",
        );
        log("lock-wait", {
          locks,
          waiter: waiter.name,
          waiterPid: waiter.pid,
          holder: holder.name,
          holderPid: holder.pid,
        });
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    throw new Error("Expected lock wait was not observed: " + waiter.name + " -> " + holder.name);
  };
  const fixtureUser = async (admin) => {
    const id = randomUUID();
    await admin.run(`INSERT INTO auth.users VALUES(${q(id)})`);
    await admin.run(
      `INSERT INTO public.profiles(id,username) VALUES(${q(id)},${q("u_" + id.replaceAll("-", "").slice(0, 17))})`,
    );
    return id;
  };
  const fixtureChallenge = async (admin, id, future = false) => {
    const ch = randomUUID();
    await admin.run(
      `INSERT INTO public.challenges(id,created_by,name,start_date,timezone) VALUES(${q(ch)},${q(id)},'isolated fixture',date_trunc('week',CURRENT_DATE)::date${future ? "+7" : ""},'UTC')`,
    );
    await admin.run(
      `INSERT INTO public.challenge_members(challenge_id,user_id) VALUES(${q(ch)},${q(id)})`,
    );
    return ch;
  };
  const rpc = (s, name, args) =>
    s.json(`SELECT coalesce(to_json(public.${name}(${args.map(q).join(",")})),'null'::json)`, name);
  const seed = async (db) => {
    const admin = await open(db, "seed"),
      owner = await fixtureUser(admin),
      friend = await fixtureUser(admin),
      ch = await fixtureChallenge(admin, owner);
    await admin.run("UPDATE private.community_recognition_capability SET enabled=true");
    const a = await open(db, "owner"),
      b = await open(db, "other-owner-connection"),
      v = await open(db, "friend");
    await a.user(owner);
    await b.user(owner);
    await v.user(friend);
    const token = randomUUID();
    await rpc(a, "send_community_friend_request", [friend, token]);
    await rpc(v, "accept_community_friend_request", [owner, token]);
    const source = randomUUID();
    await a.run(
      `INSERT INTO public.challenge_activities(id,challenge_id,user_id,activity_type,distance_km,duration_seconds,activity_date,evidence_path) VALUES(${q(source)},${q(ch)},${q(owner)},'run',25,1500,CURRENT_DATE,'FAKE FIXTURE')`,
    );
    const preview = await rpc(a, "preview_community_recognition", [
      "running.finding-pace",
      ch,
      "UTC",
      "generic",
    ]);
    return { admin, owner, friend, ch, source, a, b, v, preview, request: randomUUID() };
  };
  const finalState = async (f, label) => {
    const state = await f.admin.json(
      `SELECT jsonb_build_object(
      'activities',coalesce((SELECT jsonb_agg(jsonb_build_object('id',id,'challenge',challenge_id,'km',distance_km,'type',activity_type) ORDER BY id) FROM public.challenge_activities WHERE user_id=${q(f.owner)}),'[]'::jsonb),
      'posts',coalesce((SELECT jsonb_agg(jsonb_build_object('id',id,'event',event_id,'state',state,'challenge',challenge_id) ORDER BY id) FROM private.community_recognition_posts WHERE owner_id=${q(f.owner)}),'[]'::jsonb),
      'receipts',coalesce((SELECT jsonb_agg(jsonb_build_object('post',r.recognition_id,'viewer',r.viewer_id,'requester',r.requester_id,'request',r.request_id) ORDER BY r.recognition_id,r.viewer_id) FROM private.community_recognition_receipts r JOIN private.community_recognition_posts p ON p.id=r.recognition_id WHERE p.owner_id=${q(f.owner)}),'[]'::jsonb),
      'flames',coalesce((SELECT jsonb_agg(jsonb_build_object('event',f.event_id,'user',f.user_id)) FROM private.community_flames f JOIN private.community_recognition_posts p ON p.event_id=f.event_id WHERE p.owner_id=${q(f.owner)}),'[]'::jsonb),
      'requests',coalesce((SELECT jsonb_agg(jsonb_build_object('token',request_id,'operation',operation,'post',post_id) ORDER BY request_id) FROM private.community_recognition_requests WHERE owner_id=${q(f.owner)}),'[]'::jsonb))`,
      "final isolated state",
    );
    log("final-state", { case: label, owner: f.owner, state });
    return state;
  };
  async function leaveCancel(db, variant) {
    const observer = await open(db, variant + " observer"),
      owner = await fixtureUser(observer),
      ch = await fixtureChallenge(observer, owner, true);
    const c = await open(db, variant + " cancel"),
      l = await open(db, variant + " leave");
    await c.run("BEGIN");
    await c.run(
      `SELECT id FROM public.challenges WHERE id=${q(ch)} FOR UPDATE`,
      "cancel prefix Challenge lock",
    );
    await c.user("", "service_role");
    await l.user(owner);
    await l.run("BEGIN");
    const leaving = settle(
      l.run(
        `DELETE FROM public.challenge_members WHERE user_id=${q(owner)} AND challenge_id=${q(ch)}`,
        "supported leave DELETE",
      ),
    );
    if (variant === "reviewed") {
      await blocked(observer, l, c);
      const cancelling = settle(rpc(c, "cancel_pending_challenge", [owner, ch]));
      const first = await Promise.race([
        leaving.then((result) => ({ s: l, result })),
        cancelling.then((result) => ({ s: c, result })),
      ]);
      assert.equal(first.result.ok, false, "Expected candidate deadlock");
      assert.equal(first.result.error.code, "40P01");
      await first.s.run("ROLLBACK", "release deadlock victim");
      await Promise.all([leaving, cancelling]);
      await c.run("ROLLBACK");
      await l.run("ROLLBACK");
      log("case-pass", { case: "leave/cancel", variant, outcome: "40P01 observed" });
    } else {
      assert.equal((await leaving).ok, true, "Leave must not wait on locked parent");
      const cancelling = settle(rpc(c, "cancel_pending_challenge", [owner, ch]));
      await blocked(observer, c, l);
      await l.run("COMMIT");
      assert.equal((await cancelling).ok, true);
      await c.run("COMMIT");
      assert.equal(
        await observer.json(`SELECT to_json(count(*)) FROM public.challenges WHERE id=${q(ch)}`),
        0,
      );
      log("case-pass", {
        case: "leave/cancel",
        variant,
        outcome: "both committed without deadlock",
      });
    }
    const counts = await observer.json(
      `SELECT jsonb_build_object('challenge_rows',(SELECT count(*) FROM public.challenges WHERE id=${q(ch)}),'membership_rows',(SELECT count(*) FROM public.challenge_members WHERE challenge_id=${q(ch)}),'activity_rows',(SELECT count(*) FROM public.challenge_activities WHERE challenge_id=${q(ch)}),'recognition_tables',to_regclass('private.community_recognition_posts') IS NOT NULL)`,
      "leave/cancel final counts",
    );
    if (variant !== "baseline")
      counts.recognition = await observer.json(
        `SELECT jsonb_build_object('posts',(SELECT count(*) FROM private.community_recognition_posts),'receipts',(SELECT count(*) FROM private.community_recognition_receipts),'flames',(SELECT count(*) FROM private.community_flames),'requests',(SELECT count(*) FROM private.community_recognition_requests))`,
        "leave/cancel recognition counts",
      );
    log("final-state", { case: "leave/cancel", variant, state: counts });
    await Promise.all([observer, c, l].map((s) => s.end()));
  }
  async function cancellationWithActivity(db, variant) {
    const admin = await open(db, "cancellation compatibility observer"),
      owner = await fixtureUser(admin),
      ch = await fixtureChallenge(admin, owner);
    const writer = await open(db, "supported activity writer"),
      cancel = await open(db, "supported service cancel");
    await writer.user(owner);
    await cancel.user("", "service_role");
    await writer.run(
      `INSERT INTO public.challenge_activities(challenge_id,user_id,activity_type,distance_km,duration_seconds,activity_date,evidence_path) VALUES(${q(ch)},${q(owner)},'run',25,1500,CURRENT_DATE,'FAKE FIXTURE')`,
    );
    const result = await settle(rpc(cancel, "cancel_pending_challenge", [owner, ch]));
    // Existing source guard reads auth.uid(), whereas this service RPC takes an explicit caller.
    assert.equal(result.ok, false);
    assert.equal(result.error.code, "P0001");
    const state = await admin.json(
      `SELECT jsonb_build_object('challenges',(SELECT count(*) FROM public.challenges WHERE id=${q(ch)}),'members',(SELECT count(*) FROM public.challenge_members WHERE challenge_id=${q(ch)}),'activities',(SELECT count(*) FROM public.challenge_activities WHERE challenge_id=${q(ch)}))`,
    );
    assert.deepEqual(state, { challenges: 1, members: 1, activities: 1 });
    log("case-pass", {
      case: "existing service cancel with activity compatibility",
      variant,
      outcome: "P0001 baseline source-guard rejection; rows unchanged",
      state,
    });
    await Promise.all([admin, writer, cancel].map((x) => x.end()));
  }
  async function matrix(db) {
    for (const first of ["source", "publication"]) {
      const f = await seed(db);
      await f.a.run("BEGIN");
      await f.b.run("BEGIN");
      if (first === "source") {
        await f.b.run(
          `UPDATE public.challenge_activities SET distance_km=1 WHERE id=${q(f.source)}`,
        );
        const publishing = settle(
          rpc(f.a, "publish_community_recognition", [f.preview.intent_id, f.request]),
        );
        await blocked(f.admin, f.a, f.b);
        await f.b.run("COMMIT");
        const result = await publishing;
        assert.equal(result.ok, false);
        assert.equal(result.error.code, "22023");
        await f.a.run("ROLLBACK");
      } else {
        await rpc(f.a, "publish_community_recognition", [f.preview.intent_id, f.request]);
        const correction = settle(
          f.b.run(`UPDATE public.challenge_activities SET distance_km=1 WHERE id=${q(f.source)}`),
        );
        await blocked(f.admin, f.b, f.a);
        await f.a.run("COMMIT");
        assert.equal((await correction).ok, true);
        await f.b.run("COMMIT");
        assert.equal(
          await f.admin.json(
            `SELECT to_json(state) FROM private.community_recognition_posts WHERE owner_id=${q(f.owner)}`,
          ),
          "retracted",
        );
      }
      log("case-pass", { case: "publication/correction", first });
      await finalState(f, "completed seeded schedule");
      await Promise.all([f.admin, f.a, f.b, f.v].map((s) => s.end()));
    }
    for (const first of ["membership", "publication"]) {
      const f = await seed(db);
      await f.a.run("BEGIN");
      await f.b.run("BEGIN");
      if (first === "membership") {
        await f.b.run(
          `DELETE FROM public.challenge_members WHERE user_id=${q(f.owner)} AND challenge_id=${q(f.ch)}`,
        );
        const pub = settle(
          rpc(f.a, "publish_community_recognition", [f.preview.intent_id, f.request]),
        );
        await blocked(f.admin, f.a, f.b);
        await f.b.run("COMMIT");
        const result = await pub;
        assert.equal(result.ok, false);
        assert.equal(result.error.code, "22023");
        await f.a.run("ROLLBACK");
      } else {
        await rpc(f.a, "publish_community_recognition", [f.preview.intent_id, f.request]);
        const loss = settle(
          f.b.run(
            `DELETE FROM public.challenge_members WHERE user_id=${q(f.owner)} AND challenge_id=${q(f.ch)}`,
          ),
        );
        await blocked(f.admin, f.b, f.a);
        await f.a.run("COMMIT");
        assert.equal((await loss).ok, true);
        await f.b.run("COMMIT");
        await f.admin.run(
          `INSERT INTO public.challenge_members(challenge_id,user_id) VALUES(${q(f.ch)},${q(f.owner)})`,
        );
        assert.equal(
          await f.admin.json(
            `SELECT to_json(state) FROM private.community_recognition_posts WHERE owner_id=${q(f.owner)}`,
          ),
          "retracted",
        );
      }
      log("case-pass", { case: "publication/member loss and restore", first });
      await finalState(f, "completed seeded schedule");
      await Promise.all([f.admin, f.a, f.b, f.v].map((s) => s.end()));
    }
    for (const membershipWrite of ["insert", "update"]) {
      const f = await seed(db),
        newCh = await fixtureChallenge(f.admin, f.owner);
      await f.admin.run(
        `UPDATE public.challenge_members SET joined_at=clock_timestamp()-interval '1 day' WHERE challenge_id=${q(newCh)}`,
      );
      if (membershipWrite === "insert")
        await f.admin.run(`DELETE FROM public.challenge_members WHERE challenge_id=${q(newCh)}`);
      const hold = await open(db, "revocation holder");
      await hold.run("BEGIN");
      await hold.run(
        `SELECT private.community_recognition_revocation_lock(${q(f.owner)},${q(f.ch)})`,
      );
      const pub = settle(
        rpc(f.a, "publish_community_recognition", [f.preview.intent_id, f.request]),
      );
      await blocked(f.admin, f.a, hold);
      await f.admin.run(
        membershipWrite === "insert"
          ? `INSERT INTO public.challenge_members(challenge_id,user_id,joined_at) VALUES(${q(newCh)},${q(f.owner)},clock_timestamp()+interval '1 second')`
          : `UPDATE public.challenge_members SET joined_at=clock_timestamp()+interval '1 second' WHERE challenge_id=${q(newCh)}`,
      );
      await hold.run("COMMIT");
      const result = await pub;
      assert.equal(result.ok, false);
      assert.equal(result.error.code, "22023");
      log("case-pass", { case: "fresh latest membership after revocation wait", membershipWrite });
      await finalState(f, "completed seeded schedule");
      await Promise.all([f.admin, f.a, f.b, f.v, hold].map((s) => s.end()));
    }
    for (const first of ["withdraw", "flame"]) {
      const f = await seed(db),
        post = await rpc(f.a, "publish_community_recognition", [f.preview.intent_id, f.request]);
      await f.a.run("BEGIN");
      await f.v.run("BEGIN");
      if (first === "withdraw") {
        await rpc(f.a, "withdraw_community_recognition", [post.event_id, randomUUID()]);
        const flame = settle(rpc(f.v, "set_community_flame", [post.event_id, "true"]));
        await blocked(f.admin, f.v, f.a);
        await f.a.run("COMMIT");
        const result = await flame;
        assert.equal(result.ok, false);
        assert.equal(result.error.code, "42501");
        await f.v.run("ROLLBACK");
      } else {
        await rpc(f.v, "set_community_flame", [post.event_id, "true"]);
        const withdrawal = settle(
          rpc(f.a, "withdraw_community_recognition", [post.event_id, randomUUID()]),
        );
        await blocked(f.admin, f.a, f.v);
        await f.v.run("COMMIT");
        assert.equal((await withdrawal).ok, true);
        await f.a.run("COMMIT");
      }
      assert.equal(
        await f.admin.json(
          `SELECT to_json(count(*)) FROM private.community_flames WHERE event_id=${q(post.event_id)}`,
        ),
        0,
      );
      log("case-pass", { case: "withdraw/flame", first });
      await finalState(f, "completed seeded schedule");
      await Promise.all([f.admin, f.a, f.b, f.v].map((s) => s.end()));
    }
    {
      const f = await seed(db);
      await f.a.run("BEGIN");
      const one = await rpc(f.a, "publish_community_recognition", [f.preview.intent_id, f.request]);
      const duplicate = settle(
        rpc(f.b, "publish_community_recognition", [f.preview.intent_id, f.request]),
      );
      await blocked(f.admin, f.b, f.a);
      await f.a.run("COMMIT");
      const two = await duplicate;
      assert.equal(two.ok, true);
      assert.equal(two.value.event_id, one.event_id);
      assert.equal(
        await f.admin.json(
          `SELECT to_json(count(*)) FROM private.community_recognition_posts WHERE owner_id=${q(f.owner)}`,
        ),
        1,
      );
      log("case-pass", { case: "duplicate confirmation" });
      await finalState(f, "completed seeded schedule");
      await Promise.all([f.admin, f.a, f.b, f.v].map((s) => s.end()));
    }
    for (const first of ["publication", "removal"]) {
      const f = await seed(db);
      const relationship = await f.admin.json(
        `SELECT to_json(request_id) FROM public.community_relationships WHERE pair_low=least(${q(f.owner)}::uuid,${q(f.friend)}::uuid) AND pair_high=greatest(${q(f.owner)}::uuid,${q(f.friend)}::uuid)`,
      );
      let post;
      if (first === "publication") {
        await f.a.run("BEGIN");
        post = await rpc(f.a, "publish_community_recognition", [f.preview.intent_id, f.request]);
        const removal = settle(rpc(f.v, "remove_community_friend", [f.owner, relationship]));
        // Existing graph writer takes FOR UPDATE, which waits for audience FK KEY SHARE.
        await blocked(f.admin, f.v, f.a);
        await f.a.run("COMMIT");
        assert.equal((await removal).ok, true);
      } else {
        await f.v.run("BEGIN");
        await rpc(f.v, "remove_community_friend", [f.owner, relationship]);
        const publishing = settle(
          rpc(f.a, "publish_community_recognition", [f.preview.intent_id, f.request]),
        );
        await blocked(f.admin, f.a, f.v);
        await f.v.run("COMMIT");
        const result = await publishing;
        assert.equal(result.ok, true);
        post = result.value;
      }
      assert.equal(await rpc(f.v, "get_community_activity_event_v3", [post.event_id]), null);
      for (const value of ["true", "false"]) {
        const denied = await settle(rpc(f.v, "set_community_flame", [post.event_id, value]));
        assert.equal(denied.ok, false);
        assert.equal(denied.error.code, "42501");
      }
      // A reverse-direction request may reuse the UUID; new lifecycle cannot restore this audience.
      await rpc(f.v, "send_community_friend_request", [f.owner, relationship]);
      await rpc(f.a, "accept_community_friend_request", [f.friend, relationship]);
      assert.equal(await rpc(f.v, "get_community_activity_event_v3", [post.event_id]), null);
      log("case-pass", { case: "publication/removal and reverse-token re-friend", first });
      await finalState(f, "publication/removal " + first);
      await f.admin.run(`DELETE FROM auth.users WHERE id=${q(f.owner)}`);
      assert.equal(
        await f.admin.json(
          `SELECT to_json(count(*)) FROM private.community_recognition_posts WHERE owner_id=${q(f.owner)}`,
        ),
        0,
      );
      log("case-pass", { case: "account cascade after publication", mode: "sequential", first });
      await finalState(f, "after sequential account erasure");
      await Promise.all([f.admin, f.a, f.b, f.v].map((x) => x.end()));
    }
  }
  async function extraMatrix(db) {
    for (const first of ["cancel", "publication"]) {
      const f = await seed(db),
        c = await open(db, "cancel with activity");
      await c.run("BEGIN");
      await f.a.run("BEGIN");
      if (first === "cancel") {
        await c.run(
          `SELECT id FROM public.challenges WHERE id=${q(f.ch)} FOR UPDATE`,
          "cancel prefix",
        );
        await c.user("", "service_role");
        const publishing = settle(
          rpc(f.a, "publish_community_recognition", [f.preview.intent_id, f.request]),
        );
        await blocked(f.admin, f.a, c);
        const result = await settle(rpc(c, "cancel_pending_challenge", [f.owner, f.ch]));
        assert.equal(result.ok, false);
        assert.equal(result.error.code, "P0001");
        await c.run("ROLLBACK");
        assert.equal((await publishing).ok, true);
        await f.a.run("COMMIT");
      } else {
        await rpc(f.a, "publish_community_recognition", [f.preview.intent_id, f.request]);
        await c.user("", "service_role");
        const cancelling = settle(rpc(c, "cancel_pending_challenge", [f.owner, f.ch]));
        await blocked(f.admin, c, f.a);
        await f.a.run("COMMIT");
        const result = await cancelling;
        assert.equal(result.ok, false);
        assert.equal(result.error.code, "P0001");
        await c.run("ROLLBACK");
      }
      assert.equal(
        await f.admin.json(
          `SELECT to_json(state) FROM private.community_recognition_posts WHERE owner_id=${q(f.owner)}`,
        ),
        "active",
      );
      log("case-pass", {
        case: "publication vs existing rejected Challenge source cascade",
        first,
        owner: f.owner,
        outcome: "P0001 rejected cancellation rolled back; publication active",
      });
      await finalState(f, "Challenge cancellation rollback " + first);
      await Promise.all([f.admin, f.a, f.b, f.v, c].map((x) => x.end()));
    }
    {
      const f = await seed(db),
        post = await rpc(f.a, "publish_community_recognition", [f.preview.intent_id, f.request]);
      await f.a.run(`DELETE FROM public.challenge_activities WHERE id=${q(f.source)}`);
      await f.b.user("", "service_role");
      assert.equal(await rpc(f.b, "cancel_pending_challenge", [f.owner, f.ch]), true);
      assert.equal(
        await f.admin.json(`SELECT to_json(count(*)) FROM public.challenges WHERE id=${q(f.ch)}`),
        0,
      );
      assert.equal(
        (await rpc(f.a, "community_recognition_status", ["running.finding-pace", f.ch])).state,
        "retracted",
      );
      assert.equal(await rpc(f.v, "get_community_activity_event_v3", [post.event_id]), null);
      log("case-pass", {
        case: "successful Challenge cascade after source removal",
        mode: "sequential",
        owner: f.owner,
      });
      await finalState(f, "successful Challenge deletion preserves tombstone");
      await Promise.all([f.admin, f.a, f.b, f.v].map((x) => x.end()));
    }

    for (const first of ["source-rollback", "publication-rollback"]) {
      const f = await seed(db);
      await f.a.run("BEGIN");
      await f.b.run("BEGIN");
      if (first === "source-rollback") {
        await f.b.run(
          `UPDATE public.challenge_activities SET distance_km=1 WHERE id=${q(f.source)}`,
        );
        const pub = settle(
          rpc(f.a, "publish_community_recognition", [f.preview.intent_id, f.request]),
        );
        await blocked(f.admin, f.a, f.b);
        await f.b.run("ROLLBACK");
        assert.equal((await pub).ok, true);
        await f.a.run("COMMIT");
        assert.equal(
          await f.admin.json(
            `SELECT to_json(distance_km) FROM public.challenge_activities WHERE id=${q(f.source)}`,
          ),
          25,
        );
      } else {
        const aborted = await rpc(f.a, "publish_community_recognition", [
          f.preview.intent_id,
          f.request,
        ]);
        const correction = settle(
          f.b.run(`UPDATE public.challenge_activities SET distance_km=1 WHERE id=${q(f.source)}`),
        );
        await blocked(f.admin, f.b, f.a);
        await f.a.run("ROLLBACK");
        assert.equal((await correction).ok, true);
        await f.b.run("COMMIT");
        const state = await finalState(f, "after publication rollback before retry");
        assert.equal(state.posts.length, 0);
        assert.equal(state.receipts.length, 0);
        assert.equal(state.requests.length, 0);
        assert.equal(state.flames.length, 0);
        assert.equal(await rpc(f.v, "get_community_activity_event_v3", [aborted.event_id]), null);
        await f.b.run(
          `UPDATE public.challenge_activities SET distance_km=25 WHERE id=${q(f.source)}`,
        );
        const retry = await rpc(f.a, "publish_community_recognition", [
          f.preview.intent_id,
          f.request,
        ]);
        assert.equal(retry.state, "active");
      }
      log("case-pass", { case: "publication/source rollback", first });
      await finalState(f, "rollback " + first);
      await Promise.all([f.admin, f.a, f.b, f.v].map((x) => x.end()));
    }

    for (const kind of ["delete", "rekey", "bulk", "metadata"])
      for (const first of ["source", "publication"]) {
        const f = await seed(db),
          newId = randomUUID();
        if (kind === "bulk")
          await f.a.run(
            `INSERT INTO public.challenge_activities(challenge_id,user_id,activity_type,distance_km,duration_seconds,activity_date,evidence_path) VALUES(${q(f.ch)},${q(f.owner)},'run',2,300,CURRENT_DATE,'FAKE FIXTURE')`,
          );
        const sql =
          kind === "delete"
            ? `DELETE FROM public.challenge_activities WHERE id=${q(f.source)}`
            : kind === "rekey"
              ? `UPDATE public.challenge_activities SET id=${q(newId)} WHERE id=${q(f.source)}`
              : kind === "bulk"
                ? `UPDATE public.challenge_activities SET distance_km=1 WHERE challenge_id=${q(f.ch)}`
                : `UPDATE public.challenges SET start_date=start_date-1 WHERE id=${q(f.ch)}`;
        if (kind === "metadata") await f.b.run("RESET ROLE");
        await f.a.run("BEGIN");
        await f.b.run("BEGIN");
        if (first === "source") {
          await f.b.run(sql, kind);
          const pub = settle(
            rpc(f.a, "publish_community_recognition", [f.preview.intent_id, f.request]),
          );
          await blocked(f.admin, f.a, f.b);
          await f.b.run("COMMIT");
          const result = await pub;
          assert.equal(result.ok, kind === "rekey");
          if (result.ok) await f.a.run("COMMIT");
          else {
            assert.equal(result.error.code, "22023");
            await f.a.run("ROLLBACK");
          }
        } else {
          await rpc(f.a, "publish_community_recognition", [f.preview.intent_id, f.request]);
          const mutation = settle(f.b.run(sql, kind));
          await blocked(f.admin, f.b, f.a);
          await f.a.run("COMMIT");
          assert.equal((await mutation).ok, true);
          await f.b.run("COMMIT");
          assert.equal(
            await f.admin.json(
              `SELECT to_json(state) FROM private.community_recognition_posts WHERE owner_id=${q(f.owner)}`,
            ),
            kind === "rekey" ? "active" : "retracted",
          );
        }
        log("case-pass", { case: "publication/source mutation", kind, first });
        await finalState(f, "completed seeded schedule");
        await Promise.all([f.admin, f.a, f.b, f.v].map((x) => x.end()));
      }
    {
      const f = await seed(db),
        one = await rpc(f.a, "publish_community_recognition", [f.preview.intent_id, f.request]);
      const ch2 = await fixtureChallenge(f.admin, f.owner),
        source2 = randomUUID();
      await f.a.run(
        `INSERT INTO public.challenge_activities(id,challenge_id,user_id,activity_type,distance_km,duration_seconds,activity_date,evidence_path) VALUES(${q(source2)},${q(ch2)},${q(f.owner)},'run',25,1500,CURRENT_DATE,'FAKE FIXTURE')`,
      );
      const p2 = await rpc(f.a, "preview_community_recognition", [
        "running.finding-pace",
        ch2,
        "UTC",
        "generic",
      ]);
      const two = await rpc(f.a, "publish_community_recognition", [p2.intent_id, randomUUID()]);
      await f.a.run("BEGIN");
      await f.a.run(
        `UPDATE public.challenge_activities SET distance_km=1 WHERE id IN (${q(f.source)},${q(source2)})`,
        "supported two-Challenge bulk correction",
      );
      const flame = settle(rpc(f.v, "set_community_flame", [two.event_id, "true"]));
      await blocked(f.admin, f.v, f.a);
      await f.a.run("COMMIT");
      assert.equal((await flame).ok, false);
      assert.equal(await rpc(f.v, "get_community_activity_event_v3", [one.event_id]), null);
      assert.equal(await rpc(f.v, "get_community_activity_event_v3", [two.event_id]), null);
      log("case-pass", { case: "supported immutable multi-Challenge bulk correction vs flame" });
      await finalState(f, "completed seeded schedule");
      await Promise.all([f.admin, f.a, f.b, f.v].map((x) => x.end()));
    }
    for (const entity of ["auth.users", "public.profiles"])
      for (const first of ["erase", "publication"]) {
        const f = await seed(db);
        await f.admin.run("BEGIN");
        await f.a.run("BEGIN");
        if (first === "erase") {
          await f.admin.run(`DELETE FROM ${entity} WHERE id=${q(f.owner)}`);
          const pub = settle(
            rpc(f.a, "publish_community_recognition", [f.preview.intent_id, f.request]),
          );
          await blocked(f.b, f.a, f.admin);
          await f.admin.run("COMMIT");
          assert.equal((await pub).ok, false);
          await f.a.run("ROLLBACK");
        } else {
          await rpc(f.a, "publish_community_recognition", [f.preview.intent_id, f.request]);
          const erase = settle(f.admin.run(`DELETE FROM ${entity} WHERE id=${q(f.owner)}`));
          await blocked(f.b, f.admin, f.a);
          await f.a.run("COMMIT");
          assert.equal((await erase).ok, true);
          await f.admin.run("COMMIT");
          if (entity === "auth.users")
            assert.equal(
              await f.admin.json(
                `SELECT to_json(count(*)) FROM private.community_recognition_posts WHERE owner_id=${q(f.owner)}`,
              ),
              0,
            );
          else
            assert.equal(
              await f.admin.json(
                `SELECT to_json(state) FROM private.community_recognition_posts WHERE owner_id=${q(f.owner)}`,
              ),
              "retracted",
            );
        }
        log("case-pass", { case: "publication/account or profile cascade", entity, first });
        await finalState(f, "completed seeded schedule");
        await Promise.all([f.admin, f.a, f.b, f.v].map((x) => x.end()));
      }
    {
      const f = await seed(db),
        hold = await open(db, "friendship capture barrier");
      await hold.run("BEGIN");
      await hold.run(
        `SELECT private.community_recognition_revocation_lock(${q(f.owner)},${q(f.ch)})`,
      );
      const pub = settle(
        rpc(f.a, "publish_community_recognition", [f.preview.intent_id, f.request]),
      );
      await blocked(f.admin, f.a, hold);
      await rpc(f.v, "block_community_user", [f.owner]);
      await hold.run("COMMIT");
      const result = await pub;
      assert.equal(result.ok, true);
      assert.equal(
        await rpc(f.v, "get_community_activity_event_v3", [result.value.event_id]),
        null,
      );
      log("case-pass", { case: "block before final publication snapshot" });
      await finalState(f, "completed seeded schedule");
      await Promise.all([f.admin, f.a, f.b, f.v, hold].map((x) => x.end()));
    }
  }
  try {
    log("cluster-create", {
      root,
      bin,
      reviewedHash,
      serverVersion: command("postgres", ["--version"]).trim(),
      nodeVersion: process.version,
      resolvedHash: createHash("sha256").update(resolved).digest("hex"),
    });
    command("initdb", [
      "-D",
      cluster,
      "--username=postgres",
      "--auth-local=trust",
      "--auth-host=reject",
      "--encoding=UTF8",
      "--locale=C",
      "--no-sync",
      "--no-instructions",
    ]);
    await writeFile(
      path.join(cluster, "postgresql.conf"),
      "\nlisten_addresses = ''\nunix_socket_directories = '" +
        socket +
        "'\nport = 55439\nmax_connections = 16\n",
      { flag: "a" },
    );
    command("pg_ctl", ["-D", cluster, "-l", path.join(root, "server.log"), "-w", "start"]);
    server = true;
    assert.equal(await realpath(socket), socket);
    const control = await open("postgres", "cluster control");
    const actual = await control.json(
      "SELECT jsonb_build_object('version',version(),'server_version_num',current_setting('server_version_num'),'listen_addresses',current_setting('listen_addresses'),'socket',current_setting('unix_socket_directories'),'isolation',current_setting('default_transaction_isolation'))",
      "actual server configuration",
    );
    assert.equal(actual.listen_addresses, "");
    assert.equal(actual.socket, socket);
    log("server-verified", actual);
    await control.run("CREATE ROLE anon");
    await control.run("CREATE ROLE authenticated");
    await control.run("CREATE ROLE service_role BYPASSRLS");
    const files = git("ls-tree", "-r", "--name-only", "HEAD", "supabase/migrations")
      .trim()
      .split("\n")
      .filter((f) => f.endsWith(".sql"))
      .sort();
    const bootFile = path.join(root, "bootstrap.sql");
    await writeFile(bootFile, bootstrap);
    for (const variant of ["baseline", "reviewed", "resolved"]) {
      if (interrupted) throw new Error("Interrupted local matrix");
      const db = "tempo_" + variant;
      await control.run("CREATE DATABASE " + db);
      command("psql", [
        ...pgargs(db),
        "-v",
        "ON_ERROR_STOP=1",
        "--single-transaction",
        "-f",
        bootFile,
      ]);
      for (const file of files) {
        const local = path.join(root, "migration.sql");
        log("migration-apply", { variant, file });
        await writeFile(local, git("show", "HEAD:" + file));
        command("psql", [
          ...pgargs(db),
          "-v",
          "ON_ERROR_STOP=1",
          "--single-transaction",
          "-f",
          local,
        ]);
      }
      if (variant !== "baseline") {
        const local = path.join(root, "recognition.sql");
        await writeFile(local, variant === "reviewed" ? reviewed : resolved);
        command("psql", [
          ...pgargs(db),
          "-v",
          "ON_ERROR_STOP=1",
          "--single-transaction",
          "-f",
          local,
        ]);
      }
      await leaveCancel(db, variant);
      await cancellationWithActivity(db, variant);
      if (variant === "resolved") {
        await matrix(db);
        await extraMatrix(db);
      }
    }
    await control.end();
    log("MATRIX_PASSED", {
      note: "Only the logged schedules passed; this is not a universal concurrency proof or shared-schema approval.",
    });
  } finally {
    process.off("SIGINT", interrupt);
    process.off("SIGTERM", interrupt);
    await Promise.all([...sessions].map((s) => s.end()));
    if (server) command("pg_ctl", ["-D", cluster, "-w", "-m", "immediate", "stop"]);
    assert.equal(await readFile(marker, "utf8"), runId);
    assert.ok(root.startsWith("/private/tmp/tempo-recognition-pg-"));
    if (server) {
      try {
        log("server-log", { text: await readFile(path.join(root, "server.log"), "utf8") });
      } catch {
        /* startup failure already reported */
      }
    }
    await rm(root, { recursive: true });
    log("cleanup", { root });
  }
}
