import { expect, test } from "bun:test"
import {
  confidenceLabel,
  effortLabel,
  memoryFailure,
  memoryRows,
  protocolLabel,
  scopeLabel,
  taskStatus,
} from "../src/feature-plugins/valimart/presentation"

test("模型、置信度与记忆范围仅转换已知标识", () => {
  expect(["default", "none", "minimal", "medium", "xhigh", "custom"].map(effortLabel)).toEqual([
    "默认",
    "关闭",
    "极低",
    "中",
    "超高",
    "custom",
  ])
  expect(["company", "personal", "role", "custom"].map(scopeLabel)).toEqual([
    "公司记忆",
    "个人记忆",
    "岗位记忆",
    "custom",
  ])
  expect(["high", "medium", "low", "max"].map(confidenceLabel)).toEqual(["高", "中", "低", "max"])
  expect(["chat-completions", "responses", "messages", "images", "custom"].map(protocolLabel)).toEqual([
    "对话补全",
    "响应",
    "消息",
    "图片生成",
    "custom",
  ])
})

test("禅道状态只转换已知代码，保留自定义状态和标题", () => {
  expect(["wait", "doing", "pause", "done", "cancel", "closed"].map(taskStatus)).toEqual([
    "未开始",
    "进行中",
    "已暂停",
    "已完成",
    "已取消",
    "已关闭",
  ])
  expect(taskStatus("waiting-review")).toBe("waiting-review")
  expect(taskStatus("等待验收")).toBe("等待验收")
})

test("超时与业务失败分别显示，不重写网关的具体说明", () => {
  expect(memoryFailure("The operation timed out.")).toBe("读取记忆超时，请稍后重试。")
  expect(memoryFailure("POST /api/rpc/valimart.harness/memory: timeout")).toBe("读取记忆超时，请稍后重试。")
  expect(memoryFailure("索引正在刷新，请稍后查询。")).toBe("索引正在刷新，请稍后查询。")
  expect(memoryFailure("unrecognized error")).toBe("unrecognized error")
})

test("自动召回状态保留零值并区分配置和可用能力", () => {
  const rows = memoryRows({
    enabled: false,
    turns: 0,
    settings: { recall: false, record: true, intervalHours: 12 },
    capabilities: { recall: true, distill: false },
  })
  expect(rows).toEqual([
    { label: "自动召回", value: "关闭" },
    { label: "对话轮次", value: "0" },
    { label: "功能设置", value: "召回关 · 记录开 · 整理间隔 12 小时" },
    { label: "可用能力", value: "召回可用 · 提炼不可用" },
  ])
})

test("已知操作与错误使用中文，时间按本地时区显示", () => {
  const time = new Date(2026, 0, 23, 12, 34, 56)
  expect(
    memoryRows({ running: "distill", error: "record-failed", lastRecord: time.getTime(), lastDistill: null }),
  ).toEqual([
    { label: "当前操作", value: "提炼中" },
    { label: "最近错误", value: "记录失败" },
    { label: "上次记录", value: time.toLocaleString("zh-CN", { hour12: false }) },
  ])
})

test("未知字段和错误信息保持原文，空响应不产生虚构记录", () => {
  expect(memoryRows({ error: "新版本返回的提示", custom: "原始值" })).toEqual([
    { label: "最近错误", value: "新版本返回的提示" },
    { label: "custom", value: "原始值" },
  ])
  expect(memoryRows(null)).toEqual([])
  expect(memoryRows([])).toEqual([])
})
