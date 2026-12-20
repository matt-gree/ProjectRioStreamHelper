"""Live overlay pages — what the console compares OBS's sources against.

`GET /overlays/pages` answers with every overlay page currently loaded INSIDE
OBS (server/overlay_pages.py) and the port PRSH is serving on, so the console
can reload a PRSH browser source that is sitting on Chromium's error page
because it tried to load while PRSH was down.
"""

from fastapi import APIRouter
from fastapi.responses import ORJSONResponse

from server import socketio
from server.network import Network
from server.overlay_pages import OverlayPages
from server.settings import Settings

router = APIRouter(tags=["overlays"])


# Socket.IO's own lifecycle events. python-socketio passes `auth` as the third
# argument when the handler takes one; returning None accepts the connection
# (the origin guard has already ruled on it by the time we get here).
@socketio.on("connect")
async def _on_connect(sid, environ, auth=None):
    OverlayPages.note_connect(sid, auth)


@socketio.on("disconnect")
async def _on_disconnect(sid, *args):
    OverlayPages.note_disconnect(sid)


@router.get("/overlays/pages", response_class=ORJSONResponse)
async def get_overlay_pages():
    return {
        "port": int(Network.port or Settings.Get("server.port", 5260)),
        "pages": OverlayPages.pages(),
    }
