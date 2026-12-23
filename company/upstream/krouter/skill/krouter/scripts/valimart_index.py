"""内嵌检索使用的触发词增量检查与限时 CPU 排序。"""
from __future__ import annotations

import contextlib
import hashlib
import json
import os
import sqlite3
from concurrent.futures import ThreadPoolExecutor


def trigger_changes(connection, aliases, cards, previous_sha, current_sha):
    # 别名和问答卡按页参与分词。仅保存内容指纹，删除或移动触发词也要失效旧页。
    row = connection.execute("SELECT v FROM meta WHERE k='valimart_triggers'").fetchone()
    try:
        previous = json.loads(row[0]) if row else {}
    except ValueError:
        previous = {}
    current = {}
    for rel in aliases.keys() | cards.keys():
        content = json.dumps([aliases.get(rel), cards.get(rel)], sort_keys=True, ensure_ascii=False)
        current[rel] = hashlib.sha256(content.encode("utf-8")).hexdigest()
    connection.execute("INSERT OR REPLACE INTO meta VALUES('valimart_triggers', ?)",
                       (json.dumps({"sha": current_sha, "pages": current}, ensure_ascii=False),))
    if not isinstance(previous, dict) or previous.get("sha") != previous_sha:
        return None
    old = previous.get("pages")
    if not isinstance(old, dict):
        return None
    return {rel for rel in old.keys() | current.keys() if old.get(rel) != current.get(rel)}


_models = ThreadPoolExecutor(max_workers=1, thread_name_prefix="memory-model")
_active = None


def bounded(operation, seconds):
    # 每个常驻检索进程串行处理请求。ONNX 的一次推理不可中断，上一批未完成时不排队。
    global _active
    if _active is not None and not _active.done():
        return None
    _active = _models.submit(operation)
    try:
        return _active.result(seconds)
    except Exception:
        return None


def semantic_hits(vault, query, db):
    import semantic

    if not semantic.enabled():
        return None

    def search():
        with contextlib.closing(sqlite3.connect(db.resolve().as_uri() + "?mode=ro", uri=True)) as connection:
            return semantic.search(vault, query, connection, db, budget=0.1)

    return bounded(search, 0.4)


def reranked(vault, query, hits, tokens):
    import rerank

    if os.environ.get("KROUTER_RERANK") == "0":
        return None
    # 重排会原地填写 rr，晚到的模型结果不能改写前台候选。恢复原对象以保留上游的 BM25 锚点。
    copies = [dict(hit) for hit in hits]
    ranked = bounded(lambda: rerank.order(vault, query, copies, tokens), 0.55)
    if ranked is None:
        return None
    by_page = {hit["rel"]: hit for hit in hits}
    for item in ranked:
        if "rr" in item:
            by_page[item["rel"]]["rr"] = item["rr"]
    return [by_page[item["rel"]] for item in ranked]
