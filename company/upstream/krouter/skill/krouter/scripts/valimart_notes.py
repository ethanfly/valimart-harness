"""按当前已授权的 vault 回读 MCP 便笺。只读现有记录，不创建第二份索引。"""
from __future__ import annotations

import re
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
