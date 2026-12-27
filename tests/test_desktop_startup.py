"""Regression checks for first-launch HTTP readiness and the Edge handoff."""

import asyncio
import json
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
from types import SimpleNamespace
import unittest
from unittest.mock import AsyncMock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import desktop


PROFILE = Path("isolated-edge-profile")
URL = "http://127.0.0.1:50000/"


class DesktopStartupTests(unittest.IsolatedAsyncioTestCase):
    def test_app_profile_seeds_disabled_gestures_without_overwriting_preferences(self):
        with TemporaryDirectory() as directory:
            profile = Path(directory)
            preferences = profile / "Default" / "Preferences"
            desktop.prepare_edge_profile(profile)
            self.assertIs(json.loads(preferences.read_text(encoding="utf-8"))["edge_mouse_gesture"]["enabled"], False)
            existing = '{"another_preference": true}'
            preferences.write_text(existing, encoding="utf-8")
            desktop.prepare_edge_profile(profile)
            self.assertEqual(preferences.read_text(encoding="utf-8"), existing)

    async def test_launch_disables_edge_mouse_gesture_features_for_app_profile(self):
        with patch.object(desktop.asyncio, "create_subprocess_exec", new_callable=AsyncMock) as launch:
            await desktop.open_edge(Path("msedge.exe"), PROFILE, URL)
        launch.assert_awaited_once()
        args = launch.await_args.args
        self.assertIn(f"--user-data-dir={PROFILE}", args)
        self.assertIn("--disable-features=msEdgeMouseGestureSupported,msEdgeMouseGestureDefaultEnabled", args)

    async def test_service_must_answer_http_before_it_is_ready(self):
        keep_serving = asyncio.create_task(asyncio.sleep(60))
        try:
            with patch.object(desktop, "probe_local_service", side_effect=[ConnectionRefusedError(), False, True]) as probe:
                await desktop.wait_for_service(keep_serving, 50000)
            self.assertEqual(probe.await_count, 3)
        finally:
            keep_serving.cancel()
            await asyncio.gather(keep_serving, return_exceptions=True)

    async def test_closed_initial_launcher_does_not_stop_server_after_handoff(self):
        navigation = desktop.DesktopNavigation(None)
        owner_seen = asyncio.Event()
        owner_active = True
        calls = 0

        def owns_profile(profile):
            nonlocal calls
            self.assertEqual(profile, PROFILE)
            calls += 1
            if calls == 1:
                return False
            owner_seen.set()
            return owner_active

        launcher = SimpleNamespace(pid=42, returncode=0, wait=AsyncMock(return_value=0))
        with (patch.object(desktop, "open_edge", return_value=launcher) as launch,
              patch.object(desktop, "edge_owns_profile", side_effect=owns_profile),
              patch.object(desktop, "EDGE_CLOSE_GRACE", 0.05), patch.object(desktop, "POLL_INTERVAL", 0.01)):
            session = asyncio.create_task(desktop.run_edge_session(Path("msedge.exe"), PROFILE, URL, navigation))
            await asyncio.wait_for(owner_seen.wait(), timeout=2)
            self.assertFalse(session.done())
            navigation.opened = True
            owner_active = False
            await asyncio.wait_for(session, timeout=2)
        launch.assert_awaited_once()

    async def test_failed_first_open_retries_once_without_changing_profile_or_url(self):
        navigation = desktop.DesktopNavigation(None)
        launcher = SimpleNamespace(pid=42, returncode=0, wait=AsyncMock(return_value=0))

        async def check_profile(profile, navigation):
            self.assertEqual(profile, PROFILE)
            if launcher.wait.await_count == 2:
                navigation.opened = True

        with (patch.object(desktop, "open_edge", return_value=launcher) as launch,
              patch.object(desktop, "wait_for_profile_close", side_effect=check_profile)):
            await desktop.run_edge_session(Path("msedge.exe"), PROFILE, URL, navigation)
        self.assertEqual(launch.await_count, 2)
        self.assertEqual(launch.await_args_list[0], launch.await_args_list[1])

    async def test_only_successful_document_request_marks_navigation(self):
        async def app(scope, receive, send):
            await send({"type": "http.response.start", "status": status})

        navigation = desktop.DesktopNavigation(app)
        receive, send = AsyncMock(), AsyncMock()
        status = 200
        await navigation({"type": "http", "method": "GET", "path": "/api/components"}, receive, send)
        self.assertFalse(navigation.opened)
        status = 503
        await navigation({"type": "http", "method": "GET", "path": "/"}, receive, send)
        self.assertFalse(navigation.opened)
        status = 200
        await navigation({"type": "http", "method": "GET", "path": "/"}, receive, send)
        self.assertTrue(navigation.opened)


if __name__ == "__main__":
    unittest.main()
