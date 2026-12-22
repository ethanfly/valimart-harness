"""按当前已授权的 vault 回读 MCP 便笺。只读现有记录，不创建第二份索引。"""
from __future__ import annotations

import hashlib
import json
import re
from functools import lru_cache
from pathlib import Path

import capture_ledger
import zones
from canonical_lookup import parse_frontmatter_text
from krouter_redact import is_secret_page, redact

RUN = re.compile(r"\d{8}T\d{6}(?:-\d+)?")
UNDO = re.compile(r"^## \d{4}-\d{2}-\d{2} \d{2}:\d{2} · 撤销 run (\d{8}T\d{6}(?:-\d+)?)$", re.M)
HEADER = re.compile(r"^## (\d{4}-\d{2}-\d{2}) \d{2}:\d{2} · run (\d{8}T\d{6}(?:-\d+)?)$", re.M)
ENTRY = re.compile(r"^- MCP 记下（[^\n]*?）：(（\d{2}:\d{2}）\[备注\] (.+) — 来自 .+)$", re.M)


def _ledgers(vault: Path):
    yield zones.path(vault, capture_ledger.LEDGER)
    archive = zones.path(vault, capture_ledger.ARCHIVE)
    if archive.resolve().is_relative_to(vault):
        yield from sorted(archive.glob("*.md"), reverse=True)


def _read(vault: Path, page: Path) -> str:
    if not page.resolve().is_relative_to(vault) or not page.is_file():
        return ""
    try:
        text = page.read_text(encoding="utf-8", errors="replace")
    except FileNotFoundError:
        # 撤销或轮换可以和只读请求并发，已经消失的页不再返回。
        return ""
    return "" if is_secret_page(page.name, parse_frontmatter_text(text)) else text


def find(root: str, folder: str, query: str, limit: int):
    # 普通主题检索有意忽略临时日记。变更记录给出 run，仍需逐行核对正文，避免撤销后从日志复活便笺。
    if not root or limit < 1:
        return
    vault = Path(root).resolve()
    exact = RUN.fullmatch(query)
    needle = query.casefold()
    current, lines = None, set()
    undone = set()
    for ledger in _ledgers(vault):
        raw = _read(vault, ledger)
        # 两条同分钟、同正文的便笺在日记中完全相同，必须先核对独立的撤销记录。
        undone.update(UNDO.findall(raw))
        if exact and query in undone:
            return
        if needle and needle not in raw.casefold():
            continue
        end = len(raw)
        for header in reversed(list(HEADER.finditer(raw))):
            day, run = header.groups()
            section, end = raw[header.end():end], header.start()
            if run in undone or (exact and query != run):
                continue
            entry = ENTRY.search(section)
            if not entry or (not exact and needle not in entry[2].casefold()):
                continue
            if current != day:
                page = zones.path(vault, f"{folder}/{day}｜agent 记下.md")
                lines = set(_read(vault, page).splitlines())
                current = day
            if "- " + entry[1] not in lines:
                continue
            yield run, redact(entry[2])
            limit -= 1
            if not limit:
                return


HEX = re.compile(r"[0-9a-f]{64}")
LINE = re.compile(r"^- \[(?:decisions|preferences|corrections|lessons)\] (.+)$")
FILLER = re.compile(r"以前|之前|帮我|上次|请问|告诉我|记得|记住|什么|怎么|如何|哪些|需要|我说|关于|一下|提过|有没有|记忆|我的|这个|那个|我们|你们|还是|你还|[了的呢吗呀啊么]")
STOP = set("what when why how who can could please did does about from with this that remember have are the and for you was what".split())


def _hash(value):
    return hashlib.sha256(json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode()).hexdigest()


def _stat(page):
    info = page.stat()
    return info.st_ino, info.st_mtime_ns, info.st_size


@lru_cache(maxsize=256)
def _candidate(vault, receipt, stamp):
    # 回执中包含原始轮次，缓存只留最新提炼页的位置和校验值，绝不返回原文。
    if stamp[2] > 8 * 1024 * 1024 or receipt.resolve() != receipt:
        return
    state = json.loads(receipt.read_text(encoding="utf-8"))
    if state.get("private") or _hash(state.get("sessionID")) != receipt.stem:
        return
    for name in reversed(state.get("paths", [])):
        match = re.fullmatch(r"gateway-" + receipt.stem + r"-digest-([0-9a-f]{64})\.md", Path(name).name)
        if not match:
            continue
        page = vault / name
        if page != zones.path(vault, "05 时间日志/会话摘录/" + page.name):
            return
        source = match[1]
        return page, source, state["digests"][source]


@lru_cache(maxsize=256)
def _summary(vault, page, source, checksum, stamp):
    if stamp[2] > 4 * 1024 * 1024:
        return ()
    text = _read(vault, page)
    meta = parse_frontmatter_text(text)
    if (meta.get("status") != "provisional" or meta.get("knowledge_state") != "provisional"
            or meta.get("bridge") != "gateway-automatic-memory" or meta.get("source_hash") != source):
        return ()
    block = text.partition("\n## 定了什么、改了什么（模型提炼）\n")[2].partition("\n## ")[0].strip()
    if not block or _hash(block) != checksum:
        return ()
    return tuple(redact(hit[1]) for line in block.splitlines() if (hit := LINE.fullmatch(line)))


def summaries(root):
    if not root:
        return
    vault = Path(root).resolve()
    area = vault / ".automatic-memory"
    if not re.fullmatch(r"personal-[0-9a-f]{64}", vault.name) or area.resolve() != area:
        return
    recent = []
    for receipt in area.glob("*.json"):
        if HEX.fullmatch(receipt.stem):
            try:
                recent.append((_stat(receipt), receipt))
            except OSError:
                continue
    for stamp, receipt in sorted(recent, key=lambda x: x[0][1], reverse=True)[:128]:
        try:
            candidate = _candidate(vault, receipt, stamp)
            if not candidate:
                continue
            page, source, checksum = candidate
            if page.resolve() != page:
                continue
            lines = _summary(vault, page, source, checksum, _stat(page))
            # 撤销与检索并发时再次核验回执，已失效的缓存项不能复活。
            if stamp == _stat(receipt):
                for body in lines:
                    yield source[:12], body
        except (OSError, ValueError, TypeError, KeyError, AttributeError):
            continue


def _terms(query):
    terms = set()
    for word in re.findall(r"[a-z0-9][a-z0-9_+-]{1,63}|[\u3400-\u9fff]+", FILLER.sub(" ", query.casefold())):
        if word.isascii():
            if word not in STOP:
                terms.add(word)
        else:
            for size in (2, 3):
                terms.update(word[i:i+size] for i in range(len(word)-size+1))
    return terms


def search(root, folder, query):
    direct = next(find(root, folder, query, 1), None)
    if direct:
        return "便笺", *direct
    if RUN.fullmatch(query):
        return
    terms = _terms(query)
    if not terms:
        return
    best, winner = 0, None
    for label, rows in (("便笺", find(root, folder, "", 128)), ("自动提炼（待确认）", summaries(root))):
        for rid, body in rows:
            matched = terms & _terms(body)
            if not matched:
                continue
            # 单个常见二字词容易误召回，仅允许明确的短查询、专名或多词命中。
            if len(matched) < 2 and len(terms) > 1 and max(map(len, matched)) < 5:
                continue
            score = sum(min(len(word), 8) for word in matched)
            if score > best:
                best, winner = score, (label, rid, body)
    return winner
