"""Which overlay pages OBS has loaded — the list the console's dead-source
reload compares OBS's PRSH sources against (server/overlay_pages.py)."""
import asyncio

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from server.api import router_v1
from server.api.v1.overlays import _on_connect, _on_disconnect
from server.overlay_pages import OverlayPages


@pytest.fixture(autouse=True)
def _clean():
    OverlayPages.reset()
    yield
    OverlayPages.reset()


def test_only_pages_inside_obs_are_recorded():
    asyncio.run(_on_connect("a", {}, {"page": "/layout/schedule/schedule.html", "obs": True}))
    asyncio.run(_on_connect("b", {}, {"page": "/layout/schedule/schedule.html", "obs": False}))  # a console preview
    asyncio.run(_on_connect("c", {}, None))  # the console itself
    asyncio.run(_on_connect("d", {}, {"page": "/api/v1/state", "obs": True}))  # not an overlay page
    assert OverlayPages.pages() == ["/layout/schedule/schedule.html"]


def test_a_page_leaves_with_its_socket_and_duplicates_count():
    asyncio.run(_on_connect("a", {}, {"page": "/layout/x/x.html", "obs": True}))
    asyncio.run(_on_connect("b", {}, {"page": "/layout/x/x.html", "obs": True}))
    assert OverlayPages.pages() == ["/layout/x/x.html", "/layout/x/x.html"]
    asyncio.run(_on_disconnect("a"))
    assert OverlayPages.pages() == ["/layout/x/x.html"]


def test_endpoint_reports_pages_and_port():
    asyncio.run(_on_connect("a", {}, {"page": "/layout/x/x.html?team=1", "obs": True}))
    app = FastAPI()
    app.include_router(router_v1)
    body = TestClient(app).get("/api/v1/overlays/pages").json()
    assert body["pages"] == ["/layout/x/x.html?team=1"]
    assert isinstance(body["port"], int)
