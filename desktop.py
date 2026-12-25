import argparse
import asyncio
import ctypes
import logging
import multiprocessing
import os
from pathlib import Path
import shutil
import socket
import sys
import tempfile

import uvicorn


def find_edge() -> Path:
    for variable in ("PROGRAMFILES(X86)", "PROGRAMFILES", "LOCALAPPDATA"):
        base = os.environ.get(variable)
        if base:
            path = Path(base) / "Microsoft" / "Edge" / "Application" / "msedge.exe"
            if path.is_file():
                return path
    path = shutil.which("msedge.exe")
    if path:
        return Path(path)
    raise RuntimeError("未找到 Microsoft Edge，请安装 Edge 后重新打开 RO Designer。")


async def open_edge(edge: Path, profile: Path, url: str):
    args = (str(edge), f"--app={url}", f"--user-data-dir={profile}", "--disable-background-mode",
            "--no-first-run", "--no-default-browser-check")
    # Prevent the child process from loading DLLs from PyInstaller's extract directory.
    extract_dir = getattr(sys, "_MEIPASS", None)
    if extract_dir:
        ctypes.windll.kernel32.SetDllDirectoryW(None)
    try:
        return await asyncio.create_subprocess_exec(*args, stdout=asyncio.subprocess.DEVNULL,
                                                    stderr=asyncio.subprocess.DEVNULL)
    finally:
        if extract_dir:
            ctypes.windll.kernel32.SetDllDirectoryW(extract_dir)


async def run_desktop(server: uvicorn.Server, listener: socket.socket, edge: Path, profile: Path, url: str):
    serving = asyncio.create_task(server.serve(sockets=[listener]))
    try:
        while not server.started:
            if serving.done():
                await serving
                raise RuntimeError("无法启动本地设计服务。")
            await asyncio.sleep(0.025)
        browser = await open_edge(edge, profile, url)
        browser_status = await browser.wait()
        if browser_status:
            raise RuntimeError(f"Microsoft Edge 启动失败，返回代码 {browser_status}。")
    finally:
        server.should_exit = True
        await serving


def main() -> int:
    args_parser = argparse.ArgumentParser(description="RO Designer 本地设计工作台")
    args_parser.add_argument("--serve-only", action="store_true", help="只启动本地设计服务")
    args_parser.add_argument("--data-dir", type=Path, help="自定义保存目录")
    args_parser.add_argument("--port", type=int, default=0, help="本地端口，默认自动分配")
    args = args_parser.parse_args()
    if not 0 <= args.port <= 65535:
        args_parser.error("端口应介于 0 和 65535 之间")

    app_data = args.data_dir or Path(os.environ.get("LOCALAPPDATA") or Path.home()) / "RO Designer"
    app_data = app_data.resolve()
    log_path = app_data / "desktop.log"
    try:
        app_data.mkdir(parents=True, exist_ok=True)
        logging.basicConfig(filename=log_path, encoding="utf-8", level=logging.INFO,
                            format="%(asctime)s %(levelname)s %(name)s %(message)s")
        os.environ["RO_DESIGNER_SCHEMES_DIR"] = str(app_data / "schemes")
        from backend.main import app

        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as listener:
            listener.bind(("127.0.0.1", args.port))
            port = listener.getsockname()[1]
            url = f"http://127.0.0.1:{port}/"
            config = uvicorn.Config(app, host="127.0.0.1", port=port, loop="asyncio", http="h11",
                                    ws="none", lifespan="off", log_config=None, access_log=False)
            server = uvicorn.Server(config)
            logging.info("RO Designer %s", url)
            if args.serve_only:
                if sys.stdout is not None:
                    print(url, flush=True)
                server.run(sockets=[listener])
            else:
                edge = find_edge()
                with tempfile.TemporaryDirectory(prefix="edge-", dir=app_data, ignore_cleanup_errors=True) as profile:
                    asyncio.run(run_desktop(server, listener, edge, Path(profile), url))
        return 0
    except Exception as exc:
        logging.exception("无法运行 RO Designer")
        if not args.serve_only:
            message = f"{exc}\n\n日志文件：{log_path}"
            ctypes.windll.user32.MessageBoxW(None, message, "RO Designer", 0x10)
        return 1


if __name__ == "__main__":
    multiprocessing.freeze_support()
    sys.exit(main())
