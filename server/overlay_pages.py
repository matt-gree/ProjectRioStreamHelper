"""Which overlay pages OBS has actually got loaded right now.

A browser source that tries to load while PRSH is not listening gets
Chromium's network error page (`chrome-error://chromewebdata/`), and OBS's
browser source never retries a failed top-level load. So OBS opened before
PRSH, a PRSH restart, or an animated source (which reloads on every show)
cut to while PRSH was down all leave a source blank until someone refreshes it
by hand — and nothing in the page can help, because the page never arrived.

The cure is outside the page: the console asks OBS for PRSH's browser sources
and reloads any that should have a page here but don't (`reloadDeadSources`,
src/context/obs-source-passes.js). This is the "here" half. Every overlay
opens its socket with `auth = {page, obs}` (overlay-base.js); a page running
inside OBS (`window.obsstudio`) is recorded by its path + query until its
socket goes away. Pages in an ordinary browser — the console's own previews —
are not OBS sources and are never recorded, or a preview would vouch for a
dead source with the same URL.

Class-level singleton like the rest of the server; the sid map is the whole
state and dies with the process, which is right — a page is live only while
its socket is.
"""

from __future__ import annotations

# A path a page could plausibly report. Anything else in `auth` is ignored:
# this is a liveness hint, not an input anything trusts.
_MAX_PAGE = 2048


class OverlayPages:
    _pages: dict[str, str] = {}

    @classmethod
    def note_connect(cls, sid: str, auth) -> None:
        if not isinstance(auth, dict) or not auth.get("obs"):
            return
        page = auth.get("page")
        if not isinstance(page, str) or not page.startswith("/layout/") or len(page) > _MAX_PAGE:
            return
        cls._pages[sid] = page

    @classmethod
    def note_disconnect(cls, sid: str) -> None:
        cls._pages.pop(sid, None)

    @classmethod
    def pages(cls) -> list[str]:
        """Every live OBS page, one entry per page (duplicates kept: two sources
        sharing one URL are two pages, and the console counts them)."""
        return list(cls._pages.values())

    @classmethod
    def reset(cls) -> None:
        cls._pages = {}
