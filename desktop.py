import argparse
import asyncio
import ctypes
from ctypes import wintypes
import json
import logging
import multiprocessing
import os
from pathlib import Path
import shutil
import socket
import sys
import tempfile

import uvicorn


SERVER_START_TIMEOUT = 15
EDGE_START_TIMEOUT = 35
EDGE_HANDOFF_TIMEOUT = 15
EDGE_CLOSE_GRACE = 1
POLL_INTERVAL = 0.1


class DesktopNavigation:
    def __init__(self, app):
        self.app = app
        self.opened = False

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http" or scope["path"] != "/" or scope["method"] != "GET":
            await self.app(scope, receive, send)
            return

        async def capture(message):
            await send(message)
            if message["type"] == "http.response.start" and message["status"] == 200:
                self.opened = True

        await self.app(scope, receive, capture)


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


def prepare_edge_profile(profile: Path):
    """Seed the designer's temporary profile before Edge can read its preferences."""
    preferences = profile / "Default" / "Preferences"
    preferences.parent.mkdir(exist_ok=True)
    try:
        with preferences.open("x", encoding="utf-8") as file:
            json.dump({"edge_mouse_gesture": {"enabled": False}}, file)
    except FileExistsError:
        # Do not overwrite a profile that Edge has already initialized.
        pass


async def open_edge(edge: Path, profile: Path, url: str):
    args = (str(edge), f"--app={url}", f"--user-data-dir={profile}", "--disable-background-mode",
            "--no-first-run", "--no-default-browser-check",
            "--disable-features=msEdgeMouseGestureSupported,msEdgeMouseGestureDefaultEnabled")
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


def edge_owns_profile(profile: Path) -> bool:
    # Chromium associates a message-only window with the full user-data directory.
    # A new Edge process can take it over after the initial launcher returns.
    find_window = ctypes.windll.user32.FindWindowExW
    find_window.argtypes = (wintypes.HWND, wintypes.HWND, wintypes.LPCWSTR, wintypes.LPCWSTR)
    find_window.restype = wintypes.HWND
    return bool(find_window(wintypes.HWND(-3), None, None, str(profile)))


async def probe_local_service(port: int) -> bool:
    reader, writer = await asyncio.open_connection("127.0.0.1", port)
    try:
        request = (f"GET /api/components HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n"
                   "Connection: close\r\n\r\n")
        writer.write(request.encode("ascii"))
        await writer.drain()
        status_line = await reader.readline()
        await reader.read()
        return status_line.split(maxsplit=2)[1:2] == [b"200"]
    finally:
        writer.close()
        await writer.wait_closed()


async def wait_for_service(serving, port: int):
    loop = asyncio.get_running_loop()
    deadline = loop.time() + SERVER_START_TIMEOUT
    while loop.time() < deadline:
        if serving.done():
            await serving
            raise RuntimeError("本地设计服务在启动时已停止。")
        try:
            if await asyncio.wait_for(probe_local_service(port), timeout=1):
                return
        except (OSError, TimeoutError):
            pass
        await asyncio.sleep(POLL_INTERVAL)
    raise RuntimeError("无法连接本地设计服务，启动已超时。")


async def wait_for_profile_close(profile: Path, navigation: DesktopNavigation):
    loop = asyncio.get_running_loop()
    grace = EDGE_CLOSE_GRACE if navigation.opened else EDGE_HANDOFF_TIMEOUT
    deadline = loop.time() + grace
    while loop.time() < deadline:
        if edge_owns_profile(profile):
            deadline = loop.time() + EDGE_CLOSE_GRACE
        await asyncio.sleep(POLL_INTERVAL)


async def run_edge_session(edge: Path, profile: Path, url: str, navigation: DesktopNavigation):
    loop = asyncio.get_running_loop()
    for attempt in range(2):
        browser = await open_edge(edge, profile, url)
        logging.info("Edge launcher PID %s, attempt %s", browser.pid, attempt + 1)
        deadline = loop.time() + EDGE_START_TIMEOUT
        while not navigation.opened and browser.returncode is None:
            if loop.time() >= deadline:
                raise RuntimeError("Microsoft Edge 未在规定时间内打开设计界面。")
            await asyncio.sleep(POLL_INTERVAL)
        status = await browser.wait()
        logging.info("Edge launcher PID %s exited with status %s", browser.pid, status)
        await wait_for_profile_close(profile, navigation)
        if navigation.opened:
            return
        if attempt == 0:
            logging.warning("Edge exited before the app opened. Retrying with the same local service.")
    raise RuntimeError(f"Microsoft Edge 未能打开设计界面，最后一次启动的返回代码为 {status}。")


async def run_desktop(server: uvicorn.Server, listener: socket.socket, edge: Path, profile: Path, url: str,
                      navigation: DesktopNavigation):
    serving = asyncio.create_task(server.serve(sockets=[listener]))
    try:
        await wait_for_service(serving, listener.getsockname()[1])
        logging.info("Local HTTP service verified at %s", url)
        browser = asyncio.create_task(run_edge_session(edge, profile, url, navigation))
        done, _ = await asyncio.wait((serving, browser), return_when=asyncio.FIRST_COMPLETED)
        if browser not in done:
            browser.cancel()
            await asyncio.gather(browser, return_exceptions=True)
            await serving
            raise RuntimeError("本地设计服务意外停止。")
        await browser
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
            navigation = DesktopNavigation(app)
            config = uvicorn.Config(app if args.serve_only else navigation, host="127.0.0.1", port=port,
                                    loop="asyncio", http="h11",
                                    ws="none", lifespan="off", log_config=None, access_log=False)
            server = uvicorn.Server(config)
            logging.info("RO Designer %s", url)
            if args.serve_only:
                if sys.stdout is not None:
                    print(url, flush=True)
                server.run(sockets=[listener])
            else:
                edge = find_edge()
                with tempfile.TemporaryDirectory(prefix="edge-", dir=app_data, ignore_cleanup_errors=True) as profile_dir:
                    profile = Path(profile_dir)
                    prepare_edge_profile(profile)
                    asyncio.run(run_desktop(server, listener, edge, profile, url, navigation))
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
