"""Private KRouter extras installer/runner for the gateway's embedded Python."""
from __future__ import annotations

import contextlib
import importlib
import importlib.util
import json
import os
import runpy
import sys
import urllib.request
from pathlib import Path

PIP_URL = "https://bootstrap.pypa.io/pip/pip.pyz"


def paths() -> dict[str, Path]:
    root = Path(os.environ["HUILIMA_KROUTER_EXTRAS_HOME"]).resolve()
    return {"root": root, "site": root / "site-packages", "pip": root / "pip.pyz",
            "models": root / "cache" / "krouter" / "models", "cache": root / "cache"}


def fail(kind: str) -> int:
    print(f"KROUTER_EXTRAS_ERROR:{kind}", file=sys.stderr)
    return 1


def progress(stage: str, percent: int) -> None:
    print(f"KROUTER_EXTRAS_PROGRESS:{stage}:{percent}", flush=True)


def probe() -> int:
    result = {"fastembed": False, "numpy": False, "crossEncoder": False}
    for key, module in (("fastembed", "fastembed"), ("numpy", "numpy"),
                        ("crossEncoder", "fastembed.rerank.cross_encoder")):
        try:
            importlib.import_module(module)
            result[key] = True
        except Exception:
            pass
    print("KROUTER_EXTRAS_PROBE:" + json.dumps(result, separators=(",", ":")))
    return 0


def ensure_pip(p: dict[str, Path]) -> None:
    if p["pip"].is_file() and p["pip"].stat().st_size > 100_000:
        return
    request = urllib.request.Request(PIP_URL, headers={"User-Agent": "Huilima-Gateway/1"})
    with urllib.request.urlopen(request, timeout=30) as response:
        data = response.read(24 * 1024 * 1024 + 1)
    if len(data) > 24 * 1024 * 1024 or not data.startswith(b"#!"):
        raise RuntimeError("invalid pip bootstrap")
    p["root"].mkdir(parents=True, exist_ok=True)
    temporary = p["pip"].with_suffix(".tmp")
    temporary.write_bytes(data)
    temporary.replace(p["pip"])


def install_dependencies(p: dict[str, Path]) -> None:
    ensure_pip(p)
    p["site"].mkdir(parents=True, exist_ok=True)
    # Run pip in this process: cancelling the owner also cancels package installation.
    sys.argv = [str(p["pip"]), "install", "--disable-pip-version-check", "--no-warn-script-location",
                "--target", str(p["site"]), "--only-binary=:all:", "--retries", "2", "--timeout", "30", "--upgrade", "fastembed>=0.6,<0.8", "numpy"]
    try:
        with open(os.devnull, "w", encoding="utf-8") as sink:
            with contextlib.redirect_stdout(sink), contextlib.redirect_stderr(sink):
                runpy.run_path(str(p["pip"]), run_name="__main__")
    except SystemExit as exc:
        if exc.code not in (None, 0):
            raise RuntimeError("pip install failed") from None


def load_upstream(p: dict[str, Path]):
    scripts = Path(__file__).resolve().parent.parent.parent / "upstream" / "krouter" / "skill" / "krouter" / "scripts"
    # Embedded Python's ._pth may discard PYTHONPATH, so add both roots explicitly.
    sys.path.insert(0, str(scripts))
    sys.path.insert(0, str(p["site"]))
    os.environ.update({
        "KROUTER_NO_EXTRAS": "1", "KROUTER_EXTRAS_ACTIVE": "1",
        "KROUTER_VAULT": "", "OBSIDIAN_VAULT": "",
        "KROUTER_SEMANTIC_MODEL": str(p["models"] / "jina-embeddings-v2-base-zh-fp16"),
        "KROUTER_RERANK_MODEL": str(p["models"] / "jina-reranker-v2-base-multilingual-q"),
        "XDG_CACHE_HOME": str(p["cache"]), "HF_HOME": str(p["cache"] / "huggingface"),
        "FASTEMBED_CACHE_PATH": str(p["cache"] / "fastembed"),
    })
    import semantic
    import rerank
    return scripts, semantic, rerank


def run_mcp(p: dict[str, Path], scripts: Path, entry: str, arguments: list[str]) -> int:
    import subprocess
    original_popen = subprocess.Popen
    embedded_python = os.path.normcase(os.path.abspath(sys.executable))

    # Windows asyncio 会继承 subprocess.Popen，包装器必须保留它的类契约。
    class PrivatePathPopen(original_popen):
        def __init__(self, command, *args, **kwargs):
            if isinstance(command, (list, tuple)) and len(command) >= 2:
                try:
                    is_same_python = os.path.normcase(os.path.abspath(str(command[0]))) == embedded_python
                    # 常驻进程用 -B 启动。跳过开关后再定位脚本，避免 Windows 嵌入版丢失私有依赖目录。
                    script_at = 2 if len(command) > 2 and command[1] == "-B" else 1
                    child_script = Path(str(command[script_at])).resolve()
                    child_script.relative_to(scripts.resolve())
                    is_upstream_script = child_script.suffix.lower() == ".py"
                except (OSError, ValueError):
                    is_same_python = is_upstream_script = False
                if is_same_python and is_upstream_script:
                    command = [sys.executable, "-I", "-B", "-X", "utf8", "-c",
                               "import runpy,sys; vendor,site,script=sys.argv[1:4]; sys.path[:0]=[vendor,site]; sys.argv=[script,*sys.argv[4:]]; runpy.run_path(script,run_name='__main__')",
                               str(scripts), str(p["site"]), str(child_script), *command[script_at + 1:]]
            super().__init__(command, *args, **kwargs)

    subprocess.Popen = PrivatePathPopen
    sys.argv = [entry, *arguments]
    try:
        if Path(entry).resolve() == (scripts / "mcp_server.py").resolve() and "--users" in arguments:
            spec = importlib.util.spec_from_file_location("mcp_server", entry)
            server = importlib.util.module_from_spec(spec)
            sys.modules[spec.name] = server
            spec.loader.exec_module(server)
            route = server._route
            def route_without_startup_search(name, query, extra_env):
                # 上游先逐 bank 跑一次虚拟搜索再监听。迁移后语义索引可能无法在网关就绪期限内完成。
                # 只跳过上游启动哨兵，真实召回、业务搜索与索引维护仍走原实现。
                if (name, query, extra_env) == ("search", "krouter index warm-up", {"KROUTER_NO_QUERY_LOG": "1"}):
                    return "", False
                return route(name, query, extra_env)
            server._route = route_without_startup_search
            return server.main(arguments)
        runpy.run_path(entry, run_name="__main__")
    except SystemExit as exc:
        return exc.code if isinstance(exc.code, int) else 0
    finally:
        subprocess.Popen = original_popen
    return 0


def main() -> int:
    p = paths()
    op = sys.argv[1] if len(sys.argv) > 1 else ""
    if op == "probe":
        return probe()
    if op == "mcp":
        if len(sys.argv) < 3:
            return fail("runtime")
        arguments = sys.argv[3:]
        if "--vault" not in arguments and "--bank" not in arguments:
            return fail("runtime")
        scripts, _, _ = load_upstream(p)
        return run_mcp(p, scripts, sys.argv[2], arguments)
    if op not in ("dependencies", "install", "rebuild"):
        return fail("runtime")
    try:
        payload = json.loads(sys.argv[2]) if len(sys.argv) > 2 else {"vaults": []}
    except (TypeError, ValueError):
        return fail("runtime")

    try:
        if op == "dependencies":
            progress("dependency", 5)
            try:
                install_dependencies(p)
            except Exception:
                return fail("dependency")
            # pip 会留下阻止新模块导入的拦截器；由网关启动全新解释器继续加载模型。
            return 0
        os.environ["KROUTER_SEMANTIC"] = "1"
        _, semantic, rerank = load_upstream(p)
        p["models"].mkdir(parents=True, exist_ok=True)
        semantic_model = p["models"] / "jina-embeddings-v2-base-zh-fp16"
        rerank_model = p["models"] / "jina-reranker-v2-base-multilingual-q"
        os.environ["KROUTER_SEMANTIC_MODEL"] = str(semantic_model)
        os.environ["KROUTER_RERANK_MODEL"] = str(rerank_model)
        if op == "install":
            progress("semantic-model", 20)
            source = semantic.pick_source()
            if semantic.fetch(source) != 0:
                return fail("model")
            progress("rerank-model", 50)
            if rerank.fetch(source) != 0:
                return fail("model")
        elif not (semantic_model / "onnx" / "model.onnx").is_file():
            return fail("model")

        vault_list = payload.get("vaults", [])
        for index, vault in enumerate(vault_list):
            if not isinstance(vault, str) or not vault:
                continue
            progress("index", 75 + round(24 * index / max(1, len(vault_list))))
            if semantic.build(Path(vault).expanduser()) != 0:
                return fail("index")
        progress("index", 100)
        return 0
    except (ImportError, ModuleNotFoundError):
        return fail("dependency")
    except Exception:
        return fail("model" if op == "install" else "index")


if __name__ == "__main__":
    raise SystemExit(main())
