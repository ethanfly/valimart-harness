import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { employeeDirectory, EMPLOYEE_SESSION_SECONDS, SESSION_SECONDS } from "../employees.mjs";
const staff = {
  employeeId: "lin",
  displayName: "小林",
  roleId: "design",
  password: "local-fixture-long-password",
  writableScopes: ["personal"],
};
test("sessions persist across reopen, expire, revoke on staff changes and isolate tenants", async (t) => {
  const home = await mkdtemp(join(tmpdir(), "huilima-dir-"));
  t.after(() => rm(home, { recursive: true, force: true }));
  let now = Date.now();
  const path = join(home, "staff.db");
  const open = (id) => employeeDirectory(path, id, () => now);
  let db = open("tenant");
  await db.provision(staff);
  const token = await db.login(staff.employeeId, staff.password);
  assert.ok(token);
  db.close();
  db = open("tenant");
  const other = open("other");
  try {
    assert.equal(other.session(token), null);
    assert.equal(db.session(token).roleId, "design");
    await db.provision({ ...staff, roleId: "support" });
    assert.equal(db.session(token), null);
    const next = await db.login(staff.employeeId, staff.password);
    const admin = await db.login(staff.employeeId, staff.password, "admin");
    assert.equal(db.session(next).roleId, "support");
    assert.equal(db.session(admin, "admin").roleId, "support");
    now += 60_000;
    assert.equal(db.renewEmployeeSession(admin), false);
    assert.equal(db.renewEmployeeSession(token), false);
    now += SESSION_SECONDS * 1000 - 60_000;
    assert.equal(db.session(admin, "admin"), null);
    assert.equal(db.session(next).roleId, "support");
    now += (EMPLOYEE_SESSION_SECONDS - SESSION_SECONDS) * 1000;
    assert.equal(db.session(next), null);
    assert.equal(await db.login(staff.employeeId, "wrong"), null);
  } finally {
    other.close();
    db.close();
  }
});
