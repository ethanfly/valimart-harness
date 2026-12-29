export * as Valimart from "./valimart.js"

import { Schema } from "effect"
import { Rpc } from "./rpc.js"
import { optional } from "./schema.js"

export const Phase = Schema.Literals(["discovering", "needs-origin", "signed-out", "ready", "degraded"])
export type Phase = typeof Phase.Type

export const Employee = Schema.Struct({
  employeeId: Schema.String,
  displayName: Schema.String,
  roleId: Schema.String,
  writableScopes: Schema.Array(Schema.String),
}).annotate({ identifier: "Valimart.Employee" })
export type Employee = typeof Employee.Type

export const Status = Schema.Struct({
  phase: Phase,
  gatewayOrigin: optional(Schema.String),
  originSource: optional(Schema.Literals(["environment", "manual", "default", "local", "discovery"])),
  employee: optional(Employee),
  expiresAt: optional(Schema.Number),
  gatewayHealth: optional(Schema.Literals(["ready", "degraded", "unknown"])),
  gatewayReachable: optional(Schema.Boolean),
  modelCount: Schema.Number,
  defaultModel: optional(Schema.String),
  noticeCount: Schema.Number,
  lastError: optional(Schema.String),
}).annotate({ identifier: "Valimart.Status" })
export type Status = typeof Status.Type

export const GatewayResult = Schema.Struct({
  ok: Schema.Boolean,
  status: Schema.Number,
  message: optional(Schema.String),
  data: optional(Schema.Unknown),
}).annotate({ identifier: "Valimart.GatewayResult" })
export type GatewayResult = typeof GatewayResult.Type

export const Notice = Schema.Struct({
  id: Schema.Number,
  taskId: optional(Schema.Number),
  title: optional(Schema.String),
}).annotate({ identifier: "Valimart.Notice" })
export type Notice = typeof Notice.Type

const connection = {
  baseURL: Schema.String,
  protocol: Schema.Literals(["chat-completions", "responses", "messages"]),
}
const access = {
  id: optional(Schema.String),
  apiKey: optional(Schema.String),
  clearKey: optional(Schema.Boolean),
}

export const EndpointConfig = Schema.Struct({
  name: Schema.String,
  ...connection,
  models: Schema.Array(Schema.String),
  imageModels: optional(Schema.Array(Schema.String)),
}).annotate({ identifier: "Valimart.EndpointConfig" })
export type EndpointConfig = typeof EndpointConfig.Type

export const Endpoint = Schema.Struct({
  ...EndpointConfig.fields,
  id: Schema.String,
  hasKey: Schema.Boolean,
}).annotate({ identifier: "Valimart.Endpoint" })
export type Endpoint = typeof Endpoint.Type

export const EndpointRequest = Schema.Union([
  Schema.Struct({ action: Schema.Literal("list") }),
  Schema.Struct({ action: Schema.Literal("discover"), ...connection, ...access }),
  Schema.Struct({ action: Schema.Literal("save"), ...EndpointConfig.fields, ...access }),
  Schema.Struct({ action: Schema.Literal("delete"), id: Schema.String }),
]).annotate({ identifier: "Valimart.EndpointRequest" })
export type EndpointRequest = typeof EndpointRequest.Type

export const EndpointResult = Schema.Struct({
  ok: Schema.Boolean,
  message: optional(Schema.String),
  items: Schema.Array(Endpoint),
  discovered: optional(Schema.Array(Schema.String)),
  discoveredImages: optional(Schema.Array(Schema.String)),
}).annotate({ identifier: "Valimart.EndpointResult" })
export type EndpointResult = typeof EndpointResult.Type

const Empty = Schema.Struct({})
const Scope = Schema.Literals(["personal", "role", "company"])
const ActionField = Schema.Union([Schema.String, Schema.Number])
const Fields = Schema.Record(Schema.String, ActionField)
const JsonObject = Schema.Record(Schema.String, Schema.Unknown)

const LegacySource = { directory: optional(Schema.String), history: optional(Schema.String) }
export const LegacyRequest = Schema.Union([
  Schema.Struct({ action: Schema.Literal("preview"), ...LegacySource }),
  Schema.Struct({ action: Schema.Literal("import"), ...LegacySource, stamp: Schema.String }),
])
export type LegacyRequest = typeof LegacyRequest.Type
const LegacyCounts = {
  projects: Schema.Number,
  roots: Schema.Number,
  children: Schema.Number,
  archived: Schema.Number,
  existing: Schema.Number,
  pending: Schema.Number,
}
export const LegacyResult = Schema.Union([
  Schema.Struct({ phase: Schema.Literal("preview"), stamp: Schema.String, ...LegacyCounts }),
  Schema.Struct({
    phase: Schema.Literal("done"),
    ...LegacyCounts,
    imported: Schema.Number,
    failed: Schema.Number,
    skipped: Schema.Number,
  }),
  Schema.Struct({
    phase: Schema.Literal("error"),
    issue: Schema.Literals(["unavailable", "path", "index", "database", "changed", "read"]),
  }),
])
export type LegacyResult = typeof LegacyResult.Type

export const Definition = Rpc.define({
  id: "valimart.harness",
  methods: {
    legacySessions: {
      input: Schema.toStandardSchemaV1(LegacyRequest),
      output: Schema.toStandardSchemaV1(LegacyResult),
    },
    status: {
      input: Schema.toStandardSchemaV1(Empty),
      output: Schema.toStandardSchemaV1(Status),
    },
    configure: {
      input: Schema.toStandardSchemaV1(Schema.Struct({ origin: Schema.String })),
      output: Schema.toStandardSchemaV1(Status),
    },
    discover: {
      input: Schema.toStandardSchemaV1(Empty),
      output: Schema.toStandardSchemaV1(Status),
    },
    login: {
      input: Schema.toStandardSchemaV1(
        Schema.Struct({ account: Schema.String, password: Schema.String, expectedOrigin: optional(Schema.String) }),
      ),
      output: Schema.toStandardSchemaV1(Status),
    },
    logout: {
      input: Schema.toStandardSchemaV1(Empty),
      output: Schema.toStandardSchemaV1(Status),
    },
    endpoints: {
      input: Schema.toStandardSchemaV1(EndpointRequest),
      output: Schema.toStandardSchemaV1(EndpointResult),
    },
    models: {
      input: Schema.toStandardSchemaV1(Empty),
      output: Schema.toStandardSchemaV1(GatewayResult),
    },
    memory: {
      input: Schema.toStandardSchemaV1(Schema.Struct({ scope: Scope, query: optional(Schema.String) })),
      output: Schema.toStandardSchemaV1(GatewayResult),
    },
    memoryNote: {
      input: Schema.toStandardSchemaV1(Schema.Struct({ scope: Scope, text: Schema.String })),
      output: Schema.toStandardSchemaV1(GatewayResult),
    },
    memoryStatus: {
      input: Schema.toStandardSchemaV1(Empty),
      output: Schema.toStandardSchemaV1(GatewayResult),
    },
    memoryRecall: {
      input: Schema.toStandardSchemaV1(Schema.Struct({ payload: JsonObject })),
      output: Schema.toStandardSchemaV1(GatewayResult),
    },
    memoryTurn: {
      input: Schema.toStandardSchemaV1(Schema.Struct({ payload: JsonObject })),
      output: Schema.toStandardSchemaV1(GatewayResult),
    },
    memorySeal: {
      input: Schema.toStandardSchemaV1(Schema.Struct({ payload: JsonObject })),
      output: Schema.toStandardSchemaV1(GatewayResult),
    },
    tasks: {
      input: Schema.toStandardSchemaV1(Schema.Struct({ page: optional(Schema.Number) })),
      output: Schema.toStandardSchemaV1(GatewayResult),
    },
    task: {
      input: Schema.toStandardSchemaV1(Schema.Struct({ id: Schema.Number })),
      output: Schema.toStandardSchemaV1(GatewayResult),
    },
    taskAction: {
      input: Schema.toStandardSchemaV1(Schema.Struct({ id: Schema.Number, action: Schema.String, fields: Fields })),
      output: Schema.toStandardSchemaV1(GatewayResult),
    },
    taskNative: {
      input: Schema.toStandardSchemaV1(Schema.Struct({ id: optional(Schema.Number) })),
      output: Schema.toStandardSchemaV1(GatewayResult),
    },
    taskBinding: {
      input: Schema.toStandardSchemaV1(Empty),
      output: Schema.toStandardSchemaV1(GatewayResult),
    },
    taskBind: {
      input: Schema.toStandardSchemaV1(Schema.Struct({ account: Schema.String, password: Schema.String })),
      output: Schema.toStandardSchemaV1(GatewayResult),
    },
    notices: {
      input: Schema.toStandardSchemaV1(Empty),
      output: Schema.toStandardSchemaV1(GatewayResult),
    },
    noticeAck: {
      input: Schema.toStandardSchemaV1(Schema.Struct({ id: Schema.Number })),
      output: Schema.toStandardSchemaV1(GatewayResult),
    },
    shareConfig: {
      input: Schema.toStandardSchemaV1(Empty),
      output: Schema.toStandardSchemaV1(GatewayResult),
    },
    usage: {
      input: Schema.toStandardSchemaV1(Schema.Struct({ range: optional(Schema.Literals(["7d", "30d", "all"])) })),
      output: Schema.toStandardSchemaV1(GatewayResult),
    },
  },
  events: {
    changed: { schema: Schema.toStandardSchemaV1(Status) },
    notices: {
      schema: Schema.toStandardSchemaV1(Schema.Struct({ items: Schema.Array(Notice) })),
    },
  },
})
