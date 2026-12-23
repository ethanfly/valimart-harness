"""内嵌模式的索引任务、限时本地增强和网关评分。"""
from __future__ import annotations

import contextlib
import http.client
import json
import os
import re
import threading
import time
from concurrent.futures import ThreadPoolExecutor, TimeoutError
from pathlib import Path

import recall_index as ri


_indexes = ThreadPoolExecutor(max_workers=3, thread_name_prefix="memory-index")
_pending = {}
_lock = threading.Lock()


def _refresh(vault):
    with contextlib.closing(ri.connect(ri.cache_path(vault))) as connection:
        ri.refresh(vault, connection, per_page_triggers=True)


def index_ready(vault: Path, timeout: float = 1.0) -> bool:
    # 触发词变化可能重建整库，放进有 12 秒寿命的查询进程会反复回滚同一笔事务。
    # 由 MCP 进程按库共享正在提交的刷新，等待者离开不取消任务。
    with _lock:
        work = _pending.get(vault)
        if work is None or work.done():
            work = _pending[vault] = _indexes.submit(_refresh, vault)
    try:
        work.result(timeout)
        return True
    except TimeoutError:
        return False


def excerpt(vault, hit, terms):
    import zones

    rel = hit["rel"]
    canonical = zones.canon(vault, rel)
    if hit["tier"] in ("dead", "log") or canonical.startswith(("05 时间日志/", "90 系统文件/自动化/")):
        return ""
    path = vault / rel
    if not path.resolve().is_relative_to(vault.resolve()) or not path.is_file():
        return ""
    meta, body = ri.split_frontmatter(path.read_text(encoding="utf-8", errors="replace"))
    if (ri.is_secret_page(canonical, meta) or meta.get("bridge") == "gateway-automatic-memory"
            or ri.tier_of(canonical, meta.get("status", "").lower()) == "dead"):
        return ""
    keywords = set(terms)
    lines = (line.strip() for line in body.splitlines() if line.strip())
    best = sorted(lines, key=lambda line: len(keywords.intersection(ri.tokens(line))), reverse=True)[:3]
    parts = [meta.get("title", ""), meta.get("how", ""), *best]
    return "\n".join(ri.redact(part)[:180] for part in dict.fromkeys(parts) if part)[:800]


def decision_pages(vault, result):
    import decision_gate

    # 上游 3.4 在本地合并十个候选。先去重并核对权限，网关每次仍只接受五段脱敏证据。
    hits, pages = [], []
    for hit in decision_gate.collect_candidates(result, k=10):
        text = excerpt(vault, hit, result["query_tokens"])
        if not text:
            continue
        hits.append(hit)
        pages.append(text)
        if len(pages) == 5:
            break
    return hits, pages


def decide(vault, query, result):
    import decision_gate
    import recollect

    token = os.environ.get("VALIMART_DECISION_TOKEN", "")
    port = int(os.environ.get("VALIMART_DECISION_PORT", "0"))
    if not result or not port or not re.fullmatch(r"[a-f0-9]{64}", token):
        return None
    hits, pages = decision_pages(vault, result)
    if not hits:
        return None
    # 复用同一批本地候选。只允许网关启动时指定的回环端口，不读取宿主凭据或代理。
    started = time.monotonic()
    data = json.dumps({"question": ri.redact(query), "pages": pages}, ensure_ascii=False).encode("utf-8")
    try:
        with contextlib.closing(http.client.HTTPConnection("127.0.0.1", port, timeout=6.3)) as connection:
            connection.request("POST", "/v1beta/decisions", data,
                               {"Authorization": "Bearer " + token, "Content-Type": "application/json"})
            response = connection.getresponse()
            payload = json.loads(response.read(4096))
            if response.status != 200:
                # 非成功响应以往都记成 RuntimeError，无法区分缺少分数与请求超时。只允许固定分类入日志。
                reason = payload.get("error") if isinstance(payload, dict) else None
                if reason not in ("request", "model", "scores", "deadline", "cancelled"):
                    reason = "busy" if response.status == 429 else "unavailable"
                recollect._judge_log(time.monotonic() - started, len(hits), False, reason, route="decision")
                return None
            score, scores = decision_gate.parse_scores(payload, len(hits))
        selected = decision_gate.select_hits(hits, score, scores)
    except Exception as error:
        recollect._judge_log(time.monotonic() - started, len(hits), False, type(error).__name__, route="decision")
        return None
    recollect._judge_log(time.monotonic() - started, len(hits), bool(selected), "", route="decision")
    return {
        **result, "hits": selected, "more": [], "assoc": [], "conflict": [],
        "confidence": ("high" if score >= 0.7 else "medium") if selected else "none",
        "judged": "picked" if selected else "none",
    }
