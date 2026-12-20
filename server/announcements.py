"""Announcements + version update check.

Pulls two things from GitHub and broadcasts matching items to all clients:

1. Release check — GET /repos/{repo}/releases/latest. If the tag is newer than
   the running version, a synthetic "Update available" announcement is added.

2. Arbitrary announcements — a JSON file on a dedicated `announcements` branch:
   https://raw.githubusercontent.com/{repo}/announcements/announcements.json

   Each entry:
     {
       "id": "unique-id",            required, used for dismiss tracking
       "title": "Short heading",     required
       "body":  "Longer text",       optional
       "severity": "info|warn|error|success", default "info"
       "min_version": "1.0.0",       optional, inclusive lower bound
       "max_version": "1.9.9",       optional, inclusive upper bound
       "expires_at": "2026-12-31T00:00:00Z",  optional, ISO-8601
       "link_url": "https://...",    optional
       "link_text": "View details"   optional
     }

Dismissals are stored in user settings under announcements.dismissed_ids.
"""

import asyncio
import os
import re
from datetime import datetime, timezone

import httpx
from loguru import logger

from server import socketio
from server.settings import Settings, Config


GITHUB_REPO = "matt-gree/ProjectRioStreamHelper"
ANNOUNCEMENTS_BRANCH = "announcements"
ANNOUNCEMENTS_URL = (
    f"https://raw.githubusercontent.com/{GITHUB_REPO}/"
    f"{ANNOUNCEMENTS_BRANCH}/announcements.json"
)
LATEST_RELEASE_URL = f"https://api.github.com/repos/{GITHUB_REPO}/releases/latest"
# Points every release check (the toast here and the Settings updater) at
# another `releases/latest`-shaped JSON. For testing the updater end to end
# before a release exists: GitHub's `/releases/latest` skips drafts and
# prereleases, so there is no way to stage an update on GitHub itself. Its
# asset URLs may be plain http (a local `python -m http.server` is enough).
UPDATE_FEED_ENV = "PRSH_UPDATE_FEED"
REFRESH_INTERVAL_SEC = 6 * 60 * 60
FETCH_TIMEOUT_SEC = 10
INITIAL_DELAY_SEC = 5


def latest_release_url() -> str:
    """The release-check URL: `PRSH_UPDATE_FEED` when set, else GitHub's."""
    return os.environ.get(UPDATE_FEED_ENV) or LATEST_RELEASE_URL


def _parse_version(v: str | None) -> tuple:
    if not v:
        return (0,)
    v = v.lstrip("vV").split("-")[0].split("+")[0]
    try:
        return tuple(int(p) for p in v.split("."))
    except ValueError:
        return (0,)


def _release_key(v: str | None) -> tuple:
    """Order two versions for "is this tag newer than what I'm running".

    `_parse_version` drops the prerelease tail, which is right for an
    announcement's min/max bounds and wrong here: it made `2.0.0-prerelease.16`
    and `2.0.0` EQUAL, so everyone on a prerelease was never told the release
    it was a preview of had shipped. A release outranks every prerelease of the
    same number, and prereleases order by their own counter (`.16` < `.17`).
    A git-describe suffix on a dev build (`-15-gabc-dirty`) is ignored.
    """
    base = _parse_version(v)
    if not v:
        return (base, 1, ())
    tail = v.lstrip("vV").split("+")[0]
    if "-" not in tail:
        return (base, 1, ())
    pre = tail.split("-", 1)[1]
    # A describe straight off a RELEASE tag (`2.0.0-9-gabc[-dirty]`) is nine
    # commits PAST 2.0.0, not a preview of it — read as a prerelease, every dev
    # build after a release was offered the release it is built on.
    if re.fullmatch(r"\d+-g[0-9a-f]+(-dirty)?", pre):
        return (base, 1, ())
    nums = re.findall(r"\d+", pre.split("-")[0])
    return (base, 0, tuple(int(n) for n in nums))


def _version_in_range(current: str, min_v: str | None, max_v: str | None) -> bool:
    cv = _parse_version(current)
    if min_v and cv < _parse_version(min_v):
        return False
    if max_v and cv > _parse_version(max_v):
        return False
    return True


def _prune_stale_update_dismissals(
    dismissed: list, current_version: str
) -> tuple[list, bool]:
    """Drop `update-X.Y.Z` dismissal entries whose version is <= the running one.

    The update announcement id encodes the target version (`update-1.0.2`), so
    dismissing 1.0.1 has no effect on whether the user sees 1.0.2 — the entry
    just sits in settings forever. Once we're at or past the dismissed version,
    that entry can never match a future announcement and is pure cruft.

    Non-`update-*` ids (manual announcements from the announcements branch) are
    left untouched. Malformed `update-X` ids whose tail doesn't parse as a
    version get treated as version 0.0.0 by `_parse_version` and so are also
    pruned — they were never going to match anything either.
    """
    cv = _release_key(current_version)
    pruned: list = []
    changed = False
    for aid in dismissed:
        if isinstance(aid, str) and aid.startswith("update-"):
            tag = aid[len("update-"):]
            if _release_key(tag) <= cv:
                changed = True
                continue
        pruned.append(aid)
    return pruned, changed


def _not_expired(expires_at: str | None) -> bool:
    if not expires_at:
        return True
    try:
        exp = datetime.fromisoformat(expires_at.replace("Z", "+00:00"))
        if exp.tzinfo is None:
            exp = exp.replace(tzinfo=timezone.utc)
        return exp > datetime.now(timezone.utc)
    except Exception:
        return True


class Announcements:
    _task: asyncio.Task | None = None
    _active: list = []

    @classmethod
    async def Start(cls):
        if cls._task is not None:
            return
        cls._task = asyncio.create_task(cls._run(), name="announcements")

    @classmethod
    async def Stop(cls):
        if cls._task is None:
            return
        cls._task.cancel()
        try:
            await cls._task
        except (asyncio.CancelledError, Exception):
            pass
        cls._task = None

    @classmethod
    async def _run(cls):
        try:
            await asyncio.sleep(INITIAL_DELAY_SEC)
        except asyncio.CancelledError:
            return
        while True:
            try:
                await cls.Refresh()
            except Exception:
                logger.exception("[Announcements] refresh failed")
            try:
                await asyncio.sleep(REFRESH_INTERVAL_SEC)
            except asyncio.CancelledError:
                return

    @classmethod
    async def Refresh(cls):
        current_version = Config.config.get("version", "0.0.0")
        check_updates = Settings.Get("announcements.check_for_updates", True)

        # Prune `update-X.Y.Z` dismissals at or below the running version
        # before we read the dismissed set. They can never match a future
        # announcement id (each release ships a new tag-stamped id), so
        # leaving them in just bloats settings.json on every release.
        raw_dismissed = list(Settings.Get("announcements.dismissed_ids", []))
        pruned, changed = _prune_stale_update_dismissals(raw_dismissed, current_version)
        if changed:
            await Settings.Set("announcements.dismissed_ids", pruned)
            logger.debug(
                "[Announcements] pruned {} stale update dismissal(s)",
                len(raw_dismissed) - len(pruned),
            )
        dismissed = set(pruned)

        items: list = []
        async with httpx.AsyncClient(timeout=FETCH_TIMEOUT_SEC) as client:
            try:
                r = await client.get(ANNOUNCEMENTS_URL, follow_redirects=True)
                if r.status_code == 200:
                    raw = r.json()
                    if isinstance(raw, list):
                        items.extend(x for x in raw if isinstance(x, dict))
                elif r.status_code != 404:
                    logger.debug("[Announcements] JSON fetch HTTP {}", r.status_code)
            except Exception as e:
                logger.debug("[Announcements] JSON fetch failed: {}", e)

            if check_updates:
                try:
                    r = await client.get(
                        latest_release_url(),
                        follow_redirects=True,
                        headers={"Accept": "application/vnd.github+json"},
                    )
                    if r.status_code == 200:
                        rel = r.json()
                        # One fetch feeds both: the toast below and the
                        # Settings row that downloads and installs it.
                        from server.updater import Updater
                        await Updater.note_release(rel)
                        tag = (rel.get("tag_name") or "").strip()
                        url = rel.get("html_url") or ""
                        if tag and _release_key(tag) > _release_key(current_version):
                            items.append({
                                "id": f"update-{tag}",
                                "title": f"Update available: {tag}",
                                "body": "A new version of PRSH is ready to download.",
                                "severity": "info",
                                "link_url": url,
                                "link_text": "What’s new",
                                # The toast's button opens Settings → Updates,
                                # where the download and the restart are two
                                # separate presses the producer times.
                                "action": "update",
                            })
                    elif r.status_code != 404:
                        logger.debug("[Announcements] release fetch HTTP {}", r.status_code)
                except Exception as e:
                    logger.debug("[Announcements] release fetch failed: {}", e)

        active: list = []
        for it in items:
            aid = it.get("id")
            if not aid or aid in dismissed:
                continue
            if not _not_expired(it.get("expires_at")):
                continue
            if not _version_in_range(
                current_version, it.get("min_version"), it.get("max_version")
            ):
                continue
            active.append(it)

        cls._active = active
        await socketio.emit("v1.announcements.set", {"items": active})
        logger.debug("[Announcements] broadcast {} item(s)", len(active))

    @classmethod
    async def DismissAll(cls):
        """Permanently dismiss every currently-active announcement."""
        dismissed = list(Settings.Get("announcements.dismissed_ids", []))
        active_ids = [it.get("id") for it in cls._active if it.get("id")]
        added = False
        for aid in active_ids:
            if aid not in dismissed:
                dismissed.append(aid)
                added = True
        if added:
            await Settings.Set("announcements.dismissed_ids", dismissed)
        cls._active = []
        await socketio.emit("v1.announcements.set", {"items": []})
        return len(active_ids)

    @classmethod
    def GetActive(cls) -> list:
        return list(cls._active)
