import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createMemoryHistory } from "@tanstack/history";
import { QueryClient, queryOptions } from "@tanstack/react-query";
import { accountUI } from "./account-ui-fixture.mjs";
import { presentationComponent } from "./presentation-component-fixture.mjs";
import * as nutrition from "../src/lib/bulk-nutrition.ts";
import { nutritionCalendarSlots, nutritionWindow } from "../src/lib/progress-model-core.ts";
import { nutritionWeekSummary } from "../src/lib/bulk-progress.ts";
import { iso } from "../src/lib/calc.ts";
import { trackInAppHistory, backWithinApp } from "../src/lib/in-app-back.ts";
const ready = (data) => ({ data, isLoading: false, error: null });
const macros = { calories: 2400, protein: 140, carbs: 300, fat: 80 };
const today = iso(new Date());

function mealUI({
  mode = "overview",
  date = "2001-01-01",
  data = { day: null, entries: [], effectiveTargets: null },
  category = null,
} = {}) {
  const calls = [];
  const destinations = [];
  const invalidations = [];
  const dateChanges = [];
  const queryClient = new QueryClient();
  queryClient.invalidateQueries = async (arg) => invalidations.push(arg);
  const ui = accountUI(
    "src/components/BulkNutritionLog.tsx",
    "BulkNutritionLog",
    {
      "./NutritionDateStrip": { NutritionDateStrip: "NutritionDateStrip" },
      "@tanstack/react-query": {
        useQueryClient: () => queryClient,
      },
      "@tanstack/react-router": {
        Link: "Link",
        useNavigate: () => async (destination) => destinations.push(destination),
      },
      "@/lib/bulk-nutrition": nutrition,
      "@/lib/calc": { iso },
      "@/lib/network-errors": { userFacingError: () => "Could not save" },
      "@/lib/bulk-nutrition-query": {
        useBulkNutritionDay: () => ready(data),
        bulkNutritionDayQueryKey: (profile, date) => [profile, date],
        createBulkNutritionEntry: async (...args) => calls.push(args),
        updateBulkNutritionEntry: async (...args) => calls.push(args),
      },
      "@/lib/bulk-meal-presets-query": { useBulkMealPresets: () => ready([]) },
      "@/components/ui/drawer": {
        Drawer: "Drawer",
        DrawerContent: "DrawerContent",
        DrawerTitle: "DrawerTitle",
      },
      "@/components/ui/alert-dialog": {
        AlertDialog: "AlertDialog",
        AlertDialogAction: "AlertDialogAction",
        AlertDialogCancel: "AlertDialogCancel",
        AlertDialogContent: "AlertDialogContent",
        AlertDialogDescription: "AlertDialogDescription",
        AlertDialogFooter: "AlertDialogFooter",
        AlertDialogHeader: "AlertDialogHeader",
        AlertDialogTitle: "AlertDialogTitle",
      },
      "@/components/ui/native-select": { NativeSelect: "select" },
      "@/components/ui/input": { Input: "input" },
      "@/components/ui/textarea": { Textarea: "textarea" },
      "@/components/ui/button": { Button: "button" },
      "@/components/ui-kit": { Field: "label", DataError: "DataError", PendingLabel: "span" },
      sonner: { toast: { success: () => {} } },
    },
    {
      bulkProfileId: "owner",
      selectedDate: date,
      currentTargets: macros,
      onDateChange: (next) => dateChanges.push(next),
      mode,
      initialCategory: category,
    },
    { crypto: { randomUUID: () => "request" }, window: { confirm: () => true } },
  );
  return { ui, calls, destinations, invalidations, dateChanges };
}

test("calendar slots include every day across month boundaries without inserting missing intakes into analytics", () => {
  const days = [
    { date: "2026-09-29", calories: 2400, target: 2400, protein: 140, carbs: 300, fat: 80 },
    { date: "2026-10-02", calories: 0, target: null, protein: 0, carbs: 0, fat: 0 },
  ];
  const range = { start: "2026-09-29", end: "2026-10-02" };
  const model = nutritionWindow(days, 4, range.end, range);
  const slots = nutritionCalendarSlots(model.series, range);
  assert.deepEqual(
    slots.map((day) => day.date),
    ["2026-09-29", "2026-09-30", "2026-10-01", "2026-10-02"],
  );
  assert.deepEqual(
    slots.map((day) => day.calories),
    [2400, null, null, 0],
  );
  assert.equal(model.loggedDays, 2);
  assert.equal(model.knownTargetDays, 1);
  assert.equal(model.onTargetDays, 1);
  assert.equal(model.avgKcal, 1200);
  assert.equal(slots[1].onTarget, false);
  assert.equal(slots[1].target, null);
  assert.equal(
    nutritionCalendarSlots(model.series, { start: null, end: range.end })[0].date,
    "2026-09-29",
  );
});

test("unknown targets differ from zero and never become target adherence failures", () => {
  assert.equal(nutrition.nutritionSummary([], null).calories.status, "unknown");
  assert.equal(nutrition.nutritionSummary([], null).calories.target, null);
  assert.equal(nutrition.nutritionSummary([], { ...macros, calories: 0 }).calories.target, 0);
  const result = nutritionWeekSummary(
    [
      { logDate: "2026-10-05", calories: 2400, protein: 140, targetCalories: 2400 },
      { logDate: "2026-10-06", calories: 1800, protein: 120, targetCalories: null },
      { logDate: "2026-10-07", calories: null, protein: null, targetCalories: 2400 },
    ],
    "2026-10-05",
  );
  assert.equal(result.loggedDays, 2);
  assert.equal(result.targetedDays, 1);
  assert.equal(result.calorieAdherentDays, 1);
});

test("Meals shows compact category sections, retains unclassified entries and never substitutes current targets for history", () => {
  const entry = {
    id: "meal",
    name: "A very long preserved meal name",
    calories: 500,
    protein: 40,
    carbs: 60,
    fat: 12,
    ingredients: [],
    note: null,
    sourceType: "custom",
    mealCategory: null,
  };
  const f = mealUI({ data: { day: { targets: null }, entries: [entry] } });
  try {
    assert.match(f.ui.text(), /Target unavailable for this day/);
    for (const label of ["Breakfast", "Lunch", "Dinner", "Snacks", "Other logged meals"])
      assert.match(f.ui.text(), new RegExp(label));
    assert.doesNotMatch(f.ui.text(), /2400/);
    for (const category of nutrition.MEAL_CATEGORIES) {
      const link = f.ui
        .find("Link")
        .find((node) => node.props.children && node.props.search?.category === category);
      assert.equal(link.props.search.date, "2001-01-01");
      assert.equal(link.props.to, "/bulk/meals/add");
    }
    assert.ok(
      f.ui.find("button").some((node) => node.props["aria-label"] === `Edit ${entry.name}`),
    );
  } finally {
    f.ui.dispose();
  }
});

test("historical Add meal submits the selected date and category, clears only on success and uses date-neutral copy", async () => {
  const f = mealUI({ mode: "add", category: "dinner" });
  try {
    assert.doesNotMatch(f.ui.text(), /Add to today/);
    for (const [index, value] of ["Dinner", "600", "40", "70", "20"].entries())
      f.ui.find("input")[index].props.onChange({ target: { value } });
    f.ui.button("Add meal").props.onClick();
    await f.ui.flush();
    assert.equal(f.calls.length, 1);
    assert.equal(f.calls[0][0], "2001-01-01");
    assert.equal(f.calls[0][2].mealCategory, "dinner");
    assert.deepEqual(JSON.parse(JSON.stringify(f.destinations)), [
      { href: "/bulk/meals?date=2001-01-01", replace: true },
    ]);
  } finally {
    f.ui.dispose();
  }
});

test("date strip navigates the true local month boundary, indicates Today and disables future days", () => {
  const changes = [];
  const ui = accountUI(
    "src/components/NutritionDateStrip.tsx",
    "NutritionDateStrip",
    {
      "./TempoDateTimePicker": { TempoDatePicker: "TempoDatePicker" },
      "@/lib/calc": { iso },
    },
    { selectedDate: "2026-09-30", today: "2026-10-02", onChange: (date) => changes.push(date) },
  );
  try {
    const days = ui.find("button").filter((node) => node.props["aria-pressed"] !== undefined);
    assert.equal(days.length, 7);
    assert.equal(days.filter((node) => node.props["aria-pressed"]).length, 1);
    const next = days.find((node) => node.props["aria-label"] === "Thursday 1 October 2026");
    next.props.onClick();
    assert.equal(changes[0], "2026-10-01");
    assert.ok(days.some((node) => node.props.disabled));
    assert.equal(
      days.find((node) => node.props["aria-current"] === "date").props["aria-label"],
      "Friday 2 October 2026",
    );
    ui.find("TempoDatePicker")[0].props.onChange("2026-10-02");
    assert.equal(changes.at(-1), "2026-10-02");
  } finally {
    ui.dispose();
  }
});

test("Meals date browsing replaces search state: one Back returns to origin and Forward restores the last date", () => {
  const history = createMemoryHistory({ initialEntries: ["/bulk"] });
  trackInAppHistory(history);
  history.push("/bulk/meals?date=2026-09-30");
  const entryIndex = history.location.state.__TSR_index;
  const ui = accountUI("src/routes/_authenticated/bulk/meals.tsx", "Route", {
    "@tanstack/react-router": {
      createFileRoute: () => (options) => ({
        options,
        useSearch: () => ({
          date: new URLSearchParams(history.location.search).get("date") ?? undefined,
        }),
      }),
      useNavigate: () => (destination) =>
        history[destination.replace ? "replace" : "push"](
          `${destination.to}?date=${destination.search.date}`,
        ),
      Link: "Link",
    },
    "@/components/AppShell": { AppShell: "main", PageHeader: "header" },
    "@/components/BulkNutritionLog": { BulkNutritionLog: "BulkNutritionLog" },
    "@/components/PageSkeleton": { PageSkeleton: "PageSkeleton" },
    "@/components/ui/button": { Button: "button" },
    "@/lib/use-local-day": { useLocalDay: () => today },
    "@/lib/bulk-nutrition": nutrition,
    "@/lib/meals": {},
    "@/lib/store": {
      useBulkMeta: () => ({ bulkId: "owner" }),
      useAppData: () => ({ days: {}, targets: macros }),
    },
    "@/lib/bulk-access": { useMemberships: () => ready([]), bulkPlanModeFor: () => "public" },
  });
  try {
    assert.equal(ui.find("header")[0].props.compact, true);
    assert.equal(ui.find("header")[0].props.subtitle, undefined);
    assert.equal(ui.find("BulkNutritionLog")[0].props.selectedDate, "2026-09-30");
    for (const date of ["2026-10-01", "2026-09-29", "2026-09-28"])
      ui.find("BulkNutritionLog")[0].props.onDateChange(date);
    assert.equal(history.location.state.__TSR_index, entryIndex);
    assert.equal(backWithinApp(history), true);
    assert.equal(history.location.pathname, "/bulk");
    history.forward();
    assert.equal(ui.find("BulkNutritionLog")[0].props.selectedDate, "2026-09-28");
    const shortcut = ui.find("header")[0].props.action;
    assert.equal(shortcut.props["aria-label"], "Back to today");
    shortcut.props.onClick();
    assert.equal(ui.find("BulkNutritionLog")[0].props.selectedDate, today);
    assert.equal(ui.find("header")[0].props.action, undefined);
    assert.equal(history.location.state.__TSR_index, entryIndex);
  } finally {
    ui.dispose();
    history.destroy();
  }
});

test("nutrition query preserves unknown snapshots and drains capped entry pages with profile/date isolation", async () => {
  let cursor = null;
  const calls = [];
  const row = {
    id: "day",
    bulk_profile_id: "owner",
    log_date: "2001-01-01",
    target_calories: null,
  };
  const records = [
    { id: "1", sort_order: 2, meal_category: "breakfast" },
    { id: "2", sort_order: 1, meal_category: null },
  ].map((entry) => ({
    ...entry,
    nutrition_day_id: "day",
    source_type: "custom",
    calories: 0,
    protein_g: 0,
    carbs_g: 0,
    fat_g: 0,
    ingredient_snapshot: [],
  }));
  const supabase = {
    from: (table) => {
      const filters = [];
      const query = {
        select() {
          return this;
        },
        eq(...args) {
          filters.push(args);
          return this;
        },
        maybeSingle: async () => {
          calls.push(filters);
          return { data: row, error: null };
        },
        order() {
          return this;
        },
        limit() {
          return this;
        },
        gt(_, value) {
          cursor = value;
          return this;
        },
        then(resolve) {
          return Promise.resolve({
            data: cursor === null ? [records[0]] : cursor === "1" ? [records[1]] : [],
            error: null,
          }).then(resolve);
        },
      };
      return query;
    },
  };
  const q = presentationComponent("src/lib/bulk-nutrition-query.ts", {
    "@tanstack/react-query": { queryOptions },
    "@/integrations/supabase/client": { supabase },
    "./network-errors": {},
    "./calc": { iso },
  });
  const result = await q.bulkNutritionDayQueryOptions("owner", "2001-01-01").queryFn();
  assert.equal(result.day.targets, null);
  assert.deepEqual(calls[0], [
    ["bulk_profile_id", "owner"],
    ["log_date", "2001-01-01"],
  ]);
  assert.equal(result.entries.length, 2);
  assert.equal(result.entries[0].id, "2");
  assert.equal(result.entries[1].mealCategory, "breakfast");
});

test("Food tooltip distinguishes an empty slot from a genuine zero-calorie log", () => {
  const { ProgressChartTooltip } = presentationComponent("src/components/ProgressChartTooltip.tsx");
  const ui = accountUI(
    "src/components/ProgressChartTooltip.tsx",
    "ProgressChartTooltip",
    {},
    {
      kind: "food",
      active: true,
      payload: [{ payload: { date: "2026-10-01", calories: null, target: null } }],
    },
  );
  try {
    assert.match(ui.text(), /No meals logged/);
    assert.doesNotMatch(ui.text(), /0 kcal|Target/);
  } finally {
    ui.dispose();
  }
  assert.ok(
    ProgressChartTooltip({ kind: "food", active: true, payload: [{ payload: { calories: 0 } }] }),
  );
  const source = readFileSync(
    new URL("../src/routes/_authenticated/bulk/progress_.body_.food.tsx", import.meta.url),
    "utf8",
  );
  assert.match(source, /dataKey="plotCalories"/);
  assert.match(source, /filterNull=\{false\}/);
});

// ------------------------------------------- logged-meal edit sheet

const loggedEntry = {
  id: "meal",
  name: "Greek yogurt bowl",
  calories: 420,
  protein: 30,
  carbs: 45,
  fat: 10,
  ingredients: [],
  note: "with honey",
  sourceType: "custom",
  mealCategory: "breakfast",
};
const openEditor = (f) => {
  f.ui
    .find("button")
    .find((n) => n.props["aria-label"] === `Edit ${loggedEntry.name}`)
    .props.onClick();
};
const withEntry = (over = {}) =>
  mealUI({
    data: { day: { targets: macros }, entries: [{ ...loggedEntry, ...over }] },
    ...over.ui,
  });

test("tapping Edit opens a Drawer sheet (not an inline page form) with fields prefilled", () => {
  const f = withEntry();
  try {
    // Closed state: the sheet exists but is not open, and no editor inputs are on the page.
    assert.equal(f.ui.find("Drawer")[0].props.open, false);
    assert.equal(f.ui.find("input").length, 0);
    assert.doesNotMatch(f.ui.text(), /Edit logged entry/);

    openEditor(f);

    assert.equal(f.ui.find("Drawer")[0].props.open, true);
    assert.equal(f.ui.find("DrawerContent").length, 1);
    const inputs = f.ui.find("input");
    assert.equal(inputs[0].props.value, "Greek yogurt bowl"); // name
    assert.deepEqual(
      inputs.slice(1, 5).map((n) => n.props.value),
      ["420", "30", "45", "10"], // calories/protein/carbs/fat
    );
    assert.equal(f.ui.find("select")[0].props.value, "breakfast"); // category preserved
    assert.equal(f.ui.find("textarea")[0].props.value, "with honey"); // note
    assert.ok(f.ui.button("Save entry"));
    assert.ok(f.ui.button("Cancel"));
  } finally {
    f.ui.dispose();
  }
});

test("Save updates the existing entry exactly once, keeps the date, and refreshes totals", async () => {
  const f = mealUI({
    date: "2026-08-15",
    data: { day: { targets: macros }, entries: [loggedEntry] },
  });
  try {
    openEditor(f);
    f.ui.find("input")[0].props.onChange({ target: { value: "Greek yogurt bowl XL" } });
    const save = f.ui.button("Save entry");
    save.props.onClick();
    save.props.onClick(); // no double-submit
    await f.ui.flush();

    assert.equal(f.calls.length, 1); // exactly once
    assert.equal(f.calls[0][0].id, "meal"); // update (existing entry), not create/log
    assert.equal(f.calls[0][1].name, "Greek yogurt bowl XL");
    assert.equal(f.calls[0][1].mealCategory, "breakfast"); // category preserved
    assert.equal(f.calls[0][1].date, undefined); // not moved to another day
    assert.equal(f.dateChanges.length, 0); // historical date unchanged
    assert.ok(f.invalidations.length > 0); // daily totals/macros refresh
    assert.equal(f.ui.find("Drawer")[0].props.open, false); // sheet closed after save
  } finally {
    f.ui.dispose();
  }
});

test("Cancel with no changes closes the sheet and mutates nothing", () => {
  const f = withEntry();
  try {
    openEditor(f);
    f.ui.button("Cancel").props.onClick();
    assert.equal(f.calls.length, 0);
    assert.equal(f.ui.find("Drawer")[0].props.open, false);
    assert.equal(f.ui.find("AlertDialog")[0].props.open, false); // no discard prompt when clean
  } finally {
    f.ui.dispose();
  }
});

test("closing with unsaved edits opens a Tempo discard confirmation (no window.confirm)", () => {
  const f = withEntry();
  try {
    openEditor(f);
    f.ui.find("input")[0].props.onChange({ target: { value: "changed" } });
    f.ui.button("Cancel").props.onClick();

    assert.equal(f.ui.find("AlertDialog")[0].props.open, true);
    assert.match(f.ui.text(), /Discard changes\?/);
    assert.match(f.ui.text(), /Your meal edits haven/);
    assert.equal(f.ui.find("AlertDialogCancel")[0].props.children, "Keep editing");
    const discard = f.ui.find("AlertDialogAction").find((n) => n.props.children === "Discard");
    assert.ok(discard);
    assert.equal(f.calls.length, 0); // still no mutation while confirming
    discard.props.onClick();
    assert.equal(f.calls.length, 0); // discard never mutates
    assert.equal(f.ui.find("Drawer")[0].props.open, false); // editor closed on discard
  } finally {
    f.ui.dispose();
  }
});

test("Escape/backdrop (onOpenChange) closes a clean sheet and confirms a dirty one", () => {
  const clean = withEntry();
  try {
    openEditor(clean);
    clean.ui.find("Drawer")[0].props.onOpenChange(false); // Escape with no edits
    assert.equal(clean.ui.find("Drawer")[0].props.open, false);
    assert.equal(clean.ui.find("AlertDialog")[0].props.open, false);
  } finally {
    clean.ui.dispose();
  }
  const dirty = withEntry();
  try {
    openEditor(dirty);
    dirty.ui.find("input")[0].props.onChange({ target: { value: "x" } });
    dirty.ui.find("Drawer")[0].props.onOpenChange(false); // Escape with edits
    assert.equal(dirty.ui.find("AlertDialog")[0].props.open, true);
  } finally {
    dirty.ui.dispose();
  }
});

test("Meals has no inline edit form, no native confirm, and uses focus-trapping primitives", async () => {
  const { readFile } = await import("node:fs/promises");
  const src = await readFile(
    new URL("../src/components/BulkNutritionLog.tsx", import.meta.url),
    "utf8",
  );
  assert.doesNotMatch(src, /window\.confirm/); // no native confirm anywhere
  // The overview editor lives inside a Drawer (vaul: focus trap + Escape + restore), with the
  // discard prompt as a radix AlertDialog (focus trap). Edit no longer renders inline on the page.
  assert.match(src, /mode === "overview" \? \(\s*<Drawer/);
  assert.match(src, /from "@\/components\/ui\/drawer"/);
  assert.match(src, /Discard changes\?/);
});
