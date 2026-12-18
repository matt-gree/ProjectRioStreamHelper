"""Game-mode resolution must never hold the live scoreboard off air.

`_apply_hud_game_mode` runs inside the HUD frame handler, BEFORE the frame is
parsed and written to state, and under the provider lock — so anything it waits
on delays the board itself and queues every frame behind it. Two things used to
make that wait unbounded:

  * the startup `force=True` refresh held the game-modes lock across pyrio's
    completer-cache rebuild (~42s cold), which nothing waiting on `_game_modes`
    needs; and
  * an unreachable Project Rio could be an indefinite wait rather than a
    failed one (pyrio's client now times out, but the live path keeps its own
    much shorter budget).
"""
import asyncio

import pytest

from server.rio import stats_api

# Several tests below swap the client in by plain assignment; keep the real one.
_REAL_GET_CLIENT = stats_api._get_client


@pytest.fixture(autouse=True)
def _reset_module_cache(monkeypatch):
    monkeypatch.setattr(stats_api, "_game_modes", {}, raising=False)
    monkeypatch.setattr(stats_api, "_game_modes_lock", None, raising=False)
    monkeypatch.setattr(stats_api, "_cache_refresh_lock", None, raising=False)
    monkeypatch.setattr(stats_api, "_modes_task", None, raising=False)
    monkeypatch.setattr(stats_api, "_modes_failed_at", None, raising=False)
    yield


class _TagSet:
    def __init__(self, name, id):
        self.name, self.id = name, id


class _Client:
    """Stand-in for pyrio's AsyncRioClient: a fast active list, a slow catalogue.

    ``tag_sets.list(active_only=True)`` is the mode list (``list_game_modes``);
    the full catalogue counts as ``refreshed`` after a ``cache.clear()`` and as
    ``warmed`` otherwise.
    """

    def __init__(self, refresh_delay=0.0, list_delay=0.0):
        self.refresh_delay = refresh_delay
        self.list_delay = list_delay
        self.refreshed = 0
        self.warmed = 0
        self._cleared = False
        self.cache = self
        self.tag_sets = self

    def clear(self):
        self._cleared = True

    async def list(self, active_only=False, community_ids=None):
        if active_only:
            return await self.list_game_modes()
        await asyncio.sleep(self.refresh_delay)
        if self._cleared:
            self.refreshed += 1
            self._cleared = False
        else:
            self.warmed += 1
        return [_TagSet("Ranked", 7)]

    async def list_game_modes(self):
        await asyncio.sleep(self.list_delay)
        return [_TagSet("Ranked", 7)]


async def test_the_slow_cache_refresh_no_longer_gates_the_mode_list():
    """The startup refresh is ~20x slower than the call that fills _game_modes.
    A concurrent resolve must wait for the mode list only."""
    client = _Client(refresh_delay=0.6, list_delay=0.0)
    stats_api._get_client = lambda: client

    startup = asyncio.create_task(stats_api.fetch_game_modes(force=True))
    await asyncio.sleep(0)  # let it reach the lock

    loop = asyncio.get_running_loop()
    began = loop.time()
    name = await stats_api.resolve_tag_set_name(7, timeout=stats_api.LIVE_RESOLVE_TIMEOUT)
    waited = loop.time() - began

    assert name == "Ranked"
    # Regression: this waited out the whole refresh (0.6s here, ~42s in life).
    assert waited < 0.3, f"live resolve waited {waited:.2f}s on the cache refresh"

    await startup
    assert client.refreshed == 1, "the tag-set catalogue must still be refreshed"


async def test_a_concurrent_fetch_is_not_serialised_behind_the_cache_refresh():
    """The lock-scope fix, stated without the new `timeout` argument.

    Deliberately uses only the original call surface, so it fails on the old
    code for the BEHAVIOUR (waiting out the refresh) rather than for a changed
    signature — which is the claim that actually matters.
    """
    client = _Client(refresh_delay=0.6, list_delay=0.0)
    stats_api._get_client = lambda: client

    startup = asyncio.create_task(stats_api.fetch_game_modes(force=True))
    await asyncio.sleep(0)

    loop = asyncio.get_running_loop()
    began = loop.time()
    modes = await stats_api.fetch_game_modes()      # no force, no timeout
    waited = loop.time() - began

    assert modes == {"Ranked": 7}
    assert waited < 0.3, f"waited {waited:.2f}s behind the completer-cache refresh"
    await startup


async def test_an_unreachable_api_gives_up_instead_of_holding_the_board():
    """Without a budget a hung API holds the frame, and the scoreboard never comes up."""
    # Released explicitly so the suite doesn't pay for the hang it is simulating.
    released = asyncio.Event()

    class _Hanging(_Client):
        async def list_game_modes(self):
            await asyncio.wait_for(released.wait(), 30)
            return []

    stats_api._get_client = lambda: _Hanging()

    loop = asyncio.get_running_loop()
    began = loop.time()
    try:
        name = await stats_api.resolve_tag_set_name(7, timeout=0.1)
        waited = loop.time() - began
    finally:
        released.set()

    assert name == ""          # '' already means "leave the tag alone"
    assert waited < 1.0, f"live resolve blocked for {waited:.2f}s on a dead API"


async def test_a_timed_out_resolve_leaves_the_fetch_running_for_the_next_frame():
    """shield, not cancel: the next HUD frame should find the cache warm rather
    than restarting the same round-trip."""
    client = _Client(list_delay=0.3)
    stats_api._get_client = lambda: client

    assert await stats_api.resolve_tag_set_name(7, timeout=0.05) == ""
    await asyncio.sleep(0.5)                       # the shielded fetch finishes
    assert stats_api._game_modes == {"Ranked": 7}
    assert await stats_api.resolve_tag_set_name(7, timeout=0.05) == "Ranked"


async def test_no_timeout_keeps_the_original_blocking_behaviour():
    # Background callers (the pools, the Settings refresh) still wait properly.
    stats_api._get_client = lambda: _Client(list_delay=0.05)
    assert await stats_api.resolve_tag_set_name(7) == "Ranked"


async def test_an_unknown_tag_set_still_resolves_to_empty():
    stats_api._get_client = lambda: _Client()
    assert await stats_api.resolve_tag_set_name(999, timeout=1.0) == ""
    assert await stats_api.resolve_tag_set_name(None, timeout=1.0) == ""
    assert await stats_api.resolve_tag_set_name(-1, timeout=1.0) == ""


# --- the retry that keeps a cold start from costing the whole game its tag ---

async def test_a_cold_start_frame_retries_the_mode_on_the_next_frame(monkeypatch):
    """Giving up inside the budget must not mean giving up on the game.

    `_apply_hud_game_mode` only runs on a NEW game, so a cold-start timeout used
    to leave stats_tag unset for the entire game — the log line for that is
    "no game mode configured; skipping API stats fetch".
    """
    from server.rio.provider import RioGameDataProvider as P
    from server.settings import Settings

    monkeypatch.setattr(P, "_hud_targets", [1])
    monkeypatch.setattr(P, "_game_mode_unresolved", False)

    # Frame 1: modes not loaded yet, resolve times out.
    async def slow(_id, timeout=None):
        return ""
    monkeypatch.setattr(stats_api, "resolve_tag_set_name", slow)
    monkeypatch.setattr(stats_api, "modes_ready", lambda: False)

    await P._apply_hud_game_mode({"tag_set": 7})
    assert P._game_mode_unresolved is True
    assert Settings.Get("scoreboards.binding.1.stats_tag", None) is None

    # Frame 2: the modes have arrived; the retry resolves and writes the tag.
    async def fast(_id, timeout=None):
        return "Ranked"
    monkeypatch.setattr(stats_api, "resolve_tag_set_name", fast)
    monkeypatch.setattr(stats_api, "modes_ready", lambda: True)

    await P._apply_hud_game_mode({"tag_set": 7})
    assert P._game_mode_unresolved is False
    assert Settings.Get("scoreboards.binding.1.stats_tag") == "Ranked"


async def test_a_genuinely_unknown_mode_stops_retrying(monkeypatch):
    from server.rio.provider import RioGameDataProvider as P

    monkeypatch.setattr(P, "_hud_targets", [1])
    monkeypatch.setattr(P, "_game_mode_unresolved", True)

    async def unknown(_id, timeout=None):
        return ""
    monkeypatch.setattr(stats_api, "resolve_tag_set_name", unknown)
    monkeypatch.setattr(stats_api, "modes_ready", lambda: True)   # we DID look

    await P._apply_hud_game_mode({"tag_set": 999})
    assert P._game_mode_unresolved is False, "an unknown mode must settle, not spin"


async def test_a_new_game_with_no_mode_clears_the_last_games(monkeypatch):
    """An unranked game after an NNL one kept the NNL tag — its stats, and its
    league logo. A definite "no mode" on a new game is an answer."""
    from server.rio.provider import RioGameDataProvider as P
    from server.settings import Settings

    monkeypatch.setattr(P, "_hud_targets", [1])
    monkeypatch.setattr(P, "_game_mode_unresolved", False)
    await Settings.Set("scoreboards.binding.1.stats_tag", "NNL Season 4")

    async def unknown(_id, timeout=None):
        return ""
    monkeypatch.setattr(stats_api, "resolve_tag_set_name", unknown)
    monkeypatch.setattr(stats_api, "modes_ready", lambda: False)   # never needed

    await P._apply_hud_game_mode({"tag_set": -1}, new_game=True)
    assert P._game_mode_unresolved is False
    assert Settings.Get("scoreboards.binding.1.stats_tag") == ""


async def test_a_new_game_not_yet_resolvable_says_nothing(monkeypatch):
    from server.rio.provider import RioGameDataProvider as P
    from server.settings import Settings

    monkeypatch.setattr(P, "_hud_targets", [1])
    await Settings.Set("scoreboards.binding.1.stats_tag", "NNL Season 4")

    async def slow(_id, timeout=None):
        return ""
    monkeypatch.setattr(stats_api, "resolve_tag_set_name", slow)
    monkeypatch.setattr(stats_api, "modes_ready", lambda: False)

    await P._apply_hud_game_mode({"tag_set": 7}, new_game=True)
    assert P._game_mode_unresolved is True
    assert Settings.Get("scoreboards.binding.1.stats_tag") == "NNL Season 4"


async def test_a_new_game_hands_a_picked_board_back_to_the_feed(monkeypatch):
    from server.rio.provider import RioGameDataProvider as P
    from server.settings import Settings

    async def fast(_id, timeout=None):
        return "S14 Superstars Off"
    monkeypatch.setattr(P, "_hud_targets", [1])
    monkeypatch.setattr(stats_api, "resolve_tag_set_name", fast)
    monkeypatch.setattr(stats_api, "modes_ready", lambda: True)
    await Settings.Set("scoreboards.binding.1.stats_tag", "NNL Season 4")
    await Settings.Set("scoreboards.binding.1.stats_tag_manual", True)

    await P._apply_hud_game_mode({"tag_set": 7}, new_game=True)
    assert Settings.Get("scoreboards.binding.1.stats_tag") == "S14 Superstars Off"
    assert Settings.Get("scoreboards.binding.1.stats_tag_manual") is False



async def test_a_retry_hands_back_the_last_games_pick(monkeypatch):
    """Cold start: the new-game frame could not name the mode, so the last
    game's pick still stood. The retry that names it finishes that frame's job."""
    from server.rio.provider import RioGameDataProvider as P
    from server.settings import Settings

    async def fast(_id, timeout=None):
        return "S14 Superstars Off"
    monkeypatch.setattr(P, "_hud_targets", [1])
    monkeypatch.setattr(stats_api, "resolve_tag_set_name", fast)
    monkeypatch.setattr(stats_api, "modes_ready", lambda: True)
    await Settings.Set("scoreboards.binding.1.stats_tag", "NNL Season 4")
    await Settings.Set("scoreboards.binding.1.stats_tag_manual", True)
    monkeypatch.setattr(P, "_picks_at_new_game", {1: (True, "NNL Season 4")})

    await P._apply_hud_game_mode({"tag_set": 7}, budget=0, new_game=True, retry=True)
    assert Settings.Get("scoreboards.binding.1.stats_tag") == "S14 Superstars Off"
    assert Settings.Get("scoreboards.binding.1.stats_tag_manual") is False


async def test_a_retry_keeps_a_pick_made_while_the_modes_loaded(monkeypatch):
    """The producer picked a mode between the new-game frame and the modes
    arriving. That pick is this game's, and a pick lasts for its game."""
    from server.rio.provider import RioGameDataProvider as P
    from server.settings import Settings

    async def fast(_id, timeout=None):
        return "S14 Superstars Off"
    monkeypatch.setattr(P, "_hud_targets", [1])
    monkeypatch.setattr(stats_api, "resolve_tag_set_name", fast)
    monkeypatch.setattr(stats_api, "modes_ready", lambda: True)
    monkeypatch.setattr(P, "_picks_at_new_game", {1: (False, None)})
    await Settings.Set("scoreboards.binding.1.stats_tag", "NNL Season 4")
    await Settings.Set("scoreboards.binding.1.stats_tag_manual", True)

    await P._apply_hud_game_mode({"tag_set": 7}, budget=0, new_game=True, retry=True)
    assert Settings.Get("scoreboards.binding.1.stats_tag") == "NNL Season 4"
    assert Settings.Get("scoreboards.binding.1.stats_tag_manual") is True


# --- launch-time ordering -------------------------------------------------

async def test_prime_caches_publishes_modes_before_the_slow_rebuild(monkeypatch):
    """The mode list must be available long before the completer-cache rebuild,
    because a HUD frame waits on the first and nothing live reads the second."""
    order = []

    async def fake_fetch(force=False):
        order.append("modes")
        stats_api._game_modes = {"Ranked": 7}
        return stats_api._game_modes

    async def fake_refresh():
        order.append("refresh")

    monkeypatch.setattr(stats_api, "fetch_game_modes", fake_fetch)
    monkeypatch.setattr(stats_api, "warm_completer_cache", fake_refresh)
    monkeypatch.setattr(stats_api, "STARTUP_CACHE_REFRESH_DELAY", 0.05)

    task = asyncio.create_task(stats_api.prime_caches())
    await asyncio.sleep(0.01)
    # Modes are up while the rebuild is still waiting out its delay.
    assert order == ["modes"]
    assert stats_api.modes_ready()

    await task
    assert order == ["modes", "refresh"]


async def test_the_completer_warmup_still_happens(monkeypatch):
    """Deferred, not dropped. And it reads the ONE accessor PRSH depends on
    rather than force-refreshing all three sections."""
    client = _Client(refresh_delay=0.0)
    stats_api._get_client = lambda: client
    monkeypatch.setattr(stats_api, "STARTUP_CACHE_REFRESH_DELAY", 0.01)
    await stats_api.prime_caches()
    assert client.warmed == 1
    assert client.refreshed == 0, "startup must not force a full rebuild"


# --- an explicit re-read brings the mode back with the game ---------------

async def test_re_reading_the_same_game_restores_its_mode(monkeypatch):
    """Clear game blanks the mode (it goes with the game); Re-read HUD brings
    the game back. The mode is only resolved on a NEW game, so re-reading the
    SAME game used to come back with no mode at all."""
    from pathlib import Path
    import server.rio.provider as provider
    from server.bindings import clear_stats_tag
    from server.rio.provider import RioGameDataProvider as P
    from server.settings import Settings

    frame = {"inning": 4, "away_score": 3, "home_score": 1, "game_id": "g1", "tag_set": 7}

    async def value(v):
        return v

    async def fast(_id, timeout=None):
        return "Ranked"

    class Watcher:
        hud_file = Path("/tmp/decoded.hud.json")
        latest_game_data = frame
        last_error = None

        def reload(self):
            return value(dict(frame))

    monkeypatch.setattr(P, "_hud_targets", [1])
    monkeypatch.setattr(stats_api, "resolve_tag_set_name", fast)
    monkeypatch.setattr(stats_api, "modes_ready", lambda: True)
    monkeypatch.setattr(provider, "get_user_hud_path", lambda: value(Watcher.hud_file))
    P.hud_watcher = Watcher()

    # The game is already on the board — not a new game on the next read.
    await P._on_hud_game_update(dict(frame))
    assert Settings.Get("scoreboards.binding.1.stats_tag") == "Ranked"

    await clear_stats_tag(1)
    assert Settings.Get("scoreboards.binding.1.stats_tag") == ""

    await P.FetchHUDGame()
    assert Settings.Get("scoreboards.binding.1.stats_tag") == "Ranked"


async def test_re_reading_never_overrides_a_producers_pick(monkeypatch):
    from server.rio.provider import RioGameDataProvider as P
    from server.settings import Settings

    async def fast(_id, timeout=None):
        return "Ranked"
    monkeypatch.setattr(P, "_hud_targets", [1])
    monkeypatch.setattr(stats_api, "resolve_tag_set_name", fast)
    monkeypatch.setattr(stats_api, "modes_ready", lambda: True)
    await Settings.Set("scoreboards.binding.1.stats_tag", "My Season")
    await Settings.Set("scoreboards.binding.1.stats_tag_manual", True)

    await P._apply_hud_game_mode({"tag_set": 7})
    assert Settings.Get("scoreboards.binding.1.stats_tag") == "My Season"


# --- a Project Rio that is down must not be asked once per frame ----------

class _Failing(_Client):
    def __init__(self):
        super().__init__()
        self.calls = 0

    async def list_game_modes(self):
        from pyrio.web import APIConnectionError

        self.calls += 1
        raise APIConnectionError("rio is down")


async def test_a_failed_mode_fetch_is_not_repeated_by_every_caller(monkeypatch):
    """Each HUD frame of a cold-start game and each ongoing-pool tick finds the
    cache empty. Without a backoff every one of them re-asked a Rio that had
    just failed — one request per frame per streamer while it was down."""
    client = _Failing()
    monkeypatch.setattr(stats_api, "_get_client", lambda: client)

    for _ in range(10):
        assert await stats_api.fetch_game_modes() == {}
    assert client.calls == 1

    # Past the backoff it asks again — once.
    monkeypatch.setattr(stats_api, "MODES_RETRY_AFTER", 0.0)
    await stats_api.fetch_game_modes()
    assert client.calls == 2


async def test_an_explicit_refresh_ignores_the_backoff(monkeypatch):
    client = _Failing()
    monkeypatch.setattr(stats_api, "_get_client", lambda: client)
    monkeypatch.setattr(stats_api, "refresh_completer_cache", _noop)
    await stats_api.fetch_game_modes()
    await stats_api.fetch_game_modes(force=True)   # the producer's Refresh
    assert client.calls == 2


async def _noop():
    return None


async def test_budgeted_resolves_share_one_in_flight_fetch(monkeypatch):
    """A run of HUD frames waits on ONE request, not one queued per frame."""
    client = _Client(list_delay=0.2)
    calls = []
    real = client.list_game_modes

    async def counted():
        calls.append(1)
        return await real()
    client.list_game_modes = counted
    monkeypatch.setattr(stats_api, "_get_client", lambda: client)

    for _ in range(5):
        assert await stats_api.resolve_tag_set_name(7, timeout=0) == ""
    await asyncio.sleep(0.4)
    assert len(calls) == 1
    assert await stats_api.resolve_tag_set_name(7, timeout=0) == "Ranked"


async def test_a_retry_frame_does_not_wait_on_the_api(monkeypatch):
    """The new-game frame spends the budget; the frames after it must not each
    spend it again, or an unreachable Rio is a stall on every frame."""
    from server.rio.provider import RioGameDataProvider as P

    monkeypatch.setattr(P, "_hud_targets", [1])
    seen = []

    async def resolve(_id, timeout=None):
        seen.append(timeout)
        return ""
    monkeypatch.setattr(stats_api, "resolve_tag_set_name", resolve)
    monkeypatch.setattr(stats_api, "modes_ready", lambda: False)

    await P._apply_hud_game_mode({"tag_set": 7}, budget=0)
    assert seen == [0]


async def test_the_rio_client_carries_a_timeout(monkeypatch, tmp_path):
    """A hung Rio must fail, not hold a request open forever: the shared client
    is built with PRSH's connect/read budget."""
    monkeypatch.setattr(stats_api, "_client", None)
    monkeypatch.setattr(stats_api, "load_rio_key", lambda: None)
    monkeypatch.setattr(stats_api, "user_data_dir", lambda: tmp_path)
    monkeypatch.setattr(stats_api, "_get_client", _REAL_GET_CLIENT)
    client = stats_api._get_client()
    assert client.timeout == stats_api.HTTP_TIMEOUT
    assert client is stats_api._get_client()   # one client per event loop
