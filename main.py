import sys
import os
import subprocess
import threading
import multiprocessing
import asyncio
from pathlib import Path

from uvicorn import Config, Server
from socketio import ASGIApp
from server.origin_guard import OriginGuard
from loguru import logger

from server import server, socketio
from server.paths import env_port, suppress_browser
from server.network import Network
from server.settings import Settings, Config as TSHConfig
from server.participants import Participants
from server.utils.uvilogger import setup_logger

# Signals the tray (main thread on macOS) that the server is up and URL is set.
_server_ready = threading.Event()
# Set when the server fails to start (e.g. port in use) so the tray can react.
_server_failed = threading.Event()
# Reference to the running uvicorn Server so the tray can request a graceful
# shutdown from the main thread without raising signals into Cocoa handlers.
_uvicorn_server = None


def _open_browser(url: str):
    """Open a browser tab. Uses 'open' directly on macOS for frozen-app reliability."""
    if sys.platform == "darwin":
        subprocess.Popen(["open", url])
    else:
        import webbrowser
        webbrowser.open_new_tab(url)


async def main() -> int:
    wr = _writable_root()
    log_dir = os.path.join(wr, 'logs')
    os.makedirs(log_dir, exist_ok=True)

    # prsh_*, not tsh_* — these files are the app's name on the user's disk and
    # in the in-app log viewer they open to report a bug, and they carried the
    # UPSTREAM project's initials (TournamentStreamHelper). Old tsh_* files are
    # left alone and still listed by GET /api/v1/logs, so nothing is lost.
    logger.add(
        os.path.join(log_dir, "prsh_info.txt"),
        format="[{time:YYYY-MM-DD HH:mm:ss}] - {level} - {file}:{function}:{line} | {message} | {extra}",
        encoding="utf-8",
        level="INFO",
        rotation="20 MB",
        enqueue=False
    )

    logger.add(
        os.path.join(log_dir, "prsh_error.txt"),
        format="[{time:YYYY-MM-DD HH:mm:ss}] - {level} - {file}:{function}:{line} | {message} | {extra}",
        encoding="utf-8",
        level="ERROR",
        rotation="20 MB",
        enqueue=False
    )

    await asyncio.gather(
        TSHConfig.Load(),
        Settings.Load(),
        Participants.Load()
    )

    # PRSH_DEV=1 is set by `npm run server` (via package.json).
    # Running python3 main.py directly uses production mode.
    dev_mode = os.environ.get("PRSH_DEV") == "1"
    await Settings.Set("server.dev", dev_mode)

    allow_lan = bool(Settings.Get("server.allow_lan", False))
    host = "0.0.0.0" if allow_lan else "127.0.0.1"
    # PRSH_PORT / PRSH_NO_BROWSER env overrides support isolated agent/CI
    # runs (paired with PRSH_USER_DATA_DIR — see server/paths.py).
    port = env_port() or Settings.Get("server.port", 5260)
    autostart = Settings.Get("server.autostart", True) and not suppress_browser()

    # What the process ACTUALLY binds, as opposed to what the setting now says —
    # the Network card reads both to know whether a restart is pending.
    Network.set_bound(host, port)

    uvi = Server(Config(
        # OriginGuard is outermost so Socket.IO is behind it too (server/origin_guard.py).
        app=OriginGuard(ASGIApp(
            socketio,
            other_asgi_app=server.app
        )),
        host=host,
        port=port,
        reload=Settings.Get("dev", False),
        loop=asyncio.get_event_loop(),
        # Without a bound, uvicorn waits on every open connection before the
        # lifespan shutdown runs — and OBS keeps browser sources connected, so
        # the tray's 5s join expired first and the shutdown (gc-overlay stop,
        # the final state save) never ran at all.
        timeout_graceful_shutdown=2,
    ))
    global _uvicorn_server
    _uvicorn_server = uvi

    setup_logger()

    try:
        task_serve = asyncio.create_task(uvi.serve(), name="uvicorn")

        # Wait for uvicorn to start. If the task finishes before
        # uvi.started is set, the server failed (e.g. port in use).
        while not uvi.started:
            if task_serve.done():
                exc = task_serve.exception()
                logger.error("Server failed to start: {}", exc or "unknown error")
                _server_failed.set()
                return 1
            await asyncio.sleep(0.1)

        for uvi_server in uvi.servers:
            for socket in uvi_server.sockets:
                host_port = socket.getsockname()
                host = host_port[0]
                port = host_port[1]

        if host == "0.0.0.0":
            host = "localhost"

        server_url = f"http://{host}:{port}/"
        await TSHConfig.SetServerURL(server_url)

        # Signal the tray (if running on main thread) that the URL is ready.
        _server_ready.set()

        if autostart:
            logger.debug("opening browser to {server_url}", server_url=server_url)
            await asyncio.to_thread(_open_browser, server_url)

        logger.debug("awaiting server")
        tasks, _ = await asyncio.wait([task_serve])
        for task in tasks:
            if task.exception():
                raise task.exception()

    except (asyncio.exceptions.CancelledError, KeyboardInterrupt):
        pass

    return 0


def _run_asyncio():
    """Entry point for the background asyncio thread (macOS frozen mode)."""
    try:
        asyncio.run(main())
    except (asyncio.CancelledError, KeyboardInterrupt):
        pass
    except Exception:
        logger.exception("Server thread exiting due to exception")
    finally:
        # If server never became ready, signal failure so the main thread doesn't hang.
        if not _server_ready.is_set():
            _server_failed.set()


def _selftest() -> int:
    """Launch-ability check for a freshly built binary (`PRSH --selftest`).

    Reaching this function at all is most of the test: main.py's
    module-level imports have already run, and that graph is where a
    frozen build dies without leaving a trace. A dependency that reads its
    own distribution metadata at import time (see the copy_metadata note in
    PRSH.spec) raises before the app executes a line of its own code — no
    log file, no server, just a PyInstaller crash dialog on the user's
    machine. Nothing in CI caught that until this existed.

    What follows covers the two things importing main.py does NOT reach:
    the platform modules imported lazily inside the frozen branch below,
    and the files that are read off disk rather than imported. PyInstaller
    has no reason to trace either, so both are spec entries that can go
    stale silently — a missing data path lets the app start and simply
    serves a blank page or a themeless overlay.
    """
    import importlib

    from server.paths import app_root

    failures: list[str] = []

    lazy = ['server.port_conflict']
    if sys.platform == 'darwin':
        lazy += ['server.tray', 'PyObjCTools.AppHelper']
    elif sys.platform == 'win32':
        lazy.append('server.win_window')
    for name in lazy:
        try:
            importlib.import_module(name)
        except Exception as exc:
            failures.append(f"import {name} -> {exc.__class__.__name__}: {exc}")

    # Read at runtime by path, never imported. The manifest is a pair
    # because PyInstaller drops dot-prefixed dirs on Windows and the spec
    # stages a second copy — server.py accepts either, so this does too.
    root = app_root()
    required = [
        ('dist/index.html',),
        ('dist/assets',),
        ('dist/.vite/manifest.json', 'dist/vite_manifest.json'),
        ('public/layout',),
        ('public/design',),
        ('public/game_assets',),
        ('public/logo.png',),
        # pyrio's data: staged at pyrio/... by PRSH.spec, read from the
        # submodule's src layout when run from source.
        ('pyrio/_data', 'server/rio/pyrio/src/pyrio/_data'),
        ('pyrio/geometry/_data', 'server/rio/pyrio/src/pyrio/geometry/_data'),
        # The hit renderer. PRSH.spec bundles both halves only if the submodule
        # is checked out, and drops them without a word otherwise — which would
        # build an app that passes everything above and 404s the hit overlay.
        ('rio-visualizer/web/renderer.js',),
        ('rio-visualizer/rio_visualizer/data/stadiums',),
    ]
    for candidates in required:
        if not any((root / rel).exists() for rel in candidates):
            failures.append(f"missing bundled path: {' or '.join(candidates)}")

    # The paths existing isn't the whole question: pyrio reads its data through
    # importlib.resources, so load a piece of each folder the way the server
    # does — character attributes and nicknames, walls, a collision mesh and a
    # park sheet's hazards.
    try:
        import pyrio
        from pyrio.geometry import hazards, triangles, walls

        pyrio.Character.parse('mario').attributes
        walls(pyrio.Stadium.MARIO_STADIUM)
        triangles(pyrio.Stadium.BOWSER_CASTLE)
        hazards(pyrio.Stadium.BOWSER_CASTLE)
    except Exception as exc:
        failures.append(f"pyrio data -> {exc.__class__.__name__}: {exc}")

    # The visualizer's Python half, the way /api/v1/visualizer/stadium reads it:
    # importable against the bundled pyrio, and able to load a park.
    try:
        from server.paths import ensure_rio_visualizer_on_path
        ensure_rio_visualizer_on_path()
        from rio_visualizer.api import load_stadium

        if load_stadium('Mario Stadium') is None:
            failures.append("rio_visualizer -> load_stadium('Mario Stadium') returned None")
    except Exception as exc:
        failures.append(f"rio_visualizer -> {exc.__class__.__name__}: {exc}")

    for failure in failures:
        print(f"selftest FAIL  {failure}")
    if failures:
        print(f"selftest FAILED with {len(failures)} problem(s); root={root}")
        return 1

    print(f"selftest OK  python={sys.version.split()[0]} "
          f"frozen={getattr(sys, 'frozen', False)} root={root}")
    return 0


def _writable_root() -> str:
    """Return a writable root directory for logs and user data.

    Frozen installs land in read-only locations (macOS .app bundles,
    Windows Program Files under UAC), so redirect to per-user app data.
    In dev mode everything stays relative to CWD.
    """
    frozen = getattr(sys, 'frozen', False) and hasattr(sys, '_MEIPASS')
    if frozen and sys.platform == 'darwin':
        root = os.path.join(os.path.expanduser('~'), 'Library', 'Application Support', 'PRSH')
    elif frozen and sys.platform == 'win32':
        base = os.environ.get('LOCALAPPDATA') or os.path.join(os.path.expanduser('~'), 'AppData', 'Local')
        root = os.path.join(base, 'PRSH')
    else:
        return '.'
    os.makedirs(root, exist_ok=True)
    return root


if __name__ == '__main__':
    # Pyinstaller fix
    multiprocessing.freeze_support()

    # Checked before the stdout/stderr redirect and the tray/Tk branch
    # below, so the result reaches the caller's console and the process
    # exits instead of parking on a tray icon. CI runs this against the
    # freshly built binary on every platform — see build-release.yml.
    if '--selftest' in sys.argv[1:]:
        sys.exit(_selftest())

    # Relaunched by the in-app updater (server/updater.py). The producer's
    # console tab is still open and reloads itself onto the new build, so a
    # second tab would only be one more to close.
    if '--after-update' in sys.argv[1:]:
        os.environ['PRSH_NO_BROWSER'] = '1'

    frozen = getattr(sys, 'frozen', False) and hasattr(sys, '_MEIPASS')
    if frozen:
        # CWD is set by installer/runtime_hook_chdir.py before imports ran.
        # Use a writable root for logs (macOS .app bundles may be read-only).
        wr = _writable_root()
        log_dir = os.path.join(wr, 'logs')
        os.makedirs(log_dir, exist_ok=True)
        sys.stderr = open(os.path.join(log_dir, 'prsh_error.txt'), 'w', encoding='utf-8')
        sys.stdout = open(os.path.join(log_dir, 'prsh_info.txt'), 'w', encoding='utf-8')

    if frozen and sys.platform in ("darwin", "win32"):
        # Pre-flight port check on the main thread. If the configured port is
        # in use, show a dialog (auto-retry / open settings / quit) before
        # starting the server. Tk requires the main thread, so this must
        # happen before the server background thread is spawned.
        from server.port_conflict import preflight_port_check
        if preflight_port_check() is None:
            sys.exit(0)

        # Both pystray (macOS) and tkinter (Windows) must run on the main thread.
        # Run the asyncio server in a background thread instead.
        t = threading.Thread(target=_run_asyncio, daemon=True)
        t.start()

        # Wait for the server to be ready or fail.
        while not _server_ready.is_set() and not _server_failed.is_set():
            _server_ready.wait(timeout=0.5)

        if _server_failed.is_set():
            logger.error("Server failed to start — exiting. Check logs for details.")
            # Pre-flight should have caught port-in-use, so this is likely a
            # harder failure (permissions, missing deps, crash during import).
            # Reveal the log directory so the user can grab the file.
            try:
                from server.port_conflict import reveal_in_file_manager
                reveal_in_file_manager(Path(log_dir) / "prsh_error.txt")
            except Exception:
                pass
            sys.exit(1)

        if sys.platform == "darwin":
            try:
                from server.tray import Tray
                tray = Tray.create_tray()
                from server.updater import Updater
                Updater.set_exit_hook(Tray.request_exit)
                tray.run()  # blocks main thread; user quits via "Exit" in the tray menu
            except Exception:
                logger.exception("Tray failed to start; server will keep running until process is killed")
                t.join()  # keep main thread alive so the daemon server thread stays up
            # Tray has exited — wait briefly for the server thread to finish
            # its lifespan shutdown (settings save, gc-overlay stop, etc.)
            # before forcing exit. Without this, macOS shows "Not Responding"
            # while the daemon thread is forcibly torn down.
            t.join(timeout=5.0)
            # A shutdown that overran the join never reached ControllerOverlay.
            # Stop — and os._exit runs nothing — so end the child here or it is
            # orphaned holding its port (a no-op if shutdown already stopped it).
            try:
                from server.controller_overlay import ControllerOverlay
                ControllerOverlay.KillNow()
            except Exception:
                pass
            os._exit(0)
        else:
            # Windows: show a persistent taskbar window instead of a tray icon.
            # A visible window always appears in the taskbar, solving the tray overflow issue.
            from server.win_window import WinWindow
            cfg = TSHConfig.config
            WinWindow.create_and_run(
                server_url=cfg.get("server_url", "http://localhost:5260/"),
                version=cfg.get("version", ""),
                name=cfg.get("name", "PRSH"),
            )
    else:
        ret = 0
        try:
            ret = asyncio.run(main())
        except (asyncio.exceptions.CancelledError, KeyboardInterrupt):
            pass
        except Exception:
            logger.exception("Exiting application due to exception")
            sys.exit(1)
        finally:
            sys.exit(ret)
