import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
const script = "scripts/test-community-recognition-postgres.mjs";
const cleanEnv = Object.fromEntries(
  Object.entries(process.env).filter(
    ([n]) => !n.startsWith("PG") && !/DATABASE_URL$|SUPABASE.*(?:DB|DATABASE)/i.test(n),
  ),
);
test("isolated PostgreSQL harness refuses inherited connection credentials before creating resources", () => {
  const result = spawnSync(process.execPath, [script, "--check"], {
    env: { ...cleanEnv, PGHOST: "shared.example.invalid", PGPASSWORD: "DO_NOT_PRINT_THIS" },
    encoding: "utf8",
  });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /Refusing inherited database configuration/);
  assert.doesNotMatch(result.stdout + result.stderr, /DO_NOT_PRINT_THIS|cluster-create/);
});
test("isolated harness rejects remote/URL arguments rather than passing them to psql", () => {
  for (const args of [
    ["--host", "shared.example.invalid"],
    ["--url", "postgresql://shared.example.invalid/test"],
  ]) {
    const result = spawnSync(process.execPath, [script, ...args], {
      env: cleanEnv,
      encoding: "utf8",
    });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /No connection URL\/host is accepted/);
    assert.doesNotMatch(result.stdout, /cluster-create/);
  }
});
test("check-only mode requires all server executables and creates no cluster", () => {
  const result = spawnSync(process.execPath, [script, "--check"], {
    env: { ...cleanEnv, TEMPO_PG_BIN: "/private/tmp/tempo-no-such-server-bin" },
    encoding: "utf8",
  });
  assert.equal(result.status, 2);
  const info = JSON.parse(result.stdout);
  assert.equal(info.status, "UNAVAILABLE");
  assert.ok(info.missing.includes("postgres"));
  assert.doesNotMatch(result.stdout, /cluster-create|MATRIX_PASSED/);
});

test("historical fixture reproduces the exact independently reviewed unapplied migration bytes", async () => {
  const { readFile } = await import("node:fs/promises");
  const { createHash } = await import("node:crypto");
  const data = await readFile(
    new URL("./fixtures/community-recognition-reviewed.sql", import.meta.url),
  );
  assert.equal(
    createHash("sha256").update(data).digest("hex"),
    "e669b1de5e30ac0056a6eca327d731b58d8015d82e1ea7c5e2c5d5e7f87206f7",
  );
});
