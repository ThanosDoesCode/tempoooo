import { test } from "node:test";
import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import { deferred } from "./account-ui-fixture.mjs";
import { presentationComponent } from "./presentation-component-fixture.mjs";
import * as types from "../src/lib/types.ts";
import * as pagination from "../src/lib/query-pagination.ts";
import { createSaveQueue } from "../src/lib/workout-save.ts";

const day = "2026-12-10";
const week = "2026-12-07";
const photo = { id: "photo-b", taken_on: day, front_path: "B/photo-b/front-original.jpg" };
const success = { error: null };
const failure = { error: { message: "Synthetic rejected write" } };

function fixture() {
  const calls = [];
  const gates = [];
  const rows = {
    bulk_days: ["A", "B"].map((id) => ({
      bulk_profile_id: id,
      day,
      payload: { notes: `private-${id}`, sleepHours: 8 },
    })),
    bulk_week_notes: ["A", "B"].map((id) => ({
      bulk_profile_id: id,
      week_start: week,
      note: `week-${id}`,
    })),
    bulk_workouts: ["A", "B"].map((id) => ({
      bulk_profile_id: id,
      day,
      payload: { date: day, type: `workout-${id}` },
    })),
    bulk_targets: ["A", "B"].map((id) => ({
      bulk_profile_id: id,
      payload: { calories: id === "A" ? 2100 : 2200 },
    })),
    bulk_photos: [{ bulk_profile_id: "B", ...photo }],
  };
  function respond(label, payload, result = success) {
    calls.push({ label, payload });
    const index = gates.findIndex((gate) => gate.label === label);
    if (index < 0) return Promise.resolve(result);
    const [gate] = gates.splice(index, 1);
    gate.started.resolve(payload);
    return gate.reply.promise;
  }
  let user = "A";
  const storage = {
    createSignedUrls: async (paths) => ({
      data: paths.map((path) => ({ path, signedUrl: `signed:${path}` })),
    }),
    createSignedUrl: (path) => respond("sign", path, { data: { signedUrl: `signed:${path}` } }),
    upload: (path) => respond("upload", path),
    remove: (paths) => respond("remove-files", paths),
  };
  const supabase = {
    auth: { getSession: async () => ({ data: { session: { user: { id: user } } } }) },
    rpc: (_name, args) => respond("targets", args, { data: day, error: null }),
    storage: { from: () => storage },
    from(table) {
      const filters = {};
      let method = "read";
      let body;
      let cursor;
      let singleton = false;
      const builder = {
        eq(key, value) {
          filters[key] = value;
          return this;
        },
        gt(key, value) {
          cursor = [key, value];
          return this;
        },
        select() {
          return this;
        },
        limit() {
          return this;
        },
        order() {
          return this;
        },
        single() {
          singleton = true;
          return this;
        },
        maybeSingle() {
          singleton = true;
          return this;
        },
        upsert(value) {
          method = "upsert";
          body = value;
          return this;
        },
        insert(value) {
          method = "insert";
          body = value;
          return this;
        },
        update(value) {
          method = "update";
          body = value;
          return this;
        },
        delete() {
          method = "delete";
          return this;
        },
        then(resolve, reject) {
          const label = `${method}:${table}`;
          if (method !== "read")
            return respond(
              label,
              body ?? { ...filters },
              method === "insert" ? { data: { id: "new-photo" }, error: null } : success,
            ).then(resolve, reject);
          const matches = rows[table].filter(
            (row) =>
              Object.entries(filters).every(([key, value]) => row[key] === value) &&
              (!cursor || row[cursor[0]] > cursor[1]),
          );
          return respond(label, filters, {
            data: singleton ? (matches[0] ?? null) : matches,
            error: null,
          }).then(resolve, reject);
        },
      };
      return builder;
    },
  };
  const api = presentationComponent("src/lib/store.ts", {
    react: { useCallback: (fn) => fn, useSyncExternalStore: (_, snapshot) => snapshot() },
    "@/integrations/supabase/client": { supabase },
    "@/lib/private-image-upload": {
      inspectPrivateImage: () =>
        respond("inspect", null, { extension: "jpg", mimeType: "image/jpeg" }),
    },
    "./workout-save": { createSaveQueue },
    "./query-pagination": pagination,
    "./types": types,
  });
  return {
    api,
    calls,
    hold(label) {
      const gate = { label, started: deferred(), reply: deferred() };
      gates.push(gate);
      return gate;
    },
    async switchTo(id) {
      user = id;
      api.clearBulk();
      await api.loadBulk(id, "owner");
    },
    data: () => api.useAppData(),
    actions: () => api.useActions(),
  };
}

test("late rejected day save cannot roll A's private notes into B's record", async () => {
  const f = fixture();
  await f.switchTo("A");
  const gate = f.hold("upsert:bulk_days");
  const save = f.actions().saveDay(day, { sleepHours: 7 });
  const result = assert.rejects(save, /Synthetic rejected write/);
  assert.equal((await gate.started.promise).payload.notes, "private-A");
  await f.switchTo("B");
  assert.equal(f.data().days[day].notes, "private-B");
  gate.reply.resolve(failure);
  await result;
  assert.equal(f.api.getBulkId(), "B");
  assert.equal(f.data().days[day].notes, "private-B");
});

test("late rejected week note cannot roll A's note into B", async () => {
  const f = fixture();
  await f.switchTo("A");
  const gate = f.hold("upsert:bulk_week_notes");
  const result = assert.rejects(
    f.actions().setWeekNote(week, "edited-A"),
    /Synthetic rejected write/,
  );
  await gate.started.promise;
  await f.switchTo("B");
  gate.reply.resolve(failure);
  await result;
  assert.equal(f.data().weekNotes[week], "week-B");
});

test("late acknowledged workout and failed targets from the first A visit cannot publish on return to A", async () => {
  const f = fixture();
  await f.switchTo("A");
  const workout = f.hold("upsert:bulk_workouts");
  const targets = f.hold("targets");
  const saved = f.actions().saveWorkout({ date: day, type: "old save" }, "A");
  const rejected = assert.rejects(
    f.actions().saveTargets({ calories: 3000 }),
    /Synthetic rejected write/,
  );
  await Promise.all([workout.started.promise, targets.started.promise]);
  await f.switchTo("B");
  await f.switchTo("A");
  await f.actions().saveTargets({ calories: 2500 });
  workout.reply.resolve(success);
  targets.reply.resolve(failure);
  await Promise.all([saved, rejected]);
  assert.equal(f.data().workouts[day].type, "workout-A");
  assert.equal(f.data().targets.calories, 2500);
});

test("new account saves the same date independently and old cleanup leaves its update pending", async () => {
  const f = fixture();
  await f.switchTo("A");
  const a = f.hold("upsert:bulk_days");
  const first = f.actions().saveDay(day, { notes: "edited-A" });
  await a.started.promise;
  await f.switchTo("B");
  const b = f.hold("upsert:bulk_days");
  const next = f.actions().saveDay(day, { notes: "edited-B" });
  await setImmediate();
  const started = f.calls.some(
    ({ label, payload }) => label === "upsert:bulk_days" && payload.bulk_profile_id === "B",
  );
  a.reply.resolve(success);
  await first;
  try {
    assert.ok(started, "B must not wait on A's save queue");
    await f.api.refreshBulk();
    assert.equal(f.data().days[day].notes, "edited-B");
  } finally {
    b.reply.resolve(success);
    await next;
  }
});

test("old queued day save cannot start a second write after A/B/A", async () => {
  const f = fixture();
  await f.switchTo("A");
  const gate = f.hold("upsert:bulk_days");
  const actions = f.actions();
  const first = actions.saveDay(day, { notes: "old A write" });
  await gate.started.promise;
  const queued = actions.saveDay(day, { notes: "old A queued write" });
  const outcome = queued.then(
    () => "written",
    (error) => error.message,
  );
  await f.switchTo("B");
  await f.switchTo("A");
  gate.reply.resolve(success);
  await first;
  assert.match(await outcome, /Account or plan changed/);
  assert.equal(f.calls.filter(({ label }) => label === "upsert:bulk_days").length, 1);
  assert.equal(f.data().days[day].notes, "private-A");
});

test("a readCurrent save returning from the first A visit cannot write on the second visit", async () => {
  const f = fixture();
  await f.switchTo("A");
  const read = f.hold("read:bulk_days");
  const save = f.actions().saveDay(day, { restDay: true }, true);
  const outcome = save.then(
    () => "written",
    (error) => error.message,
  );
  await read.started.promise;
  await f.switchTo("B");
  await f.switchTo("A");
  read.reply.resolve({ data: { payload: { notes: "old-A-read" } }, error: null });
  assert.match(await outcome, /Account or plan changed/);
  assert.equal(f.calls.filter(({ label }) => label === "upsert:bulk_days").length, 0);
});

test("acknowledged photo metadata for A is withheld from B", async () => {
  const f = fixture();
  await f.switchTo("A");
  const gate = f.hold("insert:bulk_photos");
  const adding = f.actions().addPhotoSet(day, 80);
  assert.equal((await gate.started.promise).bulk_profile_id, "A");
  await f.switchTo("B");
  gate.reply.resolve({ data: { id: "private-photo-A" }, error: null });
  await adding;
  assert.deepEqual(
    Array.from(f.data().photos, (row) => row.id),
    ["photo-b"],
  );
});

test("an image inspected under A cannot begin uploading under B", async () => {
  const f = fixture();
  await f.switchTo("A");
  const inspect = f.hold("inspect");
  const adding = f.actions().setPhotoImage("private-photo-A", "front", {});
  const outcome = adding.then(
    () => "uploaded",
    (error) => error.message,
  );
  await inspect.started.promise;
  await f.switchTo("B");
  inspect.reply.resolve({ extension: "jpg", mimeType: "image/jpeg" });
  assert.match(await outcome, /Account or plan changed/);
  assert.equal(f.calls.filter(({ label }) => label === "upload").length, 0);
});

test("an uploaded object keeps A's path and cannot trigger a new metadata write after switching", async () => {
  const f = fixture();
  await f.switchTo("A");
  const upload = f.hold("upload");
  const setting = assert.rejects(
    f.actions().setPhotoImage("private-photo-A", "front", {}),
    /Account or plan changed/,
  );
  assert.match(await upload.started.promise, /^A\/private-photo-A\/front-/);
  await f.switchTo("B");
  upload.reply.resolve(success);
  await setting;
  assert.equal(
    f.calls.some(({ label }) => label === "update:bulk_photos"),
    false,
  );
  assert.equal(f.data().photos[0].front, `signed:${photo.front_path}`);
});

test("a signed image from the first B visit cannot replace the URL or deletion paths on return", async () => {
  const f = fixture();
  await f.switchTo("B");
  const sign = f.hold("sign");
  const setting = f.actions().setPhotoImage(photo.id, "front", {});
  const uploaded = await sign.started.promise;
  assert.match(uploaded, /^B\/photo-b\/front-/);
  await f.switchTo("A");
  await f.switchTo("B");
  sign.reply.resolve({ data: { signedUrl: "signed:stale-visit" }, error: null });
  await setting;
  assert.equal(f.data().photos[0].front, `signed:${photo.front_path}`);
  await f.actions().deletePhotoSet(photo.id);
  assert.deepEqual(Array.from(f.calls.find(({ label }) => label === "remove-files").payload), [
    photo.front_path,
  ]);
});

for (const [table, method, field] of [
  ["bulk_days", "deleteDay", "days"],
  ["bulk_workouts", "deleteWorkout", "workouts"],
]) {
  test(`late ${method} acknowledgement leaves B's same-day record intact`, async () => {
    const f = fixture();
    await f.switchTo("A");
    const gate = f.hold(`delete:${table}`);
    const deleting = f.actions()[method](day);
    await gate.started.promise;
    await f.switchTo("B");
    const record = f.data()[field][day];
    gate.reply.resolve(success);
    await deleting;
    assert.equal(f.data()[field][day], record);
  });
}

test("photo deletion acknowledged after B/A/B does not remove current metadata or paths", async () => {
  const f = fixture();
  await f.switchTo("B");
  const gate = f.hold("delete:bulk_photos");
  const deleting = f.actions().deletePhotoSet(photo.id);
  await gate.started.promise;
  await f.switchTo("A");
  await f.switchTo("B");
  gate.reply.resolve(success);
  await deleting;
  assert.equal(f.data().photos[0]?.id, photo.id);
  await f.actions().deletePhotoSet(photo.id);
  assert.equal(f.calls.filter(({ label }) => label === "remove-files").length, 2);
});

test("backup import acknowledged after B takes over cannot reselect A", async () => {
  const f = fixture();
  await f.switchTo("A");
  const gate = f.hold("upsert:bulk_days");
  const importing = f.actions().importBackup({ days: { [day]: { date: day, notes: "backup-A" } } });
  await gate.started.promise;
  await f.switchTo("B");
  gate.reply.resolve(success);
  await importing;
  assert.equal(f.api.getBulkId(), "B");
  assert.equal(f.data().days[day].notes, "private-B");
});

test("an old backup callback that has just read its file cannot import into B", async () => {
  const f = fixture();
  await f.switchTo("A");
  const { importBackup } = f.actions();
  await f.switchTo("B");
  await importBackup({ days: { [day]: { date: day, notes: "backup-A" } } });
  assert.equal(f.calls.filter(({ label }) => label === "upsert:bulk_days").length, 0);
});

test("a partly dispatched import cannot start its remaining writes after switching", async () => {
  const f = fixture();
  await f.switchTo("A");
  const dayWrite = f.hold("upsert:bulk_days");
  const importing = assert.rejects(
    f.actions().importBackup({
      days: { [day]: { date: day, notes: "backup-A" } },
      workouts: { [day]: { date: day, type: "private-backup-workout" } },
    }),
    /Account or plan changed/,
  );
  await dayWrite.started.promise;
  await f.switchTo("B");
  dayWrite.reply.resolve(success);
  await importing;
  assert.equal(
    f.calls.some(({ label }) => label === "upsert:bulk_workouts"),
    false,
  );
  assert.equal(f.api.getBulkId(), "B");
});

test("a reset finishing after B takes over does not clear B's photo storage paths", async () => {
  const f = fixture();
  await f.switchTo("A");
  const gate = f.hold("delete:bulk_photos");
  const resetting = f.api.resetBulkData("A");
  await gate.started.promise;
  await f.switchTo("B");
  gate.reply.resolve(success);
  await resetting;
  await f.actions().deletePhotoSet(photo.id);
  assert.deepEqual(
    Array.from(f.calls.find(({ label }) => label === "remove-files")?.payload ?? []),
    [photo.front_path],
  );
});

test("same-scope concurrent day saves serialize, retain optimistic data over refresh, and roll back the latest failure", async () => {
  const f = fixture();
  await f.switchTo("A");
  const a = f.hold("upsert:bulk_days");
  const b = f.hold("upsert:bulk_days");
  const old = f.actions().saveDay(day, { notes: "first" });
  await a.started.promise;
  const next = assert.rejects(
    f.actions().saveDay(day, { notes: "second" }),
    /Synthetic rejected write/,
  );
  assert.equal(f.data().days[day].notes, "second");
  await f.api.refreshBulk();
  assert.equal(f.data().days[day].notes, "second");
  assert.equal(f.calls.filter(({ label }) => label === "upsert:bulk_days").length, 1);
  a.reply.resolve(success);
  await old;
  assert.equal((await b.started.promise).payload.notes, "second");
  b.reply.resolve(failure);
  await next;
  assert.equal(f.data().days[day].notes, "first");
  await f.actions().saveDay(day, { notes: "third" });
  assert.equal(f.data().days[day].notes, "third");
});
