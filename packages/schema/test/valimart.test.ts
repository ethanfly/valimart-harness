import { expect, test } from "bun:test"
import { Schema } from "effect"
import { Valimart } from "../src/valimart.js"

const definition = {
  name: "Local",
  baseURL: "http://localhost:1234/v1",
  protocol: "chat-completions",
  models: ["chat"],
} as const

test("endpoint commands distinguish public fields from write-only keys", () => {
  const save = { action: "save", ...definition } as const
  const encode = Schema.encodeSync(Valimart.EndpointRequest)
  expect(encode({ ...save, id: undefined, apiKey: undefined, clearKey: undefined })).toEqual(save)
  expect(encode({ ...save, apiKey: "test" })).toEqual({ ...save, apiKey: "test" })
  expect(Schema.is(Valimart.EndpointRequest)({ ...save, protocol: "other" })).toBe(false)
  expect(Schema.is(Valimart.EndpointRequest)({ action: "delete" })).toBe(false)
  const lookup = { action: "discover", baseURL: definition.baseURL, protocol: definition.protocol } as const
  expect(encode({ ...lookup, id: "first" })).toEqual({ ...lookup, id: "first" })
  expect(Schema.is(Valimart.EndpointRequest)({ ...lookup, protocol: "unknown" })).toBe(false)
  expect(
    Schema.decodeUnknownSync(Valimart.EndpointResult)({ ok: true, items: [], discovered: ["a", "b"], apiKey: "test" }),
  ).toEqual({ ok: true, items: [], discovered: ["a", "b"] })
  const result = { ok: true, items: [{ ...definition, id: "first", hasKey: true }] }
  expect(
    Schema.decodeUnknownSync(Valimart.EndpointResult)({
      ...result,
      items: [{ ...result.items[0], apiKey: "private" }],
    }),
  ).toEqual(result)
})
