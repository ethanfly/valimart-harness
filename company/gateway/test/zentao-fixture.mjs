import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { bankFor } from "../memory/memory.mjs";

export async function startZenTaoFixture(
  home,
  staff,
  webRequestType = "PATH_INFO",
  prebound = true,
) {
  const useGet = webRequestType === "GET";
  const api = useGet ? "/zentao/api.php/v1" : "/api.php/v1";
  const listPage = useGet ? "/zentao/index.php?m=my&f=work&mode=task" : "/my-work-task.html";
  const detailPage = (id) =>
    useGet ? `/zentao/index.php?m=task&f=view&taskID=${id}` : `/task-view-${id}.html`;
  const storyPage = useGet
    ? "/zentao/index.php?m=execution&f=linkStory&executionID=31"
    : "/execution-linkStory-31.html";
  const loginPage = useGet ? "/zentao/index.php?m=user&f=login" : "/index.php?m=user&f=login";
  const account = "design.qa";
  const token = randomBytes(32).toString("hex");
  const dir = join(home, "zentao");
  await mkdir(dir, { mode: 0o700 });
  if (prebound)
    await writeFile(
      join(dir, `${bankFor(staff, "personal")}.json`),
      JSON.stringify({ account, token }),
      {
        mode: 0o600,
      },
    );

  const tasks = [
    { id: 71, name: "核对交付清单", deadline: "2026-11-30" },
    { id: 72, name: "整理会议记录", deadline: "2026-12-01" },
  ].map((task) => ({
    ...task,
    status: task.id === 72 ? "doing" : "wait",
    execution: 31,
    type: "devel",
    desc: "<p>核实交接材料</p>",
    pri: 3,
    estimate: 3,
    left: 3,
    consumed: 0,
    openedBy: account,
    realStarted: task.id === 72 ? "2026-11-30 09:00:00" : "",
    assignedTo: { account, realname: staff.displayName },
    operateMenu: task.id === 72 ? ["assignTo", "finish", "recordWorkhour"] : ["assignTo"],
  }));

  const nativeChecks = { issued: 0, received: 0, detailReads: 0 };
  const redirectTarget = createServer((_req, res) => {
    nativeChecks.received += 1;
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end("<!doctype html><h1>跨源页面</h1>");
  });
  redirectTarget.listen(0, "127.0.0.1");
  await once(redirectTarget, "listening");
  const server = createServer(async (req, res) => {
    const send = (status, data = {}) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(data));
    };
    const { pathname, searchParams } = new URL(req.url, "http://127.0.0.1");
    const loginTask = (id) => `${loginPage}&referer=${encodeURIComponent(detailPage(id))}`;
    if (req.method === "GET" && req.url === loginTask(71)) {
      if (req.headers.token || /huilima/.test(req.headers.cookie ?? "")) return send(403);
      res.writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        "Set-Cookie": "zentao_fixture=logged-in; HttpOnly; SameSite=Strict; Path=/",
      });
      return res.end(
        `<!doctype html><h1>禅道登录</h1><a href="${detailPage(71).replaceAll("&", "&amp;")}">模拟登录并返回任务</a>`,
      );
    }
    if (req.method === "GET" && req.url === listPage) {
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      return res.end(
        `<!doctype html><h1>禅道原生任务列表</h1><a href="${detailPage(72)}">整理会议记录</a>`,
      );
    }
    if (req.method === "GET" && req.url === storyPage) {
      if (req.headers.token || req.headers.cookie !== "zentao_fixture=logged-in") return send(403);
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
      return res.end('<h1>关联需求</h1><a href="/external-redirect">外部跳转</a>');
    }
    if (req.method === "GET" && pathname === "/external-redirect") {
      nativeChecks.issued += 1;
      res.writeHead(302, { Location: `http://127.0.0.1:${redirectTarget.address().port}/` });
      return res.end();
    }
    const nativeTask = tasks.find(({ id }) => req.url === detailPage(id));
    if (req.method === "GET" && nativeTask) {
      if (req.headers.token || /huilima/.test(req.headers.cookie ?? "")) return send(403);
      // 模拟旧版禅道在任务 HTML 尚未加载完成时由脚本替换主文档。
      if (nativeTask.id === 71 && req.headers.cookie !== "zentao_fixture=logged-in") {
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
        res.write(
          `<html><meta charset="utf-8"><script>self.location=${JSON.stringify(loginTask(71))};</script><!--${" ".repeat(2048)}-->`,
        );
        const finish = setTimeout(() => res.end("</html>"), 2000);
        res.once("close", () => clearTimeout(finish));
        return;
      }
      res.writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        "Set-Cookie": "zentao_fixture=logged-in; HttpOnly; SameSite=Strict; Path=/",
      });
      return res.end(
        `<!doctype html><title>禅道</title><h1>禅道原页 · ${nativeTask.name}</h1><input aria-label="编辑任务"><a href="/external-redirect">外部跳转</a><a target="_blank" href="${storyPage}">关联需求</a><a target="_blank" href="http://127.0.0.1:${redirectTarget.address().port}/">外部窗口</a>`,
      );
    }
    if (req.method === "POST" && pathname === `${api}/tokens`) {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const credentials = JSON.parse(Buffer.concat(chunks));
      return credentials.account === account && credentials.password === "fixture-zen-secret"
        ? send(201, { token })
        : send(401);
    }
    if (req.headers.token !== token) return send(401);
    const assigned = tasks.filter((task) => task.assignedTo.account === account);
    if (req.method === "GET" && pathname === `${api}/user`) {
      if (searchParams.size === 1 && searchParams.get("fields") === "rights")
        return send(200, {
          profile: { account },
          rights: { rights: { my: { work: true }, task: { edit: true } } },
        });
      if (
        searchParams.size === 4 &&
        searchParams.get("fields") === "task" &&
        searchParams.get("type") === "assignedTo" &&
        searchParams.get("limit") === "20" &&
        searchParams.get("page") === "1"
      )
        return send(200, {
          profile: { account },
          task: { total: assigned.length, tasks: assigned },
        });
      return send(400);
    }
    if (
      req.method === "GET" &&
      pathname === `${api}/executions/31` &&
      searchParams.get("fields") === "members"
    ) {
      return send(200, {
        id: 31,
        members: {
          [account]: staff.displayName,
          "review.qa": "复核员工",
          "blocked.qa": "受限员工",
        },
      });
    }
    const task = tasks.find(({ id }) =>
      ["", "/assignto", "/finish"].some((suffix) => pathname === `${api}/tasks/${id}${suffix}`),
    );
    if (!task) return send(404);
    if (
      req.method === "GET" &&
      pathname === `${api}/tasks/${task.id}` &&
      searchParams.get("timeFormat") === "raw"
    ) {
      nativeChecks.detailReads += 1;
      return send(200, task);
    }
    if (searchParams.size) return send(404);
    const editing = req.method === "PUT" && pathname === `${api}/tasks/${task.id}`;
    const assigning = req.method === "POST" && pathname === `${api}/tasks/${task.id}/assignto`;
    const finishing = req.method === "POST" && pathname === `${api}/tasks/${task.id}/finish`;
    if (!editing && !assigning && !finishing) return send(404);
    try {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const data = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      if (editing) {
        const { name, type, pri, estimate, desc, estStarted, deadline } = data;
        if (
          typeof name !== "string" ||
          typeof type !== "string" ||
          typeof pri !== "number" ||
          typeof estimate !== "number" ||
          (desc !== undefined && typeof desc !== "string")
        )
          return send(400);
        Object.assign(task, { name, type, pri, estimate });
        if (estStarted !== undefined) task.estStarted = estStarted;
        if (deadline !== undefined) task.deadline = deadline;
        if (desc !== undefined) task.desc = desc;
        return send(200, task);
      }
      if (finishing) {
        if (
          task.status !== "doing" || data.assignedTo !== "review.qa" ||
          data.finishedDate !== "2026-11-30 11:00" ||
          data.currentConsumed !== 2 ||
          data.realStarted !== "2026-11-30 09:00"
        )
          return send(400);
        Object.assign(task, {
          status: "done",
          assignedTo: { account: data.assignedTo },
          left: 0,
          consumed: 2,
          finishedBy: account,
          operateMenu: [],
        });
        return send(200, task);
      }
      const { assignedTo } = data;
      if (assignedTo !== "review.qa") return send(400);
      task.assignedTo = { account: assignedTo, realname: "复核员工" };
      return send(200, task);
    } catch {
      return send(400);
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return {
    base: `http://127.0.0.1:${server.address().port}${api}`,
    nativeChecks,
    close: () =>
      Promise.all(
        [server, redirectTarget].map((listener) => new Promise((done) => listener.close(done))),
      ),
  };
}
