"""An Address Book edit reaches every fixture and board that named that person.

Two gaps, both found with a live-match scenario:

* A fixture side stores the Rio ID it was picked with. Correcting that Rio ID in
  the book re-ran the projector, which read the fixture's COPY first — so the
  board, the Upcoming Schedule and the Match desk all kept the old name.
* A board with no match bound takes its tag, prefix and socials from the feed's
  per-frame resurface, so an edit reached it on the next frame — never, on a
  finished or paused game.
"""
import pytest

from server.api.v1.match import bind_board
from server.match import Match, default_match
from server.participants import Participants
from server.state import State
from server.utils.deep_dict import deep_get


async def _person(rio: str, tag: str = "", prefix: str = "") -> str:
    row = await Participants.Create({
        "identities": {"rioName": rio},
        "display": {"tag": tag, "prefix": prefix},
    })
    return row["id"]


async def _linked_match(pid: str, rio: str) -> int:
    m = Match.next_id()
    match = default_match()
    match["player"]["1"].update({"participantId": pid, "rioName": rio})
    await State.Set(f"match.{m}", match)
    return m


@pytest.mark.asyncio
async def test_a_rio_id_fix_reaches_the_fixture_and_its_board():
    pid = await _person("rjb")
    m = await _linked_match(pid, "rjb")
    await bind_board(1, m)
    assert deep_get(State.state, "score.1.player.1.rioName") == "rjb"

    await Participants.Update(pid, {"identities": {"rioName": "RJB"}})

    assert deep_get(State.state, f"match.{m}.player.1.rioName") == "RJB"
    assert deep_get(State.state, "score.1.player.1.rioName") == "RJB"


@pytest.mark.asyncio
async def test_an_unbound_fixture_follows_too():
    # The Upcoming Schedule draws fixtures that are on no board at all.
    pid = await _person("seth")
    m = await _linked_match(pid, "seth")

    await Participants.Update(pid, {"identities": {"rioName": "Seth"}})

    assert deep_get(State.state, f"match.{m}.player.1.rioName") == "Seth"


@pytest.mark.asyncio
async def test_a_typed_name_with_no_person_is_left_alone():
    m = Match.next_id()
    match = default_match()
    match["player"]["1"]["rioName"] = "Walk-in"
    await State.Set(f"match.{m}", match)
    await _person("someone-else")

    await Match.sync_identities()

    assert deep_get(State.state, f"match.{m}.player.1.rioName") == "Walk-in"


@pytest.mark.asyncio
async def test_a_feed_only_board_takes_a_tag_and_prefix_edit_without_a_frame():
    pid = await _person("dyla", tag="Dyla", prefix="OLD")
    await State.SetBatch([
        ("score.2.game_id", "123"),
        ("score.2.player.1.rioName", "dyla"),
        ("score.2.player.1.name", "Dyla"),
        ("score.2.player.1.team", "OLD"),
    ])

    await Participants.Update(pid, {"display": {"tag": "DYLA", "prefix": ""}})

    assert deep_get(State.state, "score.2.player.1.name") == "DYLA"
    # A blank is an answer once the person resolves: the old sponsor goes.
    assert deep_get(State.state, "score.2.player.1.team") == ""
