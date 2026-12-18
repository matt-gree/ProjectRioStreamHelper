"""Settings.Load migrations.

These run on real upgrades, so a regression silently resets users' config.
Each test writes a legacy settings.json into the isolated temp path and loads it.
"""
import orjson

from server.settings import Settings

# Every overlay migration bumps this, so tests assert "fully migrated" rather
# than pinning the number a given migration happened to land on.
CURRENT_OVERLAY_SCHEMA = Settings.settings["overlays"]["schema_version"]


def _write_settings(path, data):
    (path / "settings.json").write_bytes(orjson.dumps(data))


async def test_legacy_lan_host_migrates_to_allow_lan(isolate_user_data):
    _write_settings(isolate_user_data, {"server": {"host": "0.0.0.0", "port": 5260}})
    await Settings.Load()
    # Non-loopback host preserved LAN access via the new flag...
    assert Settings.settings["server"]["allow_lan"] is True
    # ...and the legacy key is dropped.
    assert "host" not in Settings.settings["server"]


async def test_legacy_loopback_host_does_not_enable_lan(isolate_user_data):
    _write_settings(isolate_user_data, {"server": {"host": "127.0.0.1"}})
    await Settings.Load()
    assert Settings.settings["server"]["allow_lan"] is False
    assert "host" not in Settings.settings["server"]


async def test_no_host_key_leaves_allow_lan_default(isolate_user_data):
    _write_settings(isolate_user_data, {"server": {"port": 5300}})
    await Settings.Load()
    assert Settings.settings["server"]["allow_lan"] is False
    assert Settings.settings["server"]["port"] == 5300


"""The font border's colour: 90% opacity was never a decision.

Changing the shipped default reaches new installs only — `_deep_merge` persists
the whole settings dict, so every existing install has the old value stored and
would keep drawing it. These pin the half that actually reaches an upgrade.
"""


async def test_legacy_stroke_opacity_is_adopted_forward(isolate_user_data):
    _write_settings(isolate_user_data, {
        "overlays": {"global": {"textStrokeColor": "rgba(0, 0, 0, 0.9)"}},
    })
    await Settings.Load()
    assert Settings.settings["overlays"]["global"]["textStrokeColor"] == "rgba(0, 0, 0, 1)"


async def test_legacy_stroke_opacity_is_adopted_in_every_namespace(isolate_user_data):
    """A per-element pin is SEEDED FROM THE GLOBAL, so it holds the old default
    for the same reason — and left behind it would be the one place still
    drawing 90% after the bump. Per-board pins nest one level deeper again."""
    _write_settings(isolate_user_data, {
        "overlays": {
            "global": {"textStrokeColor": "rgba(0, 0, 0, 0.9)"},
            "eventheader": {"textStrokeColor": "rgba(0, 0, 0, 0.9)"},
            "scoreboard": {"2": {"textStrokeColor": "rgba(0, 0, 0, 0.9)"}},
        },
    })
    await Settings.Load()
    overlays = Settings.settings["overlays"]
    assert overlays["global"]["textStrokeColor"] == "rgba(0, 0, 0, 1)"
    assert overlays["eventheader"]["textStrokeColor"] == "rgba(0, 0, 0, 1)"
    assert overlays["scoreboard"]["2"]["textStrokeColor"] == "rgba(0, 0, 0, 1)"


async def test_a_chosen_stroke_colour_is_left_alone(isolate_user_data):
    """EXACT MATCH ONLY. The bump adopts the old default forward; it is not a
    licence to normalise every outline colour a producer has set."""
    _write_settings(isolate_user_data, {
        "overlays": {"global": {"textStrokeColor": "rgba(255, 0, 0, 0.5)"}},
    })
    await Settings.Load()
    assert Settings.settings["overlays"]["global"]["textStrokeColor"] == "rgba(255, 0, 0, 0.5)"


async def test_a_fresh_install_ships_an_opaque_outline(isolate_user_data):
    await Settings.Load()
    assert Settings.settings["overlays"]["global"]["textStrokeColor"] == "rgba(0, 0, 0, 1)"


async def test_overlay_schema_v1_strips_promoted_globals(isolate_user_data):
    _write_settings(isolate_user_data, {
        "overlays": {
            "schema_version": 1,
            "scoreboard": {"showElo": False, "accentColor": "#abcdef"},
        },
    })
    await Settings.Load()
    overlays = Settings.settings["overlays"]
    # accentColor is now a global — its stale per-layout copy is removed...
    assert "accentColor" not in overlays["scoreboard"]
    # ...while the genuinely layout-specific key survives. An explicit False is
    # not the seeded value v3 clears, so it rides through both migrations.
    assert overlays["scoreboard"]["showElo"] is False
    assert overlays["schema_version"] == CURRENT_OVERLAY_SCHEMA


"""
v3 flipped ELO's default to off. A settings file written before that carries the
SEEDED `showElo: true`, so leaving it would mean the new default never reaches
anyone who had already run the app — the migration clears the key so the default
applies. Only the un-scoped leaf: nothing seeds a per-board pin, so one is
always a producer's own choice.
"""


async def test_overlay_schema_v3_clears_the_seeded_elo_true(isolate_user_data):
    _write_settings(isolate_user_data, {
        "overlays": {"schema_version": 2, "scoreboard": {"showElo": True}},
    })
    await Settings.Load()
    overlays = Settings.settings["overlays"]
    assert overlays["schema_version"] == CURRENT_OVERLAY_SCHEMA
    assert "showElo" not in overlays["scoreboard"]


async def test_overlay_schema_v3_keeps_a_per_board_elo_pin(isolate_user_data):
    _write_settings(isolate_user_data, {
        "overlays": {
            "schema_version": 2,
            "scoreboard": {"showElo": True, "2": {"showElo": True}},
        },
    })
    await Settings.Load()
    sb = Settings.settings["overlays"]["scoreboard"]
    assert "showElo" not in sb            # seeded leaf cleared
    assert sb["2"]["showElo"] is True     # deliberate pin kept


async def test_overlay_schema_v3_is_left_untouched(isolate_user_data):
    _write_settings(isolate_user_data, {
        "overlays": {"schema_version": 3, "scoreboard": {"showElo": True}},
    })
    await Settings.Load()
    # Later migrations still run (the version moves on), but v3's own clearing
    # does not: already migrated, so a `true` here is a producer turning it
    # back ON.
    assert Settings.settings["overlays"]["schema_version"] == CURRENT_OVERLAY_SCHEMA
    assert Settings.settings["overlays"]["scoreboard"]["showElo"] is True


"""
v4 promoted the controller-port palette to a global. It was read per layout by
five mounts but had a UI on exactly one — the Character Spotlight — so its copy
is the one that wins; any other namespace's is carried up only if nothing has
claimed that port yet. Every per-layout copy goes, because two places storing
one palette is how they drift back apart.
"""


async def test_overlay_schema_v4_promotes_the_port_palette(isolate_user_data):
    _write_settings(isolate_user_data, {
        "overlays": {
            "schema_version": 3,
            "postgamecallout": {"port0Color": "#111111", "port1Color": "#222222"},
            "scorecard": {"port1Color": "#999999", "port2Color": "#333333", "mainMode": "full"},
        },
    })
    await Settings.Load()
    overlays = Settings.settings["overlays"]
    assert overlays["schema_version"] == CURRENT_OVERLAY_SCHEMA
    # The spotlight's copies win; the scorecard's port 3 fills a port nobody
    # else claimed; its port 2 loses to the spotlight rather than overwriting.
    assert overlays["global"]["port0Color"] == "#111111"
    assert overlays["global"]["port1Color"] == "#222222"
    assert overlays["global"]["port2Color"] == "#333333"
    assert overlays["global"]["port3Color"] is None
    # ...and nothing per-layout is left to drift, while the scorecard's own
    # settings ride through untouched.
    assert overlays["postgamecallout"] == {}
    assert "port1Color" not in overlays["scorecard"]
    assert overlays["scorecard"]["mainMode"] == "full"


async def test_overlay_schema_v4_leaves_an_unset_palette_inheriting(isolate_user_data):
    """No stored port colours = nothing to promote. The four globals stay None,
    which is INHERIT (the design package's palette, then the app's own) — a
    migration that wrote literal hexes here would pin the old defaults over
    every package a producer installs later."""
    _write_settings(isolate_user_data, {"overlays": {"schema_version": 3}})
    await Settings.Load()
    glob = Settings.settings["overlays"]["global"]
    assert [glob[f"port{i}Color"] for i in range(4)] == [None] * 4


# --- Pool + playback migration (schema v2) ---
# See ~/.claude/plans/pool-playback-unification.md. Runs after the v1
# kind/gameId/pool binding migration, collapsing it into pool (filters/scope/
# pinned/excluded) + playback (mode/gameId/interval/current_index).

async def test_v1_single_binding_migrates_to_playback_single(isolate_user_data):
    _write_settings(isolate_user_data, {
        "scoreboards": {
            "active": [1],
            "binding": {"1": {"kind": "single", "gameId": "G1", "pool": "both", "stats_tag": "Ranked"}},
        },
    })
    await Settings.Load()
    b = Settings.settings["scoreboards"]["binding"]["1"]
    assert b["playback"] == {
        "mode": "single", "gameId": "G1", "interval": 30, "current_index": 0, "interrupt": None,
    }
    assert b["pool"] == {"filters": [], "scope": "both", "pinned": [], "excluded": [], "pinned_cache": {}, "refresh_interval": 60}
    assert b["stats_tag"] == "Ranked"
    assert Settings.settings["scoreboards"]["binding_schema"] == 2


async def test_v1_set_binding_preserves_curated_list_as_pinned(isolate_user_data):
    """The old model was hand-curation: whatever the user had selected must
    survive as `pinned`, not be silently reinterpreted as a live filter — the
    old auto-poll's additive-only semantics don't carry over as continuous
    add/remove membership (see refresh_interval == 0 below)."""
    _write_settings(isolate_user_data, {
        "scoreboards": {
            "active": [2],
            "binding": {"2": {"kind": "set", "gameId": None, "pool": "completed", "stats_tag": None}},
            "rotation": {
                "2": {
                    "enabled": True,
                    "interval": 45,
                    "current_index": 1,
                    "game_ids": [101, 102, 103],
                    "cached_games": [
                        {"game_id": 101, "away_user": "A", "home_user": "B"},
                        {"game_id": 102, "away_user": "C", "home_user": "D"},
                    ],
                    "filters": {"tag": ["Ranked"], "username": ["A"]},
                    "source_pool": "completed",
                    "poll_interval": 60,
                },
            },
        },
    })
    await Settings.Load()
    b = Settings.settings["scoreboards"]["binding"]["2"]
    assert b["playback"]["mode"] == "rotate"
    assert b["playback"]["interval"] == 45
    assert b["playback"]["current_index"] == 1
    # The legacy rotation was actively cycling (rotation.2.enabled == True) —
    # that must survive migration so the board resumes on next launch instead
    # of landing silently paused.
    assert b["playback"]["running"] is True
    assert b["pool"]["pinned"] == [101, 102, 103]
    assert b["pool"]["scope"] == "completed"
    assert b["pool"]["excluded"] == []
    # Static by default — a semantics change (additive-only -> add+remove)
    # should never silently alter what's on-screen for an existing rotation.
    assert b["pool"]["refresh_interval"] == 0
    # Old filters carried over as an inert chip, ready for the user to
    # re-enable continuous membership explicitly post-upgrade.
    assert b["pool"]["filters"] == [{"id": 1, "tag": ["Ranked"], "username": ["A"], "vs_username": [], "limit_games": None}]
    # Cached completed-game dicts resolve pinned display without a live lookup.
    assert b["pool"]["pinned_cache"]["101"]["away_user"] == "A"
    assert b["pool"]["pinned_cache"]["102"]["home_user"] == "D"


async def test_v1_set_binding_not_running_migrates_with_running_false(isolate_user_data):
    """A legacy rotation that was stopped (not enabled) must migrate to
    playback.running == False, not just happen to default there."""
    _write_settings(isolate_user_data, {
        "scoreboards": {
            "active": [4],
            "binding": {"4": {"kind": "set", "gameId": None, "pool": "both", "stats_tag": None}},
            "rotation": {
                "4": {
                    "enabled": False,
                    "interval": 30,
                    "current_index": 0,
                    "game_ids": [201],
                    "filters": {},
                },
            },
        },
    })
    await Settings.Load()
    b = Settings.settings["scoreboards"]["binding"]["4"]
    assert b["playback"]["mode"] == "rotate"
    assert b["playback"]["running"] is False


async def test_v1_set_binding_no_filters_migrates_with_empty_filter_list(isolate_user_data):
    _write_settings(isolate_user_data, {
        "scoreboards": {
            "active": [3],
            "binding": {"3": {"kind": "set", "gameId": None, "pool": "both"}},
            "rotation": {"3": {"enabled": True, "game_ids": [5], "filters": {}}},
        },
    })
    await Settings.Load()
    b = Settings.settings["scoreboards"]["binding"]["3"]
    assert b["pool"]["filters"] == []
    assert b["pool"]["pinned"] == [5]


async def test_pool_playback_migration_is_idempotent(isolate_user_data):
    _write_settings(isolate_user_data, {
        "scoreboards": {
            "active": [1],
            "binding": {"1": {"kind": "single", "gameId": "G1", "pool": "both"}},
        },
    })
    await Settings.Load()
    first = Settings.settings["scoreboards"]["binding"]["1"]
    await Settings.Load()
    second = Settings.settings["scoreboards"]["binding"]["1"]
    assert first == second
    assert Settings.settings["scoreboards"]["binding_schema"] == 2


async def test_fresh_install_gets_v2_shaped_default_binding(isolate_user_data):
    """No settings.json at all — Load() still produces a v2-shaped binding
    for the default board 1 (v1 migration creates it from scratch, v2 runs
    on that same in-memory dict in the same Load() call)."""
    await Settings.Load()
    b = Settings.settings["scoreboards"]["binding"]["1"]
    assert b["playback"]["mode"] == "single"
    assert b["pool"]["filters"] == []
    assert Settings.settings["scoreboards"]["binding_schema"] == 2


# ── Event Header: seven switches → two ordered field lists ──
#
# Each band was a fixed run of fields with a boolean apiece, and the ORDER lived
# in the overlay's render call — so a producer could hide the location and never
# put the dates first. A band is a list now, and this migration is what carries
# an existing install onto it without losing a switch anyone had set.


def _eh(band):
    return [e["id"] for e in Settings.settings["overlays"]["eventheader"]["bands"][band]]


async def test_a_fresh_install_gets_both_bands_in_their_default_order(isolate_user_data):
    await Settings.Load()
    assert _eh("header") == ["competition", "location", "dates"]
    assert _eh("footer") == ["message", "event", "phase", "round", "twitter", "youtube"]
    # Every field starts ON, socials included — which is safe rather than
    # intrusive, because a field with no source draws only its own text and a
    # band drops what resolves to nothing. An unfilled handle is absent from the
    # broadcast until someone types one.
    assert all(e["on"] for band in Settings.settings["overlays"]["eventheader"]["bands"].values()
               for e in band)
    for fid in ("twitter", "youtube"):
        entry = [e for band in Settings.settings["overlays"]["eventheader"]["bands"].values()
                 for e in band if e["id"] == fid][0]
        assert entry["text"] == ""


async def test_legacy_switches_become_each_field_s_own_eye(isolate_user_data):
    _write_settings(isolate_user_data, {
        "overlays": {"eventheader": {
            "showDates": False, "showPhase": False, "bandWidth": 1400,
        }},
    })
    await Settings.Load()
    eh = Settings.settings["overlays"]["eventheader"]
    off = {e["id"] for band in eh["bands"].values() for e in band if not e["on"]}
    assert off == {"dates", "phase"}
    # The switches are gone — a second home for "is this field drawn" is what
    # the list replaces, not something it sits beside.
    assert "showDates" not in eh and "showPhase" not in eh
    # A real setting is untouched: the BANDS stay settings, their fields don't.
    assert eh["bandWidth"] == 1400


async def test_the_banner_line_becomes_the_message_field_s_own_text(isolate_user_data):
    _write_settings(isolate_user_data, {
        "overlays": {"eventheader": {"message": "Finals at 7"}},
    })
    await Settings.Load()
    eh = Settings.settings["overlays"]["eventheader"]
    assert [e for band in eh["bands"].values() for e in band
            if e["id"] == "message"][0]["text"] == "Finals at 7"
    assert "message" not in eh


async def test_an_arrangement_survives_a_later_boot(isolate_user_data):
    """The producer's order is theirs. Only its SHAPE is normalised — a heal
    that re-sorted the band would undo the whole point of it being a list."""
    _write_settings(isolate_user_data, {
        "overlays": {"eventheader": {"bands": {
            "header": [{"id": "dates"}, {"id": "competition", "on": False, "text": "SLICE"}],
            "footer": [{"id": "round"}],
        }}},
    })
    await Settings.Load()
    eh = Settings.settings["overlays"]["eventheader"]
    # Stored ids keep their places; the fields neither band listed are appended
    # to their defaults, because a field in no band is a field with no way back.
    assert _eh("header") == ["dates", "competition", "location"]
    assert _eh("footer") == ["round", "message", "event", "phase", "twitter", "youtube"]
    assert eh["bands"]["header"][1] == {"id": "competition", "on": False, "text": "SLICE"}


async def test_a_field_added_by_a_release_lands_without_disturbing_the_order(isolate_user_data):
    """The heal is not only for a hand-edited file — it is how a RELEASE ships a
    new field. The socials pair was added to EVENTHEADER_FIELDS and nothing else
    had to happen: an install whose bands predate them keeps its arrangement and
    finds them appended to their default band."""
    _write_settings(isolate_user_data, {
        "overlays": {"eventheader": {"bands": {
            "header": [{"id": "dates"}, {"id": "competition"}, {"id": "location"}],
            "footer": [{"id": "round"}, {"id": "message"}, {"id": "event"}, {"id": "phase"}],
        }}},
    })
    await Settings.Load()
    assert _eh("header") == ["dates", "competition", "location"]        # untouched
    assert _eh("footer") == ["round", "message", "event", "phase", "twitter", "youtube"]


async def test_a_field_the_producer_moved_across_is_not_moved_back(isolate_user_data):
    _write_settings(isolate_user_data, {
        "overlays": {"eventheader": {"bands": {
            "header": [{"id": "competition"}, {"id": "location"}, {"id": "dates"}, {"id": "round"}],
            "footer": [{"id": "message"}, {"id": "event"}, {"id": "phase"}],
        }}},
    })
    await Settings.Load()
    assert _eh("header")[-1] == "round"
    assert "round" not in _eh("footer")


async def test_an_unknown_or_duplicated_id_is_dropped(isolate_user_data):
    """A hand-edited file can name a field that no longer exists, or one twice.
    Either would be a segment the panel can't label or can't tell apart."""
    _write_settings(isolate_user_data, {
        "overlays": {"eventheader": {"bands": {
            "header": [{"id": "competition"}, {"id": "sponsor"}, {"id": "competition"}],
            "footer": [],
        }}},
    })
    await Settings.Load()
    assert _eh("header") == ["competition", "location", "dates"]


# The banner line's ORIGINAL home was tournamentInfo.message — an event fact
# nothing else read. Settings owns the seed; the caller (server.py's lifespan,
# where both stores are in memory) owns the matching State unset, and the return
# value is what tells it the old copy is now redundant. It lands on the message
# FIELD, because Load() has already run by then and a flat key would be a second
# copy nothing reads.

async def test_adopts_the_legacy_banner_line(isolate_user_data):
    await Settings.Load()
    assert await Settings.adopt_eventheader_message("Finals at 7") is True
    assert _message_text() == "Finals at 7"


async def test_a_producers_own_message_wins_but_still_clears_the_old_copy(isolate_user_data):
    """Theirs is the live one, so the state key is what would go stale — the
    caller is told to drop it either way."""
    _write_settings(isolate_user_data, {
        "overlays": {"eventheader": {"message": "Doubles up next"}},
    })
    await Settings.Load()
    assert await Settings.adopt_eventheader_message("Finals at 7") is True
    assert _message_text() == "Doubles up next"


async def test_nothing_to_adopt_leaves_the_setting_unset(isolate_user_data):
    await Settings.Load()
    for legacy in ("", "   ", None):
        assert await Settings.adopt_eventheader_message(legacy) is False
    assert _message_text() == ""


def _message_text():
    bands = Settings.settings["overlays"].get("eventheader", {}).get("bands", {})
    return next((e["text"] for band in bands.values() for e in band
                 if e["id"] == "message"), "")


async def test_legacy_overlays_stats_moves_to_statsbar(isolate_user_data):
    """The Stat Bar's namespace is the producer's authored LOOK, so it moves.

    `overlays.stats` was the wide bar's namespace before the element was renamed
    (`stats` was ambiguous once the 2×2 `statscard` existed). Dropping the key
    instead of moving it would silently reset a producer's accent, card
    background and shadows to defaults — visible on air, and impossible to
    attribute to an upgrade.
    """
    _write_settings(isolate_user_data, {"overlays": {"stats": {
        "accentColor": "#ffffff",
        "cardBg": "rgba(255, 255, 255, 0)",
        "subLine": "gameLine",
    }}})
    await Settings.Load()
    bar = Settings.settings["overlays"]["statsbar"]
    assert bar["accentColor"] == "#ffffff"
    assert bar["cardBg"] == "rgba(255, 255, 255, 0)"
    # …and the legacy namespace is gone, so nothing reads a stale copy.
    assert "stats" not in Settings.settings["overlays"]


async def test_statsbar_settings_win_over_the_legacy_copy(isolate_user_data):
    """Merge-under, never overwrite — which is also what makes it idempotent.

    A file carrying BOTH keys is one that has already been through this once and
    been edited since. The new namespace is the live one, so the legacy copy
    fills only the gaps it leaves.
    """
    _write_settings(isolate_user_data, {"overlays": {
        "stats": {"accentColor": "#old", "subLine": "gameLine"},
        "statsbar": {"accentColor": "#new"},
    }})
    await Settings.Load()
    bar = Settings.settings["overlays"]["statsbar"]
    assert bar["accentColor"] == "#new"
    assert bar["subLine"] == "gameLine"
    assert "stats" not in Settings.settings["overlays"]


async def test_no_legacy_stats_namespace_is_a_no_op(isolate_user_data):
    _write_settings(isolate_user_data, {"overlays": {"statsbar": {"subLine": "off"}}})
    await Settings.Load()
    assert Settings.settings["overlays"]["statsbar"]["subLine"] == "off"
    assert "stats" not in Settings.settings["overlays"]


# ── controller_overlay.display is gone ────────────────────────────────────
#
# gc-overlay's appearance briefly had an app-wide copy under
# `controller_overlay.display`, with per-element three-state pins over it. The
# second layer bought nothing — a pin beats the global, so touching one element
# silently cut it off from the control meant to drive it — so the whole block
# went and `overlays.controller.*` is the only layer.

async def test_the_app_wide_display_block_is_removed(isolate_user_data):
    _write_settings(isolate_user_data, {
        "controller_overlay": {
            "auto_start": True,
            "display": {"labels": True, "keyline": False, "idle_fill_opacity": 0.4},
        },
    })
    await Settings.Load()
    co = Settings.settings["controller_overlay"]
    assert "display" not in co
    # The reader's own settings, which this block sat beside, are untouched.
    assert co["auto_start"] is True


async def test_the_intermediate_boolean_goes_with_it(isolate_user_data):
    _write_settings(isolate_user_data, {
        "controller_overlay": {"display": {"idle_fill": True}},
    })
    await Settings.Load()
    assert "display" not in Settings.settings["controller_overlay"]


async def test_dead_idle_fill_pin_is_dropped(isolate_user_data):
    """`overlays.controller.idleFill` was the select the slider replaced.

    Nothing reads it, and a dead key in a namespace the producer can see is one
    they will eventually try to use.
    """
    _write_settings(isolate_user_data, {
        "overlays": {"controller": {"idleFill": "shown", "labels": "hidden"}},
    })
    await Settings.Load()
    pins = Settings.settings["overlays"]["controller"]
    assert "idleFill" not in pins
    # Its neighbour is migrated in the same pass, not left as a string.
    assert pins["labels"] is False


async def test_out_of_range_opacity_pin_is_clamped(isolate_user_data):
    """A percentage typed into what used to be a 0..1 number field.

    Clamped, not reinterpreted: the mount already clamps, so storing what is
    actually drawn is the reading that changes nothing on air.
    """
    _write_settings(isolate_user_data, {
        "overlays": {"controller": {"idleFillOpacity": 10}},
    })
    await Settings.Load()
    assert Settings.settings["overlays"]["controller"]["idleFillOpacity"] == 1.0


async def test_in_range_opacity_pin_is_left_alone(isolate_user_data):
    _write_settings(isolate_user_data, {
        "overlays": {"controller": {"idleFillOpacity": 0.35}},
    })
    await Settings.Load()
    assert Settings.settings["overlays"]["controller"]["idleFillOpacity"] == 0.35


async def test_an_unpinned_controller_stays_unpinned(isolate_user_data):
    """No pin is the state the global depends on, so it must survive Load.

    A migration that wrote a number here would pin every element at boot and the
    Connections slider would stop reaching anything.
    """
    _write_settings(isolate_user_data, {"overlays": {"controller": {}}})
    await Settings.Load()
    assert "idleFillOpacity" not in Settings.settings["overlays"]["controller"]


async def test_three_state_strings_become_booleans(isolate_user_data):
    """'shown'/'hidden' were selects while an app-wide layer existed to inherit.

    Every one of those strings is truthy, so leaving them would be silent AND
    backwards: a producer who had switched the letters off would find them back
    on, with the switch reading On.
    """
    _write_settings(isolate_user_data, {
        "overlays": {"controller": {"labels": "hidden", "keyline": "shown"}},
    })
    await Settings.Load()
    pins = Settings.settings["overlays"]["controller"]
    assert pins["labels"] is False
    assert pins["keyline"] is True


async def test_inherit_becomes_no_pin_at_all(isolate_user_data):
    """'inherit' pointed at a layer that no longer exists, so it must not
    survive as a value — the key goes and the registry default applies."""
    _write_settings(isolate_user_data, {
        "overlays": {"controller": {"labels": "inherit"}},
    })
    await Settings.Load()
    assert "labels" not in Settings.settings["overlays"]["controller"]


async def test_real_booleans_are_left_alone(isolate_user_data):
    _write_settings(isolate_user_data, {
        "overlays": {"controller": {"labels": False, "keyline": True}},
    })
    await Settings.Load()
    pins = Settings.settings["overlays"]["controller"]
    assert pins["labels"] is False
    assert pins["keyline"] is True


"""
v5 split `fontFamily` into three TYPE ROLES — displayFont / bodyFont / monoFont.

The old key named one face for the whole broadcast but reached only the four
DOM-rendered elements: every theme SVG paints from the token layer's three roles
and `clearDesignSettings` stripped the app font outright, so a producer who set
it watched four elements change typeface and fourteen ignore them.

A STORED VALUE GOES ONTO ALL THREE. Whatever it was, it is what those elements
were already drawing in, so spreading it is the only reading under which nothing
on air moves on upgrade. The producer can then pull the roles apart, which is
the point. The seeded default is NOT carried up — it is the absence of a choice,
and treating it as one would pin Inter over the token layer's Rajdhani and Chivo
Mono for everyone who never opened the Design tab.
"""


async def test_overlay_schema_v5_spreads_a_chosen_font_across_the_roles(isolate_user_data):
    _write_settings(isolate_user_data, {
        "overlays": {"schema_version": 4, "global": {"fontFamily": "Bebas Neue"}},
    })
    await Settings.Load()
    glob = Settings.settings["overlays"]["global"]
    assert "fontFamily" not in glob
    assert glob["displayFont"] == "Bebas Neue"
    assert glob["bodyFont"] == "Bebas Neue"
    assert glob["monoFont"] == "Bebas Neue"


async def test_overlay_schema_v5_leaves_the_seeded_default_alone(isolate_user_data):
    """`Inter` is what the old key shipped as, so it is not a choice.

    Carrying it up would pin the body face over the display and numeral roles
    for every install that never touched the Design tab — i.e. it would use the
    migration to change what the default package looks like.
    """
    _write_settings(isolate_user_data, {
        "overlays": {"schema_version": 4, "global": {"fontFamily": "Inter"}},
    })
    await Settings.Load()
    glob = Settings.settings["overlays"]["global"]
    assert "fontFamily" not in glob
    assert glob["displayFont"] == "Rajdhani"
    assert glob["monoFont"] == "Chivo Mono"


async def test_overlay_schema_v5_migrates_a_per_element_pin(isolate_user_data):
    """A pin nests one or two levels deep; the scorecard's nests per BOARD."""
    _write_settings(isolate_user_data, {
        "overlays": {
            "schema_version": 4,
            "eventheader": {"fontFamily": "Oswald"},
            "scorecard": {"2": {"fontFamily": "Lalezar"}},
        },
    })
    await Settings.Load()
    overlays = Settings.settings["overlays"]
    assert overlays["eventheader"]["displayFont"] == "Oswald"
    assert "fontFamily" not in overlays["eventheader"]
    assert overlays["scorecard"]["2"]["monoFont"] == "Lalezar"
    assert "fontFamily" not in overlays["scorecard"]["2"]


async def test_overlay_schema_v5_keeps_a_role_the_file_already_named(isolate_user_data):
    """A hand-written role outranks the key being split.

    After `_deep_merge` the three seeded faces are on `global` whether or not
    the file named them, so the migration reads the PRE-MERGE file to tell a
    producer's own `displayFont` from the shipped one. Without that it would
    either do nothing (every role looks "already set") or overwrite a real
    choice — and both failures are invisible until someone reopens the tab.
    """
    _write_settings(isolate_user_data, {
        "overlays": {
            "schema_version": 4,
            "global": {"fontFamily": "Bebas Neue", "monoFont": "Roboto Mono"},
        },
    })
    await Settings.Load()
    glob = Settings.settings["overlays"]["global"]
    assert glob["displayFont"] == "Bebas Neue"
    assert glob["bodyFont"] == "Bebas Neue"
    assert glob["monoFont"] == "Roboto Mono"


"""Retired settings.

`_deep_merge` keeps every key the file had, so a setting the app stopped
reading stays in settings.json forever unless Load drops it.
"""


async def test_retired_settings_are_dropped_on_load(isolate_user_data):
    _write_settings(isolate_user_data, {
        "general": {"disable_export": False, "profanity_filter": True},
        "hotkeys": {"swap_teams": None},
        "challonge": {"api_key": "x"},
        "ongoing_games": {"auto_poll": True},
        "overlays": {
            "scene": {"team1ShowYouTube": True},
            "global": {"textShadowX": 2, "accentColor": "#fff"},
            "scorecard": {"showBases": True, "1": {"showBases": False, "showStadium": True}},
        },
    })
    await Settings.Load()
    s = Settings.settings
    assert s["general"] == {"disable_export": False}
    for gone in ("hotkeys", "challonge", "ongoing_games"):
        assert gone not in s
    assert "scene" not in s["overlays"]
    assert "textShadowX" not in s["overlays"]["global"]
    assert s["overlays"]["global"]["accentColor"] == "#fff"
    assert "showBases" not in s["overlays"]["scorecard"]
    # the per-board pin goes too, and the board's other settings stay
    assert s["overlays"]["scorecard"]["1"] == {"showStadium": True}
    on_disk = orjson.loads((isolate_user_data / "settings.json").read_bytes())
    assert "hotkeys" not in on_disk


async def test_legacy_board_config_goes_once_migrated(isolate_user_data):
    _write_settings(isolate_user_data, {"scoreboards": {
        "active": [1],
        "sources": {"1": {"type": "live_game", "api_game_id": 7}},
        "rotation": {"1": {"interval": 30}},
    }})
    await Settings.Load()
    boards = Settings.settings["scoreboards"]
    # migrated from the legacy config first...
    assert boards["binding"]["1"]["playback"]["gameId"] == 7
    # ...then the legacy config is gone
    assert "sources" not in boards and "rotation" not in boards


async def test_a_fresh_install_writes_no_retired_defaults(isolate_user_data):
    await Settings.Load()
    s = Settings.settings
    assert "hotkeys" not in s
    assert "sources" not in s["scoreboards"]


async def test_the_old_gc_overlay_port_is_kept_as_a_record(isolate_user_data):
    # No longer a setting (gc-overlay is behind /gc/), but the port every
    # pre-proxy Controller source in OBS names — so the console can find them.
    _write_settings(isolate_user_data, {"controller_overlay": {"port": 8070, "auto_start": True}})
    await Settings.Load()
    assert Settings.settings["controller_overlay"] == {"legacy_port": 8070, "auto_start": True}


async def test_an_install_that_removed_board_1_gets_it_back(isolate_user_data):
    """Board 1 was removable before the guard; such an install is healed on load
    rather than left with every `?scoreboard=`-less source and the HUD on nothing."""
    _write_settings(isolate_user_data, {"scoreboards": {
        "active": [2, 3],
        "binding": {"2": {"playback": {"mode": "rotate"}}},
        "binding_schema": 2,
    }})
    await Settings.Load()
    sb = Settings.settings["scoreboards"]
    assert sb["active"] == [1, 2, 3]
    assert sb["binding"]["1"]["playback"]["mode"] == "single"
    assert sb["binding"]["2"]["playback"]["mode"] == "rotate"


async def test_look_groups_carry_their_schema_so_a_later_release_can_migrate_them(isolate_user_data):
    """Look groups shipped provisional in 2.1. An install's settings must say
    which shape they are in, and keep its groups and filed looks through a load,
    so the migration that reshapes them has something to gate on."""
    from server.settings_migrations import LOOK_GROUPS_SCHEMA

    _write_settings(isolate_user_data, {
        "production": {"look_groups": {"g1": {"name": "Season 4", "collection": "NNL"}}},
        "overlays": {"statsbar": {"looks": {"lk1": {"name": "Tight", "values": {}, "group": "g1"}}}},
    })
    await Settings.Load()
    production = Settings.settings["production"]
    assert production["look_groups_schema"] == LOOK_GROUPS_SCHEMA == 1
    assert production["look_groups"]["g1"] == {"name": "Season 4", "collection": "NNL"}
    assert Settings.settings["overlays"]["statsbar"]["looks"]["lk1"]["group"] == "g1"
