// 模型使用量账本的后台写入适配：在独立 worker 线程中持有 modelUsageStore，
// 让 SQLite 的同步写锁在 worker 的事件循环上执行，而不阻塞网关的模型请求线程。
// 主线程通过 postMessage 发送有界聚合指令，本文件按 FIFO 串行处理并回送结果。
import { parentPort, workerData } from "node:worker_threads";
import { modelUsageStore } from "./model-usage.mjs";

const serializeError = (error) => ({
  name: error?.name ?? "Error",
  message: String(error?.message ?? error),
});

let store;
try {
  // clock 以可序列化的 clockMs 注入（测试用固定时钟）；生产缺省走 Date.now。
  const clock = workerData.clockMs == null ? Date.now : () => workerData.clockMs;
  store = modelUsageStore(workerData.file, workerData.tenantId, clock);
} catch (error) {
  // 构造失败：上报后释放端口让线程自行退出，避免账本不可用时主线程未及 terminate
  // 而令关服 / 浏览器 smoke 进程挂起。主线程握手失败也会 terminate 兜底。
  parentPort.postMessage({ type: "error", error: serializeError(error) });
  parentPort.unref();
}

if (store) {
  parentPort.postMessage({ type: "ready" });
  parentPort.on("message", ({ id, op, record, range, employee, ids }) => {
    try {
      let value;
      switch (op) {
        case "record":
          value = store.record(record);
          break;
        case "summary":
          value = store.summary(range, employee);
          break;
        case "query":
          value = store.query(range, employee);
          break;
        case "employees":
          // Node structured clone 直接支持 Map，无需转成条目数组。
          value = store.employees(ids, range);
          break;
        case "transports":
          value = store.transports(range, employee);
          break;
        case "close":
          store.close();
          value = "closed";
          break;
        default:
          value = undefined;
      }
      parentPort.postMessage({ id, ok: true, value });
    } catch (error) {
      parentPort.postMessage({ id, ok: false, error: serializeError(error) });
    }
  });
}
