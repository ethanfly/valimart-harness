import { expect, test } from "bun:test"
import { Effect } from "effect"
import { Updater } from "../src/services/updater"

test("portable Valimart builds never manage an upstream installation", async () => {
  const updater = await Effect.runPromise(Updater.Service.pipe(Effect.provide(Updater.portable)))
  expect(await Effect.runPromise(updater.run())).toBeUndefined()
  expect(await Effect.runPromise(updater.method())).toBeUndefined()
  expect(updater.removal("npm")).toBeUndefined()
  const check = await Effect.runPromise(updater.check())
  expect(check?.type).toBe("unavailable")
  if (check?.type === "unavailable") expect(check.message).toContain("ethanfly/valimart-harness/releases")
  expect(await Effect.runPromise(Effect.flip(updater.upgrade("npm", "9.9.9")))).toBeInstanceOf(Error)
})
