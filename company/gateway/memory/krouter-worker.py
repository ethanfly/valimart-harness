"""Single-request KRouter artifact bridge. Never imports the host model discovery lane."""
from __future__ import annotations

import argparse
import contextlib
import hashlib
import io
import json
import os
from pathlib import Path
import re
import sys
import types
from datetime import date, datetime, timezone

MAX_INPUT = 16 * 1024 * 1024
MAX_TURNS = 40
FIELDS = ("decisions", "preferences", "corrections", "lessons")
ID = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$")
SCRIPTS = Path(__file__).resolve().parents[2] / "upstream/krouter/skill/krouter/scripts"


class Invalid(Exception):
    def __init__(self, code="input"):
        self.code = code


def canonical(value):
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"))


def sha(value):
    return hashlib.sha256(canonical(value).encode("utf-8")).hexdigest()


def contained(vault, path):
    path = Path(path)
    if not path.resolve().is_relative_to(vault):
        raise Invalid("vault")
    return path


def check_tree(vault):
    # 上游会 followlinks=True；拒绝 junction/symlink，避免索引或维护越过个人 bank。
    for root, dirs, files in os.walk(vault, followlinks=False):
        for name in dirs + files:
            path = Path(root) / name
            if path.is_symlink() or (hasattr(path, "is_junction") and path.is_junction()):
                raise Invalid("vault")
            contained(vault, path)


def open_vault(raw):
    path = Path(raw)
    if not path.is_absolute() or not re.fullmatch(r"personal-[a-f0-9]{64}", path.name):
        raise Invalid("vault")
    if path.parent.name != "vaults" or path.parent.parent.name != "memory" or not path.is_dir():
        raise Invalid("vault")
    for parent in [path, *path.parents]:
        if parent.is_symlink() or (hasattr(parent, "is_junction") and parent.is_junction()):
            raise Invalid("vault")
    vault = path.resolve()
    check_tree(vault)
    return vault


def atomic(path, text):
    if path.is_file() and path.read_text(encoding="utf-8") == text:
        return False
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + ".bridge-tmp")
    tmp.write_text(text, encoding="utf-8", newline="\n")
    os.replace(tmp, path)
    return True


@contextlib.contextmanager
def lock(vault):
    folder = vault / ".automatic-memory"
    folder.mkdir(exist_ok=True)
    with (folder / "lock").open("a+b") as handle:
        try:
            if os.name == "nt":
                import msvcrt
                if handle.tell() == 0:
                    handle.write(b"0")
                    handle.flush()
                handle.seek(0)
                msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
            else:
                import fcntl
                fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError:
            raise Invalid("busy") from None
        try:
            yield
        finally:
            if os.name == "nt":
                handle.seek(0)
                msvcrt.locking(handle.fileno(), msvcrt.LK_UNLCK, 1)
            else:
                fcntl.flock(handle, fcntl.LOCK_UN)


def setup(vault, model_config=None):
    # 不能调用 llm.plan/complete 的宿主发现逻辑。模型通道只指向本次维护的回环适配器。
    for name in list(os.environ):
        if name.startswith(("KROUTER_", "OBSIDIAN_")):
            del os.environ[name]
    state = vault / ".automatic-memory"
    os.environ.update({"OBSIDIAN_VAULT": str(vault), "KROUTER_STATE_DIR": str(state / "state"),
                       "KROUTER_CACHE_DIR": str(state / "cache"), "KROUTER_ZONES": str(vault / "krouter-zones.psv")})
    sys.path.insert(0, str(SCRIPTS))
    disabled = types.ModuleType("llm")
    disabled.NoModel = type("NoModel", (RuntimeError,), {})

    def no_model(*args, **kwargs):
        raise disabled.NoModel("gateway model adapter required")

    adapter_address = None
    if model_config is not None:
        origin = model_config.get("origin") if isinstance(model_config, dict) else ""
        token = model_config.get("token") if isinstance(model_config, dict) else ""
        match = re.fullmatch(r"http://127\.0\.0\.1:([0-9]{1,5})", origin) if isinstance(origin, str) else None
        if not match or not 1 <= int(match.group(1)) <= 65535:
            raise Invalid("input")
        if not isinstance(token, str) or not re.fullmatch(r"[0-9a-f]{64}", token):
            raise Invalid("input")
        adapter_address = ("127.0.0.1", int(match.group(1)))

        def complete(prompt, vault=None):
            import urllib.error
            import urllib.request

            if not isinstance(prompt, str) or len(prompt) > 128 * 1024:
                raise RuntimeError("model prompt limit")

            class NoRedirect(urllib.request.HTTPRedirectHandler):
                def redirect_request(self, req, fp, code, msg, headers, newurl):
                    return None

            request = urllib.request.Request(
                origin + "/v1/generate", data=json.dumps({"prompt": prompt}, ensure_ascii=False).encode("utf-8"),
                headers={"authorization": "Bearer " + token, "content-type": "application/json"}, method="POST")
            try:
                opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect())
                # 模型适配器读取完整响应后才返回，给它与网关模型请求相同的等待上限。
                with opener.open(request, timeout=600) as response:
                    if response.status != 200:
                        raise RuntimeError("model adapter failed")
                    raw = response.read(64 * 1024 + 1)
            except (OSError, urllib.error.URLError) as exc:
                raise RuntimeError("model adapter failed") from exc
            if len(raw) > 64 * 1024:
                raise RuntimeError("model output limit")
            try:
                result = json.loads(raw)
            except (TypeError, ValueError) as exc:
                raise RuntimeError("model adapter failed") from exc
            text = result.get("text") if isinstance(result, dict) else None
            if not isinstance(text, str) or len(text.encode("utf-8")) > 64 * 1024:
                raise RuntimeError("model adapter failed")
            return text

        disabled.complete = complete
        disabled.call = complete
        disabled.plan = lambda *args, **kwargs: [("api:gateway", "scoped")]
    else:
        disabled.complete = no_model
        disabled.call = no_model
        disabled.plan = lambda *args, **kwargs: []
    sys.modules["llm"] = disabled
    import import_sessions as importer
    import zones
    importer.ASK_MAX = 16000
    importer.ANSWER_MAX = 24000
    importer.PAGE_MAX = MAX_INPUT
    importer.PAGE_LANG = zones.lang(vault)
    for source, dest in zones.pairs(vault):
        if source.startswith("@"):
            continue
        for part in (source, dest):
            if Path(part).is_absolute() or ".." in Path(part).parts or "\\" in part or ":" in part:
                raise Invalid("vault")
        contained(vault, vault / dest)
    return importer, zones, adapter_address


def read_turns(value):
    if not isinstance(value, list) or not 1 <= len(value) <= MAX_TURNS:
        raise Invalid()
    out = []
    seen = set()
    for row in value:
        if not isinstance(row, dict) or set(row) != {"turnID", "user", "assistant", "outcome", "createdAt"}:
            raise Invalid()
        if not isinstance(row["turnID"], str) or not ID.fullmatch(row["turnID"]) or row["turnID"] in seen:
            raise Invalid()
        if row["outcome"] not in ("completed", "cancelled", "failed"):
            raise Invalid()
        for key, maximum in (("user", 16000), ("assistant", 24000)):
            if not isinstance(row[key], str) or len(row[key]) > maximum or "\x00" in row[key]:
                raise Invalid()
        try:
            timestamp = datetime.fromisoformat(row["createdAt"].replace("Z", "+00:00"))
            if not timestamp.tzinfo:
                raise ValueError()
        except (TypeError, ValueError, AttributeError):
            raise Invalid() from None
        seen.add(row["turnID"])
        out.append(dict(row))
    return out


def digest_rows(value, importer):
    if not isinstance(value, dict) or set(value) != set(FIELDS):
        raise Invalid()
    lines = []
    count = 0
    for field in FIELDS:
        rows = value[field]
        if not isinstance(rows, list):
            raise Invalid()
        count += len(rows)
        for text in rows:
            if not isinstance(text, str) or not text.strip() or len(text) > 300:
                raise Invalid()
            if importer.NO_CAPTURE.search(text):
                raise Invalid()
            text = " ".join(importer.redact(text).splitlines())
            lines.append(f"- [{field}] {text}")
    if count > 20:
        raise Invalid()
    return "\n".join(importer.merge_digest(lines))


def render(importer, sid, turns, source_hash, digest="", provisional=False):
    title = importer.redact(turns[0]["user"])
    title = re.sub(r"[\x00-\x1f\x7f-\x9f\u2028\u2029]", " ", title).strip()[:80] or "Session excerpt"
    entry = {"id": sid, "agent": "gateway", "project": "", "day": date.fromisoformat(turns[0]["createdAt"][:10]),
             "title": title, "turns": [{"ask": t["user"], "answer": t["assistant"], "ts": t["createdAt"]} for t in turns]}
    text = importer.render(entry, digest)
    if provisional:
        text = text.replace("status: imported\n", "status: provisional\n", 1)
    marker = text.index("\n---", 4)
    metadata = [f"bridge: gateway-automatic-memory", f"source_hash: {source_hash}",
                "source_turns: " + ",".join(t["turnID"] for t in turns)]
    if provisional:
        metadata.append("knowledge_state: provisional")
    text = text[:marker] + "\n" + "\n".join(metadata) + text[marker:]
    receipts = "\n\n## Source receipts\n\n" + "\n".join(
        f"- `{t['turnID']}` · {t['createdAt']} · {t['outcome']}" for t in turns) + "\n"
    return text + receipts


def import_operation(vault, request, importer, zones):
    operation = request["operation"]
    sid = request.get("sessionID")
    if not isinstance(sid, str) or not ID.fullmatch(sid):
        raise Invalid()
    incoming = read_turns(request.get("turns"))
    digest = digest_rows(request.get("digest"), importer) if operation == "distill" else ""
    identity = sha(sid)
    state_path = vault / ".automatic-memory" / f"{identity}.json"
    state = json.loads(state_path.read_text(encoding="utf-8")) if state_path.is_file() else {
        "sessionID": sid, "turns": [], "digests": {}, "paths": []}
    private = state.get("private") or any(importer.NO_CAPTURE.search(t["user"] + "\n" + t["assistant"]) for t in incoming)
    if private:
        removed = False
        for rel in state.get("paths", []):
            path = contained(vault, vault / rel)
            if path.is_file():
                path.unlink()
                removed = True
        changed = atomic(state_path, canonical({"sessionID": sid, "private": True, "paths": []}) + "\n")
        return {"operation": operation, "sessionID": sid, "paths": [], "changed": changed or removed, "skipped": "privacy"}
    merged = {t["turnID"]: t for t in state["turns"]}
    for turn in incoming:
        clean = {**turn, "user": importer.redact(importer.clean(turn["user"], 16000)),
                "assistant": importer.redact(importer.clean(turn["assistant"], 24000))}
        old = merged.get(turn["turnID"])
        if old and old != clean:
            raise Invalid("turn-conflict")
        merged[turn["turnID"]] = clean
    if len(merged) > MAX_TURNS:
        raise Invalid()
    all_turns = sorted(merged.values(), key=lambda t: (t["createdAt"], t["turnID"]))
    source_hash = sha(all_turns)
    source = contained(vault, zones.path(vault, f"{importer.FOLDER}/gateway-{identity}.md"))
    source_rel = source.relative_to(vault).as_posix()
    changed = atomic(source, render(importer, sid, all_turns, source_hash))
    state["turns"] = all_turns
    if source_rel not in state["paths"]:
        state["paths"].append(source_rel)
    paths = [source_rel]
    receipt = {"operation": operation, "sessionID": sid, "sourceHash": source_hash, "paths": paths,
               "changed": changed, "turnCount": len(all_turns)}
    if operation == "distill":
        completed_ids = {t["turnID"] for t in incoming if t["outcome"] == "completed"}
        completed = [t for t in all_turns if t["turnID"] in completed_ids]
        if not completed or not digest:
            receipt["skipped"] = "no-completed-turns" if not completed else "empty-digest"
        else:
            digest_source_hash = sha(completed)
            digest_hash = sha(digest)
            old = state["digests"].get(digest_source_hash)
            # 同一批完成轮次重新提炼会得到不同摘要；暂存候选允许覆盖，不能把模型重试当成永久冲突。
            candidate = contained(vault, zones.path(vault, f"{importer.FOLDER}/gateway-{identity}-digest-{digest_source_hash}.md"))
            rel = candidate.relative_to(vault).as_posix()
            receipt["changed"] |= atomic(candidate, render(importer, sid, completed, digest_source_hash, digest, True))
            receipt["digestUpdated"] = old is not None and old != digest_hash
            state["digests"][digest_source_hash] = digest_hash
            if rel not in state["paths"]:
                state["paths"].append(rel)
            receipt.update({"paths": [rel], "sourceHash": digest_source_hash, "provisional": True, "turnCount": len(completed)})
    receipt["changed"] |= atomic(state_path, canonical(state) + "\n")
    return receipt


def record_recall(vault, request, importer):
    for key in ("sessionID", "turnID"):
        if not isinstance(request.get(key), str) or not ID.fullmatch(request[key]):
            raise Invalid()
    query, refused = request.get("query"), request.get("refused")
    confidence, page = request.get("confidence", ""), request.get("page", "")
    if not isinstance(query, str) or not query.strip() or len(query) > 2048 or "\x00" in query:
        raise Invalid()
    if not isinstance(refused, bool) or not isinstance(confidence, str) or len(confidence) > 40:
        raise Invalid()
    if (not isinstance(page, str) or len(page) > 512 or "\\" in page or ":" in page
            or ".." in page.split("/") or (page and (page.startswith("/") or not page.endswith(".md")))):
        raise Invalid()
    if page:
        contained(vault, vault / page)
    receipt = {"operation": "recordRecall", "paths": [], "changed": False}
    state_path = vault / ".automatic-memory" / f"{sha(request['sessionID'])}.json"
    private = state_path.is_file() and json.loads(state_path.read_text(encoding="utf-8")).get("private")
    if private or importer.NO_CAPTURE.search(query) or re.search(r"#no[-_ ]?memory\b", query, re.I):
        return {**receipt, "skipped": "privacy"}
    row = {"eventID": sha([request["sessionID"], request["turnID"]]), "route": "search",
           "q": importer.redact(query.strip()), "status": "bounded-literal-search-complete" if refused else "ranked-recall-complete",
           "top": importer.redact(page), "confidence": importer.redact(confidence)}
    log = vault / ".automatic-memory" / "state" / "queries.jsonl"
    if log.is_file() and log.stat().st_size > MAX_INPUT:
        raise Invalid()
    before = log.read_text(encoding="utf-8") if log.is_file() else ""
    for line in before.splitlines():
        try:
            old = json.loads(line)
        except ValueError:
            continue
        if old.get("eventID") == row["eventID"]:
            if any(old.get(key) != value for key, value in row.items()):
                raise Invalid("conflict")
            return {**receipt, "paths": [log.relative_to(vault).as_posix()]}
    row["ts"] = datetime.now(timezone.utc).isoformat(timespec="microseconds").replace("+00:00", "Z")
    after = before + ("\n" if before and not before.endswith("\n") else "") + canonical(row) + "\n"
    if len(after.encode("utf-8")) > MAX_INPUT:
        raise Invalid()
    receipt["changed"] = atomic(log, after)
    receipt["paths"] = [log.relative_to(vault).as_posix()]
    return receipt


def default_topics(vault, ri):
    """Process-local definitions: never create or replace the user's topic list."""
    topics = []
    for path in sorted((vault / ".automatic-memory").glob("*.json")):
        if not re.fullmatch(r"[a-f0-9]{64}\.json", path.name):
            continue
        state = json.loads(path.read_text(encoding="utf-8"))
        if state.get("private"):
            continue
        sources = []
        for rel in state.get("paths", []):
            source = contained(vault, vault / rel)
            if "-digest-" not in source.name or not source.is_file():
                continue
            text = source.read_text(encoding="utf-8")
            meta, _ = ri.split_frontmatter(text)
            if meta.get("status") == "provisional" and meta.get("bridge") == "gateway-automatic-memory" and not ri.is_secret_page(ri.zones.canon(vault, rel), meta):
                sources.append(rel)
        if sources:
            topics.append({"slug": "gateway-" + path.stem, "title": "自动会话记忆 " + path.stem[:16],
                           "terms": ["自动会话记忆"], "auth": [], "_bridge_sources": list(reversed(sources))})
    return topics


def pending_topics(vault, topics, consolidate_topics):
    pending = []
    for topic in topics:
        evidence, sources, _ = consolidate_topics.gather(vault, topic)
        if not sources:
            continue
        digest = hashlib.sha1(evidence.encode("utf-8")).hexdigest()[:16]
        dest = contained(vault, consolidate_topics.ri.zones.path(vault, f"{consolidate_topics.OUT_DIR}/主题｜{topic['title']}.md"))
        if not dest.is_file() or f"evidence_sha: {digest}" not in dest.read_text(encoding="utf-8"):
            pending.append(topic)
    return pending


class BoundedOutput(io.StringIO):
    def write(self, text):
        if self.tell() + len(text) > 65536:
            raise Invalid()
        return super().write(text)


def guard_writes(vault, adapter_address=None):
    def audit(event, args):
        if event == "open":
            path, mode, flags = args
            writing = (isinstance(mode, str) and any(c in mode for c in "wax+")) or flags & (os.O_WRONLY | os.O_RDWR | os.O_CREAT | os.O_TRUNC)
            if writing and isinstance(path, (str, bytes, os.PathLike)):
                contained(vault, Path(os.fsdecode(path)))
        elif event in ("os.remove", "os.rmdir", "os.mkdir", "os.chmod"):
            contained(vault, args[0])
        elif event in ("os.rename", "os.link", "os.symlink"):
            contained(vault, args[0])
            contained(vault, args[1])
        elif event == "sqlite3.connect" and args[0] != ":memory:":
            contained(vault, args[0])
        elif event == "socket.connect":
            address = args[1]
            if address != adapter_address:
                raise Invalid("network")
        elif event == "subprocess.Popen" or event == "os.system":
            raise Invalid("process")
    sys.addaudithook(audit)


def invoke(function, argv):
    output = BoundedOutput()
    previous = sys.argv
    try:
        sys.argv = argv
        with contextlib.redirect_stdout(output), contextlib.redirect_stderr(output):
            code = function()
    except Exception as exc:
        return 1, output.getvalue(), exc
    finally:
        sys.argv = previous
    return code, output.getvalue(), None


def status_from_output(code, output, model, configured):
    if not configured:
        return "not-configured", False
    if not model:
        return "model-required", True
    if code != 0 or "failed" in output.lower():
        return "failed", True
    if "skipped" in output.lower() or "no model" in output.lower() or "model adapter" in output.lower():
        return "failed", True
    return "ok", False


def maintain(vault, model_config=None):
    import answer_cards
    import consolidate_topics
    import compile_subconscious
    import recall_index as ri
    import reconsolidate
    model = model_config is not None
    with ri.connect(ri.cache_path(vault)) as con:
        stats = ri.refresh(vault, con)
    # The HTTP reader intentionally does not keep a global question log. Only the
    # gateway's scoped recordRecall operation can populate this personal log.
    query_log = vault / ".automatic-memory" / "state" / "queries.jsonl"
    if query_log.is_file() and query_log.stat().st_size > MAX_INPUT:
        raise Invalid()
    progress = vault / ".automatic-memory" / "state" / "reconsolidate-processed.json"
    processed = set(json.loads(progress.read_text(encoding="utf-8"))) if progress.is_file() else set()
    # Track exact consumed rows, rather than the native wall-clock cursor: a
    # 40-query batch must not consume a backlog or queries sharing one timestamp.
    misses = [row for row in reconsolidate.load_misses(query_log, "") if sha(row) not in processed]
    batch = misses[:40]
    recon_configured = bool(batch)
    recon_code, recon_output, recon_error = 0, "", None
    if batch and model:
        reconsolidate.load_misses = lambda *_: batch
        recon_code, recon_output, recon_error = invoke(
            reconsolidate.main, ["reconsolidate.py", "--vault", str(vault), "--max", "40"])
    recon_status, recon_retry = status_from_output(recon_code, recon_output, model, recon_configured)
    if recon_error:
        recon_status, recon_retry = "failed", True
    elif batch and recon_status == "ok":
        processed.update(sha(row) for row in batch)
        atomic(progress, canonical(sorted(processed)) + "\n")
        if len(misses) > len(batch):
            recon_status, recon_retry = "pending", True

    topics = consolidate_topics.load_list(vault)
    if not topics:
        topics = default_topics(vault, ri)
        def gather_personal(vault, topic):
            # Defaults already have an exact receipt-backed digest whitelist.
            # Read redacted evidence directly: native line-pattern selection can
            # silently miss multi-line questions or include only frontmatter.
            blocks, sources = [], []
            remaining = consolidate_topics.EVIDENCE_MAX
            for rel in topic["_bridge_sources"]:
                path = contained(vault, vault / rel)
                raw = path.read_text(encoding="utf-8")
                meta, body = ri.split_frontmatter(raw)
                if (meta.get("status") != "provisional" or meta.get("bridge") != "gateway-automatic-memory"
                        or ri.is_secret_page(ri.zones.canon(vault, rel), meta)):
                    continue
                prefix = f"### {rel}\n"
                text = ri.redact(body).strip()
                if remaining <= len(prefix) or not text:
                    break
                block = prefix + text[:remaining - len(prefix)]
                blocks.append(block)
                sources.append(rel)
                remaining -= len(block) + 2
            return "\n\n".join(blocks), sources, ""

        consolidate_topics.gather = gather_personal
        consolidate_topics.load_list = lambda _: topics
    pending = pending_topics(vault, topics, consolidate_topics)
    topic_code, topic_output, topic_error = 0, "", None
    if pending and model:
        topic_code, topic_output, topic_error = invoke(
            consolidate_topics.main, ["consolidate_topics.py", "--vault", str(vault), "--jobs", "1", "--only", pending[0]["slug"]])
    topic_status, topic_retry = status_from_output(topic_code, topic_output, model, bool(pending))
    if topic_error:
        topic_status, topic_retry = "failed", True
    elif topic_status == "ok" and len(pending) > 1:
        topic_status, topic_retry = "pending", True

    targets = answer_cards.targets(vault)
    card_code, card_output, card_error = 0, "", None
    if targets and model:
        card_code, card_output, card_error = invoke(
            answer_cards.main, ["answer_cards.py", "--vault", str(vault), "--jobs", "1", "--limit", "4"])
    card_status, card_retry = status_from_output(card_code, card_output, model, bool(targets))
    if card_error:
        card_status, card_retry = "failed", True
    elif targets and card_status == "ok":
        cards = answer_cards.load_cards(vault)
        fresh = {card["rel"] for card in cards if card["rel"] in targets
                 and card.get("sha") in ri.card_hashes((vault / card["rel"]).read_bytes())
                 and (card.get("empty") or card.get("v") == 1)}
        if any(rel not in fresh for rel in targets):
            card_status, card_retry = "pending", True

    # The new topics, learned triggers and verified cards are usable immediately.
    with ri.connect(ri.cache_path(vault)) as con:
        stats = ri.refresh(vault, con)
    compiled = contained(vault, compile_subconscious.compile_vault(vault))
    statuses = {recon_status, topic_status, card_status}
    retryable = recon_retry or topic_retry or card_retry
    if "failed" in statuses:
        overall = "failed"
    elif "model-required" in statuses:
        overall = "model-required"
    elif retryable:
        overall = "retryable"
    else:
        overall = "ok"
    return {"operation": "maintain", "paths": [compiled.relative_to(vault).as_posix(), ri.cache_path(vault).relative_to(vault).as_posix()],
            "changed": True, "retryable": retryable, "maintenance": {
                "status": overall, "index": {"status": "ok", **stats}, "compile": {"status": "ok"},
                "reconsolidation": {"status": recon_status, "pending": max(0, len(misses) - len(batch)) if recon_status in ("ok", "pending") else len(misses)},
                "consolidation": {"status": topic_status},
                "answerCards": {"status": card_status}}}


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--vault", required=True)
    args = parser.parse_args()
    try:
        raw = sys.stdin.buffer.read(MAX_INPUT + 1)
        if len(raw) > MAX_INPUT:
            raise Invalid()
        request = json.loads(raw)
        if not isinstance(request, dict) or set(request) - {"operation", "sessionID", "turns", "digest", "model", "turnID", "query", "refused", "confidence", "page"}:
            raise Invalid()
        if request.get("operation") not in ("record", "distill", "maintain", "recordRecall"):
            raise Invalid()
        vault = open_vault(args.vault)
        model_config = request.get("model")
        importer, zones, adapter_address = setup(vault, model_config)
        guard_writes(vault, adapter_address)
        with lock(vault), contextlib.redirect_stdout(BoundedOutput()), contextlib.redirect_stderr(BoundedOutput()):
            if request["operation"] == "maintain":
                receipt = maintain(vault, model_config)
            elif request["operation"] == "recordRecall":
                receipt = record_recall(vault, request, importer)
            else:
                receipt = import_operation(vault, request, importer, zones)
        result = {"ok": True, "receipt": receipt}
        code = 0
    except Invalid as exc:
        result, code = {"ok": False, "error": exc.code}, 1
    except Exception:
        result, code = {"ok": False, "error": "failed"}, 1
    sys.stdout.buffer.write((canonical(result) + "\n").encode("utf-8"))
    return code


if __name__ == "__main__":
    raise SystemExit(main())
