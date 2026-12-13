import { useCallback, useSyncExternalStore } from "react";
import { supabase } from "@/integrations/supabase/client";
import { inspectPrivateImage } from "@/lib/private-image-upload";
import { withStartupDeadline } from "@/lib/startup";
import { createSaveQueue } from "./workout-save";
import { QUERY_PAGE_SIZE, readAllByKey } from "./query-pagination";
import {
  DEFAULT_DATA,
  type AppData,
  type DailyLog,
  type PhotoSet,
  type Targets,
  type Workout,
} from "./types";

type Json = never;
const json = (v: unknown) => v as Json;

export type BulkRole = "owner" | "editor" | "viewer";

let bulkId: string | null = null;
let role: BulkRole = "viewer";
let state: AppData | null = null;
const listeners = new Set<() => void>();

function createBulkScope() {
  return {
    queueWorkoutSave: createSaveQueue(),
    pendingDays: new Set<string>(),
    daySaveQueues: new Map<string, ReturnType<typeof createSaveQueue>>(),
    dayRevisions: new Map<string, number>(),
    pendingWeekNotes: new Set<string>(),
    targetsPending: false,
  };
}

let snapshotScope = createBulkScope();

function assertCurrentBulkScope(scope: typeof snapshotScope) {
  if (scope !== snapshotScope) throw new Error("Account or plan changed.");
}

function daySaveQueue(scope: typeof snapshotScope, date: string) {
  const queue = scope.daySaveQueues.get(date) ?? createSaveQueue();
  scope.daySaveQueues.set(date, queue);
  return queue;
}

type BulkSnapshot = { data: AppData; photoPaths: Map<string, string[]> };
type BulkPreload = { promise: Promise<BulkSnapshot>; snapshot?: BulkSnapshot };
const bulkPreloads = new Map<string, BulkPreload>();

function emit() {
  state = state ? { ...state } : null;
  listeners.forEach((l) => l());
}

function subscribe(cb: () => void) {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

export function useAppData(): AppData | null {
  return useSyncExternalStore(
    subscribe,
    () => state,
    () => null,
  );
}

export function useIsPublicBulk(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => !!state?.targets.trainingSetupPreference,
    () => false,
  );
}

export function useBulkMeta(): { bulkId: string | null; role: BulkRole } {
  return useSyncExternalStore(
    subscribe,
    () => metaSnapshot(),
    () => emptyMeta,
  );
}

type BulkMeta = { bulkId: string | null; role: BulkRole };
const emptyMeta: BulkMeta = { bulkId: null, role: "viewer" };
let meta: BulkMeta = emptyMeta;
function metaSnapshot() {
  if (meta.bulkId !== bulkId || meta.role !== role) meta = { bulkId, role };
  return meta;
}

export const getBulkId = () => bulkId;
export const getBulkRole = () => role;
export const canWrite = () => role === "owner" || role === "editor";
export const isOwner = () => role === "owner";

/** Select access context without fetching history. Only deep screens call loadBulk. */
export function selectBulk(id: string, r: BulkRole) {
  if (bulkId === id && role === r) return;
  if (bulkId !== id) {
    snapshotScope = createBulkScope();
    state = null;
    photoPaths.clear();
  }
  bulkId = id;
  role = r;
  emit();
}

/** Storage object paths per photo set, needed to clean up files on delete. */
const photoPaths = new Map<string, string[]>();

async function signPhotos(rows: PhotoRow[]): Promise<PhotoSet[]> {
  const paths = rows.flatMap((r) =>
    [r.front_path, r.side_path, r.back_path].filter((p): p is string => !!p),
  );
  const map = new Map<string, string>();
  for (let offset = 0; offset < paths.length; offset += QUERY_PAGE_SIZE) {
    const { data } = await supabase.storage
      .from("bulk-progress-photos")
      .createSignedUrls(paths.slice(offset, offset + QUERY_PAGE_SIZE), 60 * 60);
    data?.forEach((s) => {
      if (s.path && s.signedUrl) map.set(s.path, s.signedUrl);
    });
  }
  return rows.map((r) => ({
    id: r.id,
    date: r.taken_on,
    ...(r.weight != null ? { weight: Number(r.weight) } : {}),
    ...(r.front_path ? { front: map.get(r.front_path) } : {}),
    ...(r.side_path ? { side: map.get(r.side_path) } : {}),
    ...(r.back_path ? { back: map.get(r.back_path) } : {}),
  }));
}

type PhotoRow = {
  id: string;
  taken_on: string;
  weight: number | null;
  front_path: string | null;
  side_path: string | null;
  back_path: string | null;
};

async function fetchBulkSnapshot(id: string): Promise<BulkSnapshot> {
  const [targets, days, workouts, notes, photos] = await Promise.all([
    supabase.from("bulk_targets").select("payload").eq("bulk_profile_id", id).maybeSingle(),
    readAllByKey(
      (cursor) => {
        let query = supabase
          .from("bulk_days")
          .select("day,payload")
          .eq("bulk_profile_id", id)
          .order("day")
          .limit(QUERY_PAGE_SIZE);
        if (cursor) query = query.gt("day", cursor);
        return query;
      },
      (row) => row.day,
    ),
    readAllByKey(
      (cursor) => {
        let query = supabase
          .from("bulk_workouts")
          .select("day,payload")
          .eq("bulk_profile_id", id)
          .order("day")
          .limit(QUERY_PAGE_SIZE);
        if (cursor) query = query.gt("day", cursor);
        return query;
      },
      (row) => row.day,
    ),
    readAllByKey(
      (cursor) => {
        let query = supabase
          .from("bulk_week_notes")
          .select("week_start,note")
          .eq("bulk_profile_id", id)
          .order("week_start")
          .limit(QUERY_PAGE_SIZE);
        if (cursor) query = query.gt("week_start", cursor);
        return query;
      },
      (row) => row.week_start,
    ),
    readAllByKey(
      (cursor) => {
        let query = supabase
          .from("bulk_photos")
          .select("id,taken_on,weight,front_path,side_path,back_path")
          .eq("bulk_profile_id", id)
          .order("id")
          .limit(QUERY_PAGE_SIZE);
        if (cursor) query = query.gt("id", cursor);
        return query;
      },
      (row) => row.id,
    ),
  ]);

  if (targets.error) throw new Error(targets.error.message);

  const next: AppData = {
    days: {},
    workouts: {},
    weekNotes: {},
    photos: await signPhotos(
      photos.sort((a, b) => a.taken_on.localeCompare(b.taken_on) || a.id.localeCompare(b.id)),
    ),
    targets: { ...DEFAULT_DATA.targets, ...((targets.data?.payload ?? {}) as Partial<Targets>) },
  };
  days.forEach((row) => {
    next.days[row.day] = { ...(row.payload as DailyLog), date: row.day };
  });
  workouts.forEach((row) => {
    next.workouts[row.day] = row.payload as Workout;
  });
  notes.forEach((row) => {
    next.weekNotes[row.week_start] = row.note;
  });

  return {
    data: next,
    photoPaths: new Map(
      photos.map((row) => [
        row.id,
        [row.front_path, row.side_path, row.back_path].filter((path): path is string => !!path),
      ]),
    ),
  };
}

function publishBulkSnapshot(snapshot: BulkSnapshot) {
  photoPaths.clear();
  for (const [id, paths] of snapshot.photoPaths) photoPaths.set(id, paths);
  state = snapshot.data;
}

/** Starts the owner-only Bulk snapshot reads before the route commits. */
export function prefetchBulk(id: string) {
  if (bulkId === id && state) return Promise.resolve();
  const existing = bulkPreloads.get(id);
  if (existing) return existing.promise.then(() => undefined);
  const preload = {} as BulkPreload;
  preload.promise = fetchBulkSnapshot(id)
    .then((snapshot) => {
      if (bulkPreloads.get(id) === preload) preload.snapshot = snapshot;
      return snapshot;
    })
    .catch((error) => {
      if (bulkPreloads.get(id) === preload) bulkPreloads.delete(id);
      throw error;
    });
  bulkPreloads.set(id, preload);
  window.setTimeout(() => {
    if (bulkPreloads.get(id) === preload) bulkPreloads.delete(id);
  }, 60_000);
  return preload.promise.then(() => undefined);
}

export async function loadBulk(id: string, r: BulkRole) {
  if (bulkId === id && state) {
    if (role !== r) {
      role = r;
      emit();
    }
    return;
  }
  const preload = bulkPreloads.get(id);
  selectBulk(id, r);
  const scope = snapshotScope;
  if (preload?.snapshot) {
    publishBulkSnapshot(preload.snapshot);
    bulkPreloads.delete(id);
    emit();
    return;
  }
  try {
    const next = preload ? await preload.promise : await fetchBulkSnapshot(id);
    if (snapshotScope !== scope || bulkId !== id) return;
    publishBulkSnapshot(next);
    if (bulkPreloads.get(id) === preload) bulkPreloads.delete(id);
    emit();
  } catch (error) {
    if (snapshotScope !== scope || bulkId !== id) return;
    snapshotScope = createBulkScope();
    bulkId = null;
    state = null;
    emit();
    throw error;
  }
}

/** Refreshes server data without clearing the visible snapshot or local in-flight edits. */
export async function refreshBulk() {
  if (!bulkId || !state) return false;
  const id = bulkId;
  const local = state;
  const scope = snapshotScope;
  const snapshot = await fetchBulkSnapshot(id);
  if (snapshotScope !== scope || bulkId !== id || !state) return false;
  const next = snapshot.data;
  scope.pendingDays.forEach((day) => {
    if (local.days[day]) next.days[day] = local.days[day];
  });
  scope.pendingWeekNotes.forEach((week) => {
    if (local.weekNotes[week] != null) next.weekNotes[week] = local.weekNotes[week];
  });
  if (scope.targetsPending) next.targets = local.targets;
  publishBulkSnapshot(snapshot);
  emit();
  return true;
}

/**
 * Owner-only wipe of a plan's logged data. Usable even when the plan is not
 * the one currently loaded in the store (for example from the profile page).
 */
export async function resetBulkData(
  id: string,
  opts: { photos: boolean; targets: boolean } = { photos: true, targets: false },
) {
  const scope = snapshotScope;
  for (const table of ["bulk_days", "bulk_workouts", "bulk_week_notes"] as const) {
    assertCurrentBulkScope(scope);
    const { error } = await supabase.from(table).delete().eq("bulk_profile_id", id);
    if (error) throw new Error(error.message);
  }
  if (opts.photos) {
    assertCurrentBulkScope(scope);
    const { data: rows } = await supabase
      .from("bulk_photos")
      .select("front_path,side_path,back_path")
      .eq("bulk_profile_id", id);
    const all = (rows ?? []).flatMap((r) =>
      [r.front_path, r.side_path, r.back_path].filter((p): p is string => !!p),
    );
    assertCurrentBulkScope(scope);
    if (all.length) await supabase.storage.from("bulk-progress-photos").remove(all);
    assertCurrentBulkScope(scope);
    const { error } = await supabase.from("bulk_photos").delete().eq("bulk_profile_id", id);
    if (error) throw new Error(error.message);
    if (scope === snapshotScope && bulkId === id) photoPaths.clear();
  }
  if (opts.targets) {
    assertCurrentBulkScope(scope);
    const { error } = await supabase
      .from("bulk_targets")
      .upsert(
        { bulk_profile_id: id, payload: json(DEFAULT_DATA.targets) },
        { onConflict: "bulk_profile_id" },
      );
    if (error) throw new Error(error.message);
  }
  if (scope === snapshotScope && bulkId === id) await loadBulk(id, role);
}

export function clearBulk() {
  snapshotScope = createBulkScope();
  photoPaths.clear();
  bulkId = null;
  state = null;
  bulkPreloads.clear();
  emit();
}

export function useActions() {
  // A handler may resume after a file read, upload preparation, or queued save.
  const scope = useSyncExternalStore(
    subscribe,
    () => snapshotScope,
    () => null,
  );
  const saveDay = useCallback(
    async (date: string, patch: Partial<DailyLog>, readCurrent = false) => {
      if (!scope) return;
      assertCurrentBulkScope(scope);
      if (readCurrent) {
        if (!bulkId || !canWrite()) throw new Error("This day cannot be edited.");
        // Today does not hydrate history. Merge the complete current-day payload inside the same
        // save queue so rest-day changes preserve sleep, nutrition, notes and concurrent local saves.
        const id = bulkId;
        const queue = daySaveQueue(scope, date);
        await queue(async () => {
          assertCurrentBulkScope(scope);
          if (bulkId !== id || !canWrite()) throw new Error("Account or plan changed.");
          const { data, error } = await supabase
            .from("bulk_days")
            .select("payload")
            .eq("bulk_profile_id", id)
            .eq("day", date)
            .maybeSingle();
          if (error) throw error;
          assertCurrentBulkScope(scope);
          if (bulkId !== id || !canWrite()) throw new Error("Account or plan changed.");
          const merged = { ...(data?.payload as DailyLog | undefined), ...patch, date };
          const result = await supabase
            .from("bulk_days")
            .upsert(
              { bulk_profile_id: id, day: date, payload: json(merged) },
              { onConflict: "bulk_profile_id,day" },
            );
          if (result.error) throw result.error;
          if (scope === snapshotScope && state && bulkId === id) {
            state.days[date] = merged;
            emit();
          }
        });
        return;
      }
      if (!state || !bulkId || !canWrite()) return;
      const previous = state.days[date];
      const merged: DailyLog = { ...state.days[date], ...patch, date };
      const id = bulkId;
      const version = (scope.dayRevisions.get(date) ?? 0) + 1;
      scope.dayRevisions.set(date, version);
      state.days[date] = merged;
      scope.pendingDays.add(date);
      emit();
      const queue = daySaveQueue(scope, date);
      try {
        await queue(async () => {
          assertCurrentBulkScope(scope);
          if (bulkId !== id || !canWrite()) throw new Error("Account or plan changed.");
          const { error } = await supabase
            .from("bulk_days")
            .upsert(
              { bulk_profile_id: id, day: date, payload: json(merged) },
              { onConflict: "bulk_profile_id,day" },
            );
          if (error) throw new Error(error.message);
        });
      } catch (error) {
        if (scope === snapshotScope && state && scope.dayRevisions.get(date) === version) {
          if (previous) state.days[date] = previous;
          else delete state.days[date];
          emit();
        }
        throw error;
      } finally {
        if (scope.dayRevisions.get(date) === version) scope.pendingDays.delete(date);
      }
    },
    [scope],
  );

  const saveWorkout = useCallback(
    async (workout: Workout, expectedUserId?: string, onAcknowledged?: () => void) => {
      if (!scope || !state || !bulkId || !canWrite())
        throw new Error("This workout cannot be edited.");
      assertCurrentBulkScope(scope);
      if (!expectedUserId) throw new Error("Reopen Training before saving this workout.");
      const id = bulkId;
      return scope.queueWorkoutSave(async () => {
        assertCurrentBulkScope(scope);
        const current = await supabase.auth.getSession();
        assertCurrentBulkScope(scope);
        if (bulkId !== id || !canWrite() || current.data.session?.user.id !== expectedUserId)
          throw new Error("Account or plan changed. Reopen Training before saving.");
        const { error, status } = await supabase
          .from("bulk_workouts")
          .upsert(
            { bulk_profile_id: id, day: workout.date, payload: json(workout) },
            { onConflict: "bulk_profile_id,day" },
          );
        if (error) throw Object.assign(new Error(error.message), { status });
        // Completed totals use server-confirmed saves only.
        if (scope !== snapshotScope) return false;
        try {
          onAcknowledged?.();
          const after = await withStartupDeadline(supabase.auth.getSession(), "workout session");
          if (
            scope === snapshotScope &&
            state &&
            bulkId === id &&
            after.data.session?.user.id === expectedUserId
          ) {
            state.workouts = { ...state.workouts, [workout.date]: workout };
            emit();
            return true;
          }
        } catch {
          // Persistence was acknowledged. A session read can only affect this local projection.
        }
        return false;
      });
    },
    [scope],
  );

  const setWeekNote = useCallback(
    async (weekStart: string, note: string) => {
      if (!scope || scope !== snapshotScope || !state || !bulkId || !canWrite()) return;
      const id = bulkId;
      const previous = state.weekNotes[weekStart];
      state.weekNotes[weekStart] = note;
      scope.pendingWeekNotes.add(weekStart);
      emit();
      try {
        assertCurrentBulkScope(scope);
        const { error } = await supabase
          .from("bulk_week_notes")
          .upsert(
            { bulk_profile_id: id, week_start: weekStart, note },
            { onConflict: "bulk_profile_id,week_start" },
          );
        if (error) throw new Error(error.message);
      } catch (error) {
        if (scope === snapshotScope && state) {
          if (previous == null) delete state.weekNotes[weekStart];
          else state.weekNotes[weekStart] = previous;
          emit();
        }
        throw error;
      } finally {
        scope.pendingWeekNotes.delete(weekStart);
      }
    },
    [scope],
  );

  const saveTargets = useCallback(
    async (targets: Pick<Targets, "calories" | "protein" | "carbs" | "fat"> & Partial<Targets>) => {
      if (!scope || scope !== snapshotScope || !state || !bulkId || !canWrite()) return;
      const id = bulkId;
      const previous = state.targets;
      // Keep compatibility defaults in memory only; raw saves must preserve absent legacy fields.
      state.targets = { ...DEFAULT_DATA.targets, ...targets };
      scope.targetsPending = true;
      emit();
      try {
        assertCurrentBulkScope(scope);
        // Current settings and today's snapshot are saved together. Older days are untouched.
        const { data, error } = await supabase.rpc("save_bulk_targets_for_local_day", {
          _profile: id,
          _targets: json(targets),
          _timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        });
        if (error) throw new Error(error.message);
        return data;
      } catch (error) {
        if (scope === snapshotScope && state) {
          state.targets = previous;
          emit();
        }
        throw error;
      } finally {
        scope.targetsPending = false;
      }
    },
    [scope],
  );

  const addPhotoSet = useCallback(
    async (date: string, weight?: number) => {
      if (!scope || scope !== snapshotScope || !state || !bulkId || !canWrite()) return;
      const { data } = await supabase
        .from("bulk_photos")
        .insert({ bulk_profile_id: bulkId, taken_on: date, weight: weight ?? null })
        .select("id")
        .single();
      if (!data || !state || scope !== snapshotScope) return;
      state.photos = [...state.photos, { id: data.id, date, ...(weight ? { weight } : {}) }].sort(
        (a, b) => a.date.localeCompare(b.date),
      );
      emit();
    },
    [scope],
  );

  const setPhotoImage = useCallback(
    async (photoId: string, slot: "front" | "side" | "back", file: File) => {
      if (!scope || !state || !bulkId || !canWrite()) throw new Error("Bulk photo access denied");
      assertCurrentBulkScope(scope);
      const id = bulkId;
      const imageType = await inspectPrivateImage(file);
      assertCurrentBulkScope(scope);
      if (!canWrite()) throw new Error("Bulk photo access denied");
      const extension = imageType.extension;
      const path = `${id}/${photoId}/${slot}-${Date.now()}.${extension}`;
      const bucket = supabase.storage.from("bulk-progress-photos");
      const up = await bucket.upload(path, file, {
        contentType: imageType.mimeType,
      });
      if (up.error) throw up.error;
      assertCurrentBulkScope(scope);
      const updated = await supabase
        .from("bulk_photos")
        .update(json({ [`${slot}_path`]: path }))
        .eq("id", photoId)
        .eq("bulk_profile_id", id);
      if (updated.error) {
        if (scope === snapshotScope) await bucket.remove([path]);
        throw updated.error;
      }
      if (scope !== snapshotScope) return;
      const { data, error } = await bucket.createSignedUrl(path, 60 * 60);
      if (scope !== snapshotScope || !state) return;
      if (error || !data?.signedUrl) throw error ?? new Error("Could not load uploaded photo");
      state.photos = state.photos.map((p) =>
        p.id === photoId ? { ...p, [slot]: data.signedUrl } : p,
      );
      photoPaths.set(photoId, [
        ...(photoPaths.get(photoId) ?? []).filter(
          (existing) => !existing.split("/").at(-1)?.startsWith(`${slot}-`),
        ),
        path,
      ]);
      emit();
    },
    [scope],
  );

  const importBackup = useCallback(
    async (parsed: AppData) => {
      if (!scope || scope !== snapshotScope || !bulkId || !canWrite()) return;
      const id = bulkId;
      const days = Object.values(parsed.days ?? {}).map((d) => ({
        bulk_profile_id: id,
        day: d.date,
        payload: json(d),
      }));
      const workouts = Object.values(parsed.workouts ?? {}).map((w) => ({
        bulk_profile_id: id,
        day: w.date,
        payload: json(w),
      }));
      const notes = Object.entries(parsed.weekNotes ?? {}).map(([week_start, note]) => ({
        bulk_profile_id: id,
        week_start,
        note,
      }));
      if (days.length)
        await supabase.from("bulk_days").upsert(days, { onConflict: "bulk_profile_id,day" });
      if (workouts.length) {
        assertCurrentBulkScope(scope);
        await supabase
          .from("bulk_workouts")
          .upsert(workouts, { onConflict: "bulk_profile_id,day" });
      }
      if (notes.length) {
        assertCurrentBulkScope(scope);
        await supabase
          .from("bulk_week_notes")
          .upsert(notes, { onConflict: "bulk_profile_id,week_start" });
      }
      if (parsed.targets) {
        assertCurrentBulkScope(scope);
        await supabase
          .from("bulk_targets")
          .upsert(
            { bulk_profile_id: id, payload: json({ ...DEFAULT_DATA.targets, ...parsed.targets }) },
            { onConflict: "bulk_profile_id" },
          );
      }
      if (scope === snapshotScope) await loadBulk(id, role);
    },
    [scope],
  );

  const deletePhotoSet = useCallback(
    async (photoId: string) => {
      if (!scope || scope !== snapshotScope || !state || !bulkId || !isOwner()) return;
      const id = bulkId;
      const paths = photoPaths.get(photoId) ?? [];
      if (paths.length) await supabase.storage.from("bulk-progress-photos").remove(paths);
      assertCurrentBulkScope(scope);
      const { error } = await supabase
        .from("bulk_photos")
        .delete()
        .eq("id", photoId)
        .eq("bulk_profile_id", id);
      if (error) throw new Error(error.message);
      if (scope !== snapshotScope || !state) return;
      photoPaths.delete(photoId);
      state.photos = state.photos.filter((p) => p.id !== photoId);
      emit();
    },
    [scope],
  );

  const deleteDay = useCallback(
    async (date: string) => {
      if (!scope || scope !== snapshotScope || !state || !bulkId || !isOwner()) return;
      const { error } = await supabase
        .from("bulk_days")
        .delete()
        .eq("bulk_profile_id", bulkId)
        .eq("day", date);
      if (error) throw new Error(error.message);
      if (scope !== snapshotScope || !state) return;
      delete state.days[date];
      emit();
    },
    [scope],
  );

  const deleteWorkout = useCallback(
    async (date: string) => {
      if (!scope || scope !== snapshotScope || !state || !bulkId || !isOwner()) return;
      const { error } = await supabase
        .from("bulk_workouts")
        .delete()
        .eq("bulk_profile_id", bulkId)
        .eq("day", date);
      if (error) throw new Error(error.message);
      if (scope !== snapshotScope || !state) return;
      delete state.workouts[date];
      emit();
    },
    [scope],
  );

  /** Owner-only wipe. Keeps the plan and its people, removes the logged data. */
  const resetBulkPlan = useCallback(
    async (opts: { photos: boolean; targets: boolean } = { photos: true, targets: false }) => {
      if (!scope || scope !== snapshotScope || !bulkId || !isOwner()) return;
      await resetBulkData(bulkId, opts);
    },
    [scope],
  );

  return {
    saveDay,
    saveWorkout,
    setWeekNote,
    saveTargets,
    addPhotoSet,
    setPhotoImage,
    importBackup,
    deletePhotoSet,
    deleteDay,
    deleteWorkout,
    resetBulkPlan,
  };
}
