/*
 * PER-SIDE CONTAINERS — one definition, two sources (`?team=1|2`), the shape
 * the paired elements (Roster, Stat Bar, Player Name …) already have.
 *
 *   container_defs.{id}.perSide  run as two INSTANCES, side 1 and side 2
 *   container_defs.{id}.mirror   side 2's positions mirror side 1's (default on)
 *
 * Each instance has its own feed and reason, keyed `{id}~{T}` —
 * `production.feed.container.{id}~2` — so each side shows, holds and hands back
 * on its own, and the server runs every rule once per side with "this
 * container's side" meaning that instance's (server/automations.py,
 * `container_instances`). A single-sided container keeps its plain id, which is
 * why nothing that existed before had to move.
 *
 * One roster and one size for both sides. What each side's members LOOK like
 * and where they SIT is per side: side 1's live where a single-sided
 * container's do (`looks`, `offsets`), side 2's under `side2` (`side2.looks`,
 * `side2.offsets`). While the container MIRRORS (the default) side 2 has no
 * positions of its own — it draws side 1's flipped (left ↔ right, the
 * horizontal nudge negated), because a pair usually frames a scoreboard from
 * opposite edges; turning mirroring off seeds `side2.offsets` with exactly
 * that, so nothing moves until the producer moves it.
 *
 * Pure and dependency-free, like side-styles.js, so the console imports this
 * rather than restating the key format. The Python half is in
 * server/automations.py; the two are pinned by tests/overlay/container-sides.test.js
 * and tests/unit/test_automations.py.
 */

export const SIDE_SEP = '~';

export const isPerSide = (def) => !!def && typeof def === 'object' && !!def.perSide;

const sideOf = (team) => (Number(team) === 2 ? 2 : 1);

// The feed id one source of a container reads: its plain id, or `{id}~{side}`.
export const feedIdOf = (id, def, team) => (isPerSide(def) ? `${id}${SIDE_SEP}${sideOf(team)}` : id);

// Every feed id a container has — one, or one per side.
export const feedIdsOf = (id, def) => (isPerSide(def) ? [`${id}${SIDE_SEP}1`, `${id}${SIDE_SEP}2`] : [id]);

// `{ id, team }` from a feed id; team is null for a single-sided container.
// A container id is a slug and never carries the separator.
export function parseFeedId(fid) {
    const s = String(fid ?? '');
    const i = s.lastIndexOf(SIDE_SEP);
    if (i > 0) {
        const t = s.slice(i + 1);
        if (t === '1' || t === '2') return { id: s.slice(0, i), team: Number(t) };
    }
    return { id: s || null, team: null };
}

export const mirrorsSide2 = (def) => isPerSide(def) && def.mirror !== false;

const FLIP = { left: 'right', right: 'left' };

// One offset, mirrored left ↔ right.
export function mirrorOffset(offset) {
    if (!offset || typeof offset !== 'object') return offset;
    const anchor = String(offset.anchor || 'center').split('-').map(p => FLIP[p] || p).join('-');
    return { ...offset, anchor, x: -(Number(offset.x) || 0) };
}

const isSide2 = (def, team) => isPerSide(def) && sideOf(team) === 2;
const bag = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});

/*
 * The offsets one side draws with: side 1's as authored; side 2's mirrored
 * when the container mirrors, else its own — a member side 2 has never been
 * placed for falls back to side 1's as authored. An absent offset is centred
 * on both sides — mirroring the centre is the centre.
 */
export function offsetsForSide(def, team) {
    const offsets = def?.offsets || null;
    if (!isSide2(def, team)) return offsets;
    if (mirrorsSide2(def)) {
        return offsets && Object.fromEntries(Object.entries(offsets).map(([m, o]) => [m, mirrorOffset(o)]));
    }
    return { ...bag(offsets), ...bag(def.side2?.offsets) };
}

// The look each member wears on one side — `{ member: lookId }`, absent = Main.
export const looksForSide = (def, team) => bag(isSide2(def, team) ? def.side2?.looks : def?.looks);

// Every look worn on a definition, both sides: `[{ member, look, team }]`
// (team null on a single-sided container).
export function wornLooks(def) {
    const out = Object.entries(bag(def?.looks)).map(([member, look]) => ({ member, look, team: isPerSide(def) ? 1 : null }));
    if (isPerSide(def)) {
        for (const [member, look] of Object.entries(bag(def.side2?.looks))) out.push({ member, look, team: 2 });
    }
    return out;
}
