import assert from "node:assert/strict";
import test from "node:test";
import { createZenTaoAssignmentFeed } from "../index.mjs";

const config = {
  port: 49301,
  database: "example_db",
  user: "feed_reader",
  password: "fixture-only",
  phpBinary: "no-such-feed-php-binary",
};
const request = { recipientAccount: "bob", afterActionID: 0, finalizedThrough: 9 };

test("configuration only accepts an explicit loopback port and one plain schema name", () => {
  for (const modification of [
    { database: "a;charset=utf8" },
    { port: 0 },
    { port: "3306" },
    { host: "remote" },
    { password: "" },
    { user: "root", password: undefined },
  ]) {
    assert.throws(() => createZenTaoAssignmentFeed({ ...config, ...modification }), TypeError);
  }
});

test("invalid accounts, boundaries and limits reject before any connection", async () => {
  const feed = createZenTaoAssignmentFeed(config);
  for (const modification of [
    { recipientAccount: "" },
    { recipientAccount: "amy,bob" },
    { recipientAccount: "x' OR 1=1" },
    { recipientAccount: "amy\n" },
    { recipientAccount: "CLOSED" },
    { recipientAccount: "guest" },
    { recipientAccount: "a".repeat(31) },
  ]) {
    await assert.rejects(feed.readPage({ ...request, ...modification }), TypeError);
    await assert.rejects(feed.assignedTaskIds(modification.recipientAccount), TypeError);
  }
  for (const modification of [
    { afterActionID: -1 },
    { afterActionID: 10 },
    { finalizedThrough: undefined },
    { finalizedThrough: 2 ** 32 },
    { limit: 0 },
    { limit: 201 },
    { limit: "1" },
  ]) {
    await assert.rejects(feed.readPage({ ...request, ...modification }), TypeError);
  }
});

test("worker failure rejects each operation without disclosing config", async () => {
  const feed = createZenTaoAssignmentFeed(config);
  for (const operation of [
    () => feed.getHighWater(),
    () => feed.readPage(request),
    () => feed.assignedTaskIds(request.recipientAccount),
  ]) {
    await assert.rejects(operation, { message: "ZenTao assignment feed unavailable" });
  }
});
