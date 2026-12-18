import { useCallback, useMemo } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { useSettingsStore, useStateStore } from '../../../context/store';
import { stageOrRun } from '../../../context/staging';
import { useObsStore } from '../../../context/obs';
import { usePersistentState } from '../../../hooks/usePersistentState';
import { containerId, ELEMENTS } from '../elements';
import { dropRules } from './automations';
import { MEMBERS } from '../../../../public/layout/lib/container-members.js';
import {
    feedIdsOf, isPerSide, mirrorOffset, parseFeedId,
} from '../../../../public/layout/lib/container-sides.js';

/*
 * Shared containers — producer-built.
 *
 * A container is ONE OBS browser source that hosts whichever of its MEMBERS the
 * producer feeds it. It is not a file: `settings.production.container_defs.{id}`
 * carries its display name, its native size and its member roster, and one
 * generic shell (`/layout/shared/container.html?container={id}`) renders any of
 * them. The catalog reports a row per definition, so a container the producer
 * built is added from the Add picker like anything else.
 *
 * MEMBERSHIP LIVES ON THE CONTAINER, AND IT IS EXCLUSIVE. It used to be stored
 * per element (`production.containers.{elementId}` → container id) with the
 * element's own layout stem as an implicit default, which meant one relationship
 * had two homes and a default that no UI ever wrote — the shape these drift
 * apart in. The roster IS the target now: an element is fed into the container
 * whose roster names it, and adding it to a second one removes it from the
 * first, because `production.feed.container.{id}` holds exactly one occupant
 * and two containers claiming one element could never both be honoured.
 *
 * The known loss is "the same element in two differently-sized containers per
 * scene". The escape hatch is that one container source sits in as many scenes
 * as the producer likes; if two sizes are genuinely wanted, that is two
 * containers and a re-point.
 */

export const CONTAINER_DEFS_KEY = 'production.container_defs';

/*
 * The Containers tab — the one workbench every container is built on, placed
 * or not (src/routes/containers). Its path, and the browser-local key naming
 * the container it has open, shared by the tab and the source panel that sends
 * a producer there with that container already selected.
 */
export const CONTAINERS_PATH = '/containers';
export const CONTAINER_TAB_KEY = 'prsh.ui.containers.selected';
export function useContainerTabSelection() {
    return usePersistentState(CONTAINER_TAB_KEY, null, v => v === null || typeof v === 'string');
}

// What a container is carrying right now, off its feed key.
export function useCarrying(id) {
    return useStateStore(s => (id ? s?.production?.feed?.container?.[id]?.element ?? null : null));
}

// The scenes holding a source for this container, off the scene mirror.
export function useContainerScenes(id) {
    return useObsStore(useShallow((s) => {
        const out = [];
        for (const [scene, items] of Object.entries(s.sceneItems || {})) {
            if ((items || []).some(it => it?.url && containerOfSource(it.url) === id)) out.push(scene);
        }
        return out;
    }));
}

// The generic shell, told which definition to be. One builder, so the catalog
// row, the Add picker and any preview all name a container the same way.
export const containerUrl = (id, team = null) => `/layout/shared/container.html?container=${encodeURIComponent(id)}`
    + (team ? `&team=${Number(team) === 2 ? 2 : 1}` : '');

/*
 * A source's container id, or null if the source isn't a container.
 *
 * The generic shell's folder AND a `?container=` param: the param alone would
 * make any overlay that happened to carry one a container.
 */
const SHARED_PATH = /\/layout\/shared\//i;
export const containerOfSource = (url) => (SHARED_PATH.test(url || '') ? containerId(url) : null);

/*
 * What a container can hold: whatever the ENGINE can stand up.
 *
 * Not a flag on the element. `containerHostable` was one, and it was a second
 * copy of a fact `container-members.js` already states by having an entry — so
 * the two could disagree, and a test existed to catch it when they did. An
 * element is hostable exactly when there is a mount for it, which is what the
 * registry is; asking the registry removes both the flag and the drift.
 *
 * `fed` elements are members by definition — a container is the only place their
 * content can go — and each has a registry entry too, so the flavor check is
 * belt-and-braces rather than a second rule.
 */
export const CONTAINER_MEMBERS = ELEMENTS.filter(
    el => el.flavor === 'fed' || !!MEMBERS[el.id],
);

/*
 * The member pickers' headings — what each member is ABOUT, in the order a
 * producer reaches for them. The members that follow the container's side lead,
 * because they are what rules most often flash (batter up → stat card); the
 * show-wide bars close. Registry order (`ELEMENTS`) was the order things were
 * built, which read as no order at all.
 *
 * Every member belongs to exactly one group — `containers.test.jsx` fails the
 * day one is added without a place here, rather than letting it fall into an
 * `Other` heading nobody chose.
 */
export const MEMBER_GROUPS = [
    { label: 'A side', ids: ['statsbar', 'statscard', 'roster', 'playername', 'teamlogo', 'controller'] },
    { label: 'The game', ids: ['scoreboard', 'scorecard'] },
    { label: 'Post-game', ids: ['postgamecallout', 'postgamevs', 'hitvisualizer'] },
    { label: 'Talent', ids: ['commentary', 'playerplates', 'matchuphistory'] },
    { label: 'The show', ids: ['lowerthird', 'schedule', 'ticker', 'eventheader'] },
];

// `elements` sorted under MEMBER_GROUPS, empty groups dropped. Anything not
// listed lands in a trailing `Other`, so a member is never silently hidden.
export function groupMembers(elements) {
    const byId = new Map(elements.map(el => [el.id, el]));
    const placed = new Set();
    const out = [];
    for (const { label, ids } of MEMBER_GROUPS) {
        const members = ids.map(id => byId.get(id)).filter(Boolean);
        members.forEach(el => placed.add(el.id));
        if (members.length) out.push({ label, members });
    }
    const rest = elements.filter(el => !placed.has(el.id));
    if (rest.length) out.push({ label: 'Other', members: rest });
    return out;
}

/*
 * Can this member sit on more than one roster?
 *
 * Exclusivity is about an element's PUSH DESTINATION, not about what a container
 * is allowed to draw: a content-bearing element pushed from its own row has to
 * land somewhere unambiguous, and two rosters claiming it could never both be
 * honoured. A CONTAINER-SCOPED member has no content of its own — it draws
 * whoever the container's own scope has on the field — so the container is the
 * subject, not the element, and the same member on two rosters is not a
 * conflict. It is the mirrored pair: two scoped containers, the same two
 * members, one canned rule, one showing the batter and the other the pitcher.
 * Making that unbuildable would have made the pair the engine was designed
 * around reachable only by hand-editing settings.
 */
export const isSharedMember = (el) => !!(el && el.containerScoped);
const sharedIds = new Set(CONTAINER_MEMBERS.filter(isSharedMember).map(el => el.id));
export const isSharedMemberId = (id) => sharedIds.has(id);

/*
 * Does this element fit a container of this size? Same size or smaller.
 *
 * There is no scaling system — OBS does placement — so a member that does not
 * fit is CLIPPED at its native size (container-layers.js `memberBox`); the
 * size menu names it before a size is applied (`clippedMembers`). A smaller
 * member is placed by its anchor: no aspect math, no resampling, no blur.
 */
export const fitsContainer = (el, width, height) =>
    !!el && el.width <= width && el.height <= height;

/*
 * A container's size is the size of the largest thing on it — never a separate
 * decision. PRSH has no scaling system (OBS does placement), so the only job a
 * container's size has is to hold its members; a size picked apart from them
 * could only ever be too small for one, or bigger than any of them for nothing.
 * Each axis is taken on its own, so a 1920×80 ticker and a 380×294 card make a
 * 1920×294 container. No members (yet) is 0×0, which nothing can be created at.
 */
export function sizeForMembers(memberIds, elements = CONTAINER_MEMBERS) {
    let width = 0;
    let height = 0;
    for (const id of memberIds || []) {
        const el = elements.find(e => e.id === id);
        if (!el) continue;
        width = Math.max(width, el.width || 0);
        height = Math.max(height, el.height || 0);
    }
    return { width, height };
}

/*
 * Put a container's OBS sources in step with its shape after the per-side
 * switch flips: going per-side, every source that names no side becomes side
 * 1 (it already reads side 1's feed — `feedIdOf` defaults there — so this only
 * makes the rack say so); coming back, the side is dropped. An OBS input is
 * global and a rewrite reloads it, which is acceptable for a structural change
 * the producer just made. Returns how many sources moved.
 */
export async function repointContainerSides(id, perSide) {
    const obs = useObsStore.getState();
    if (obs.status !== 'connected') return 0;
    const seen = new Map();
    for (const items of Object.values(obs.sceneItems || {})) {
        for (const it of items || []) {
            if (it?.url && !seen.has(it.sourceName) && containerOfSource(it.url) === id) {
                seen.set(it.sourceName, it.url);
            }
        }
    }
    let n = 0;
    for (const [sourceName, url] of seen) {
        let u;
        try { u = new URL(url); } catch { continue; }
        const has = u.searchParams.has('team');
        if (perSide && has) continue;
        if (!perSide && !has) continue;
        if (perSide) u.searchParams.set('team', '1');
        else u.searchParams.delete('team');
        await obs.repointBrowserSource({ sourceName, url: u.toString() });
        n += 1;
    }
    return n;
}

/*
 * THE SIZE IS THE PRODUCER'S. It starts as the largest member's
 * (`sizeForMembers`) and grows when a bigger member joins, but it is set on
 * the definition and can be anything: a member's CANVAS is the most it could
 * ever draw, so a look that hides a band still claimed its full box, filled
 * the container and could not be positioned in it. A bigger container gives
 * every member room to be anchored and nudged.
 *
 * `recommendedSizes` is what PRSH offers, worked out from the roster — the
 * smallest box that holds everything, that box stretched to the broadcast
 * canvas on one axis (so members can slide along a band), and the whole
 * canvas. A size SMALLER than a member is allowed: PRSH never scales, so that
 * member is clipped, and `clippedMembers` names it before anything is applied.
 */
export const CANVAS = Object.freeze({ width: 1920, height: 1080 });

export function recommendedSizes(memberIds, elements = CONTAINER_MEMBERS) {
    const fit = sizeForMembers(memberIds, elements);
    const out = [];
    const add = (id, label, width, height) => {
        if (!(width > 0 && height > 0)) return;
        if (out.some(o => o.width === width && o.height === height)) return;
        out.push({ id, label, width, height });
    };
    add('fit', 'Fit members', fit.width, fit.height);
    add('wide', 'Full width', CANVAS.width, fit.height);
    add('tall', 'Full height', fit.width, CANVAS.height);
    add('screen', 'Full screen', CANVAS.width, CANVAS.height);
    return out;
}

// The members a container of this size would clip, as elements.
export function clippedMembers(memberIds, size, elements = CONTAINER_MEMBERS) {
    return (memberIds || [])
        .map(id => elements.find(e => e.id === id))
        .filter(el => el && !fitsContainer(el, size.width, size.height));
}

/*
 * Resize every OBS source of this container to its new canvas, keeping each
 * scene's SCALE (`reshapeBrowserSource`), so the members that were already on
 * it draw as big as they did. Only sources in scenes the console has mirrored
 * are found — an OBS input is global, so that is every source that has ever
 * been on a scene the rack has opened. With OBS closed there is nothing to
 * resize and the new size simply applies the next time a source is created.
 *
 * Returns how many sources were resized; throws (after trying them all) if any
 * refused — a crop, which is in source pixels and would cut somewhere else.
 */
export async function resizeContainerSources(id, width, height) {
    const obs = useObsStore.getState();
    if (obs.status !== 'connected') return 0;
    const seen = new Map();
    for (const items of Object.values(obs.sceneItems || {})) {
        for (const it of items || []) {
            if (it?.url && !seen.has(it.sourceName) && containerOfSource(it.url) === id) {
                seen.set(it.sourceName, it.url);
            }
        }
    }
    let done = 0;
    let failure = null;
    for (const [sourceName, url] of seen) {
        try {
            await obs.reshapeBrowserSource({ sourceName, url, width, height });
            done += 1;
        } catch (e) {
            failure = failure || e;
        }
    }
    if (failure) throw failure;
    return done;
}

// Normalise one stored definition. Settings are user-editable JSON, so a
// malformed entry must degrade to something the console can still render
// rather than throw inside a selector.
function normalizeDef(id, raw) {
    if (!raw || typeof raw !== 'object') return null;
    const width = Number(raw.width) || 0;
    const height = Number(raw.height) || 0;
    const members = Array.isArray(raw.members) ? raw.members.filter(m => typeof m === 'string') : [];
    const scope = raw.scope && typeof raw.scope === 'object' ? raw.scope : {};
    return {
        id,
        name: raw.name || id,
        width,
        height,
        members,
        /*
         * The two automation fields (server/automations.py). Both are absent
         * until a producer sets one, and both are read here so every surface
         * gets the same normalized answer.
         *
         * `resting` — the member this container returns to when nothing else is
         * up. Null (the default) means empty, which is the resting state of
         * every container that only ever holds pushed content. A resting member
         * that has since left the roster reads as null rather than as a member,
         * so a roster edit cannot leave a container resting on something it
         * can no longer render.
         *
         * `scope` — this container's frame of reference. It resolves `{sb}` in a
         * rule's trigger and supplies the side of the content the engine feeds,
         * which is what makes a mirrored pair flash the batter on one container
         * and the pitcher on the other.
         */
        resting: members.includes(raw.resting) ? raw.resting : null,
        scoreboard: Number(scope.scoreboard) || 1,
        team: Number(scope.team) === 2 ? 2 : 1,
        /*
         * Where each member sits in this container — `{ [memberId]: { anchor,
         * x, y } }`, read by `memberOffset` in container-layers.js. Absent means
         * centered, which is what every container did before offsets existed.
         *
         * Per MEMBER and per CONTAINER, because that is what the pair of facts
         * actually is: the same lower third belongs at the bottom of a
         * full-canvas container and dead center of one cut to its own size. An
         * offset on the element would have to be wrong in one of them.
         *
         * Entries for members no longer on the roster are dropped, the same way
         * `resting` is — a roster edit must not leave geometry addressed to
         * something the container can no longer draw.
         */
        offsets: normOffsets(raw.offsets, members),
        /*
         * Which LOOK each member wears in here — `{ [memberId]: lookId }`
         * (public/layout/lib/looks.js), absent = Main. On the container because
         * a member has no URL of its own to carry `?look=`. Dropped for members
         * that left the roster, like `offsets`.
         */
        looks: normLooks(raw.looks, members),
        /*
         * PER SIDE: one definition run as two instances, side 1 and side 2,
         * each read by its own `?team=` source (container-sides.js). `team`
         * above is then unused — the side comes from the source. `mirror` (on
         * unless turned off) makes side 2 draw side 1's positions flipped.
         */
        perSide: !!raw.perSide,
        mirror: raw.mirror !== false,
        /*
         * Side 2's own looks and positions (container-sides.js) — dormant on a
         * single-sided container, and its positions dormant while it mirrors.
         */
        side2: {
            offsets: normOffsets(raw.side2?.offsets, members),
            looks: normLooks(raw.side2?.looks, members),
        },
        url: containerUrl(id),
    };
}

const objOf = v => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});

const normOffsets = (raw, members) => Object.fromEntries(
    Object.entries(objOf(raw))
        .filter(([m, v]) => members.includes(m) && v && typeof v === 'object')
        .map(([m, v]) => [m, {
            anchor: typeof v.anchor === 'string' ? v.anchor : 'center',
            x: Number(v.x) || 0,
            y: Number(v.y) || 0,
        }]),
);

const normLooks = (raw, members) => Object.fromEntries(
    Object.entries(objOf(raw)).filter(([m, v]) => members.includes(m) && typeof v === 'string' && v),
);

const EMPTY_DEFS = Object.freeze({});

// Every container definition, as an id → def map. One selector, so the rack,
// the stage, the Add picker and the feed hooks read one answer.
export function useContainerDefs() {
    const raw = useSettingsStore(useShallow(s => s?.production?.container_defs ?? EMPTY_DEFS));
    return useMemo(() => {
        const out = {};
        for (const [id, d] of Object.entries(raw)) {
            const def = normalizeDef(id, d);
            if (def) out[id] = def;
        }
        return out;
    }, [raw]);
}

// The same, as a list in display order. Named for what it has always been
// called at the call sites: the containers an element can be fed into.
export function useSharedContainers() {
    const defs = useContainerDefs();
    return useMemo(
        () => Object.values(defs).sort((a, b) => a.name.localeCompare(b.name)),
        [defs],
    );
}

/*
 * Which container hosts this element — the roster read backwards.
 *
 * Exclusivity is enforced on write for a content-bearing member, so a
 * well-formed settings file has at most one match; taking the first keeps a
 * hand-edited one deterministic rather than letting two rosters fight per
 * render. A SHARED member is deliberately on several, and first-match is the
 * right answer there too: what it resolves is where that element's own row
 * pushes and nests, and its settings are one namespace either way.
 */
export function hostOf(defs, elementId) {
    for (const def of Object.values(defs || {})) {
        if (def?.members?.includes(elementId)) return def.id;
    }
    return null;
}

// Element id → its container id, for every fed element. The rack's nesting and
// the feed hooks read this one derivation.
export function fedTargets(defs) {
    const out = {};
    for (const el of CONTAINER_MEMBERS) {
        const host = hostOf(defs, el.id);
        if (host) out[el.id] = host;
    }
    return out;
}

/*
 * The container this element is fed into, or null when no roster names it.
 *
 * Null is a real state, not an error: a producer who has not put an element on
 * any container has nowhere to push it, and every surface says so rather than
 * inventing a default. That default is precisely what the old per-element model
 * had, and it is why membership could look configured when nothing had been
 * configured.
 */
export function useContainerOf(element) {
    const defs = useContainerDefs();
    const id = element?.id;
    return useMemo(() => {
        const container = id ? hostOf(defs, id) : null;
        return { container, def: container ? defs[container] : null };
    }, [defs, id]);
}

/*
 * The FRAME OF REFERENCE a member draws from — the ROW's container when it has
 * one, else whichever roster claims the element.
 *
 * A member's slot has no board axis of its own (the container is board-agnostic
 * and the board rides in the pushed payload), so the container's own scope is
 * the only thing that knows which board and side this row is looking at. Every
 * surface that asks a member what to show has to ask through here: the pickers
 * used to default to board 1 outright, so a container scoped to board 2 offered
 * board 1's roster and armed a board-1 pick that Push then sent into it.
 *
 * `onContainer` is the placement's, and it must be preferred over the lookup: a
 * container-scoped member sits on several rosters — that exception is what makes
 * a mirrored pair buildable — so `hostOf` answers with whichever it finds first,
 * which on a mirrored pair is a coin flip between the two sides.
 *
 * Board 1 / side 1 when no container answers, matching `_scope_of` server-side
 * and every other place a missing `?scoreboard=` means board 1.
 */
export function useMemberScope(element, onContainer = null) {
    const defs = useContainerDefs();
    const own = useContainerOf(element);
    // A slot on a per-side container names its INSTANCE (`{id}~{side}`,
    // `slotOf`), and its side is that instance's, not the definition's.
    const parsed = parseFeedId(onContainer ?? own.container);
    const container = parsed.id;
    const def = container ? defs[container] : null;
    const team = parsed.team ?? (isPerSide(def) ? 1 : def?.team ?? 1);
    return useMemo(
        () => ({
            container: container ?? null,
            scoreboard: def?.scoreboard ?? 1,
            team,
        }),
        [container, def, team],
    );
}

// Release whatever a container is carrying. Broadcast-visible, so it goes
// through the staging gateway like any other feed write.
function releaseFeed(container, elementId = null) {
    // A per-side container has a feed per side; release each.
    const def = rawDefs()[container];
    if (isPerSide(def)) {
        for (const fid of feedIdsOf(container, def)) releaseOne(fid, elementId);
        return;
    }
    releaseOne(container, elementId);
}

function releaseOne(container, elementId = null) {
    const key = `production.feed.container.${container}`;
    const live = useStateStore.getState()?.production?.feed?.container?.[container];
    if (!live) return;
    if (elementId && live.element !== elementId) return;
    stageOrRun({
        key: `feed:${container}`,
        label: `Clear ${container} feed`,
        value: null,
        run: () => useStateStore.getState().deleteItems([key]),
    });
}

// Write the whole map back. Definitions are config — immediate, never staged —
// but any feed a write orphans is on screen, so that part stages.
function writeDefs(next) {
    useSettingsStore.getState().setItem(CONTAINER_DEFS_KEY, next);
}

function rawDefs() {
    return useSettingsStore.getState()?.production?.container_defs || {};
}

/*
 * A new container's id: a slug of its name, uniquified.
 *
 * It ends up in a URL (`?container=`) and in a state key
 * (`production.feed.container.{id}`), so it is restricted to what is safe in
 * both, and it never changes afterwards — renaming edits `name`, which is the
 * only thing any surface displays.
 */
export function containerIdFor(name, taken = {}) {
    const slug = (name || '')
        .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
    /*
     * Never all digits. A container's row id is `container:{id}`, and
     * `parseInstanceId` reads a colon followed by DIGITS as the board suffix —
     * so a container named "2" would parse as the element `container` on board
     * 2. Same reason the instance grammar forbids a numeric desk name.
     */
    const base = !slug ? 'container' : (/^\d+$/.test(slug) ? `c-${slug}` : slug);
    if (!(base in taken)) return base;
    for (let n = 2; ; n += 1) {
        const candidate = `${base}-${n}`;
        if (!(candidate in taken)) return candidate;
    }
}

/*
 * Take `elementId` off `def`'s roster, and take everything that HUNG off that
 * membership with it: the feed if this element is what the container is
 * carrying, the resting state if that named it, and any rule that drove it.
 *
 * One helper because a member leaves a roster three ways — removed, moved to
 * another container, or claimed by a new one — and every one of them used to
 * clean up a different amount. The engine treats a rule whose member has left as
 * inert, so this is not about what goes on air; it is about a definition that
 * still claims to rest on something it cannot render, and rules that come back
 * to life the day the member returns.
 */
function detach(def, elementId, containerId) {
    const next = { ...def, members: (def?.members || []).filter(m => m !== elementId) };
    if (next.resting === elementId) delete next.resting;
    if (next.looks?.[elementId]) {
        next.looks = { ...next.looks };
        delete next.looks[elementId];
    }
    if (next.side2?.looks?.[elementId] || next.side2?.offsets?.[elementId]) {
        const looks = { ...next.side2.looks };
        const offsets = { ...next.side2.offsets };
        delete looks[elementId];
        delete offsets[elementId];
        next.side2 = { ...next.side2, looks, offsets };
    }
    releaseFeed(containerId, elementId);
    dropRules({ container: containerId, member: elementId });
    return next;
}

// The container mutations, as one hook so every surface edits rosters the same
// way — and so exclusivity is enforced in exactly one place.
export function useContainerActions() {
    /*
     * A new container, sized to hold its members (`sizeForMembers`) — the
     * creation form asks for a name and a roster, never a size.
     */
    const create = useCallback((name, members = []) => {
        const defs = rawDefs();
        const id = containerIdFor(name, defs);
        const { width, height } = sizeForMembers(members);
        const next = { ...defs };
        // A new container claiming a member takes it off whatever held it —
        // unless the member is shared, which several containers may hold at once.
        for (const [otherId, other] of Object.entries(next)) {
            for (const member of (other?.members || [])) {
                if (members.includes(member) && !isSharedMemberId(member)) {
                    next[otherId] = detach(next[otherId], member, otherId);
                }
            }
        }
        next[id] = { name: name || id, width, height, members: [...members] };
        writeDefs(next);
        return id;
    }, []);

    const rename = useCallback((id, name) => {
        const defs = rawDefs();
        if (!defs[id]) return;
        // Stored as typed, blank included: the panel title is the field, and a
        // field that refilled itself with the id on every cleared keystroke
        // could never be retyped. A blank name READS as the id (normalizeDef).
        writeDefs({ ...defs, [id]: { ...defs[id], name: name ?? '' } });
    }, []);

    const remove = useCallback((id) => {
        const defs = rawDefs();
        if (!defs[id]) return;
        const next = { ...defs };
        delete next[id];
        releaseFeed(id);
        /*
         * The engine's mirrored REASON goes too, and it needs its own call:
         * `releaseFeed` early-returns when the container is carrying nothing,
         * so a container deleted at rest never unset anything, and the server
         * only ever writes `production.feed.reason.{id}` — `settle_all` walks
         * the definitions that still exist, so nothing revisits a dead one.
         *
         * Ids are derived from the NAME (`containerIdFor` slugs it), so this is
         * not merely stale bytes: delete "Callout Stage" and build another one
         * called "Callout Stage" and it reclaims `callout-stage` — inheriting a
         * reason for a feed it never had. `ReasonLine` doesn't gate on carrying
         * anything, so the new container's panel opened saying "Manual — you
         * pushed it", in amber, which is the console's way of saying a
         * producer's push is suspending the rules.
         */
        useStateStore.getState().deleteItems(
            feedIdsOf(id, defs[id]).map(fid => `production.feed.reason.${fid}`),
        );
        // A rule for a container that no longer exists is inert, but leaving it
        // in settings means it revives the day an id is reused.
        dropRules({ container: id });
        writeDefs(next);
    }, []);

    /*
     * Put an element on a container's roster, or take it off.
     *
     * Adding is a MOVE: the element comes off any other roster first, because a
     * container holds one occupant and an element that two containers both claim
     * could only ever occupy one of them. A SHARED member is the exception (see
     * isSharedMember) — it is added, not moved. Removing releases the feed if
     * this element is what the container is currently carrying — leaving it up
     * would strand content on air that nothing can then clear.
     */
    const setMember = useCallback((id, elementId, on) => {
        const defs = rawDefs();
        if (!defs[id]) return null;
        const next = { ...defs };
        let grew = null;
        if (on) {
            for (const [otherId, other] of Object.entries(next)) {
                if (otherId === id || isSharedMemberId(elementId)) continue;
                if (!(other?.members || []).includes(elementId)) continue;
                next[otherId] = detach(other, elementId, otherId);
            }
            const members = defs[id].members || [];
            if (!members.includes(elementId)) {
                /*
                 * A member bigger than the container GROWS it — the size only
                 * ever follows the roster up. It never shrinks when one leaves:
                 * that would move what the other members draw on air without
                 * anyone asking. The caller resizes the OBS sources
                 * (`resizeContainerSources`), behind the confirm that says so.
                 */
                const from = { width: Number(defs[id].width) || 0, height: Number(defs[id].height) || 0 };
                const need = sizeForMembers([elementId]);
                const to = { width: Math.max(from.width, need.width), height: Math.max(from.height, need.height) };
                if (to.width !== from.width || to.height !== from.height) grew = { from, to };
                next[id] = { ...defs[id], ...to, members: [...members, elementId] };
            }
        } else {
            next[id] = detach(defs[id], elementId, id);
        }
        writeDefs(next);
        return grew;
    }, []);

    /*
     * The member this container rests on — its steady state.
     *
     * Only meaningful with an automation running (something has to take the
     * container off resting for resting to be visible as a return), but it is a
     * property of the CONTAINER, not of the rule: two rules on one container
     * return to the same place, and a container with no rule still has a
     * defensible answer to "what do you show when nothing is up".
     */
    const setResting = useCallback((id, elementId) => {
        const defs = rawDefs();
        if (!defs[id]) return;
        const next = { ...defs[id] };
        if (!elementId) delete next.resting;
        // A non-member is REFUSED, not treated as a clear: only the picker
        // writes here and it only offers members, so the other way round means a
        // stray call silently destroys a setting it was never asked about.
        else if ((defs[id].members || []).includes(elementId)) next.resting = elementId;
        else return;
        writeDefs({ ...defs, [id]: next });
    }, []);

    // This container's frame of reference. Board and side together, since a
    // partial scope is the same trap as a missing one — the engine defaults both
    // to 1 and a half-set scope would silently mean board 1.
    const setScope = useCallback((id, scoreboard, team) => {
        const defs = rawDefs();
        if (!defs[id]) return;
        writeDefs({
            ...defs,
            [id]: {
                ...defs[id],
                scope: { scoreboard: Number(scoreboard) || 1, team: Number(team) === 2 ? 2 : 1 },
            },
        });
    }, []);

    /*
     * Where one member sits in this container.
     *
     * Stored on the CONTAINER, keyed by member, because that is what the fact
     * is: the same lower third belongs on the floor of a full-canvas container
     * and dead center of one cut to its own size.
     *
     * A centered offset with no nudge is DELETED rather than stored — that is
     * the default the engine already applies, and writing it would leave a
     * definition full of entries that mean "unchanged".
     */
    const setOffset = useCallback((id, elementId, offset, team = null) => {
        const defs = rawDefs();
        const def = defs[id];
        if (!def || !(def.members || []).includes(elementId)) return;
        const side2 = !!def.perSide && Number(team) === 2;
        const mirrored = side2 && def.mirror !== false;
        // Mirrored, side 2 has no positions of its own, so moving it moves
        // side 1 the opposite way — the pair stays symmetric.
        const at = mirrored ? mirrorOffset({ anchor: offset?.anchor || 'center', x: offset?.x, y: offset?.y }) : offset;
        const anchor = at?.anchor || 'center';
        const x = Number(at?.x) || 0;
        const y = Number(at?.y) || 0;
        if (side2 && !mirrored) {
            // Stored even when centred: absent falls back to side 1's.
            const offsets = { ...(def.side2?.offsets || {}), [elementId]: { anchor, x, y } };
            writeDefs({ ...defs, [id]: { ...def, side2: { ...(def.side2 || {}), offsets } } });
            return;
        }
        const offsets = { ...(def.offsets || {}) };
        if (anchor === 'center' && !x && !y) delete offsets[elementId];
        else offsets[elementId] = { anchor, x, y };
        writeDefs({ ...defs, [id]: { ...def, offsets } });
    }, []);

    // The look a member wears in this container (null = Main) — on one side
    // of a per-side container, side 1 unless told otherwise.
    const setMemberLook = useCallback((id, elementId, look, team = null) => {
        const defs = rawDefs();
        const def = defs[id];
        if (!def || !(def.members || []).includes(elementId)) return;
        const side2 = !!def.perSide && Number(team) === 2;
        const looks = { ...((side2 ? def.side2?.looks : def.looks) || {}) };
        if (look) looks[elementId] = look;
        else delete looks[elementId];
        const next = side2 ? { ...def, side2: { ...(def.side2 || {}), looks } } : { ...def, looks };
        writeDefs({ ...defs, [id]: next });
    }, []);

    // The producer's size. Whole pixels, at least 1 on each axis.
    const setSize = useCallback((id, width, height) => {
        const defs = rawDefs();
        if (!defs[id]) return;
        const w = Math.max(1, Math.round(Number(width) || 0));
        const h = Math.max(1, Math.round(Number(height) || 0));
        writeDefs({ ...defs, [id]: { ...defs[id], width: w, height: h } });
    }, []);

    /*
     * One container, or one per side. Flipping it changes the SHAPE of the
     * feeds — a plain id becomes `{id}~1`/`{id}~2` and back — so whatever the
     * old shape was showing is released here, and the engine drops anything
     * left over and brings the new shape up (`_drop_orphans`, server-side).
     * The OBS sources are re-pointed by the caller (`repointContainerSides`).
     */
    const setPerSide = useCallback((id, on) => {
        const defs = rawDefs();
        if (!defs[id] || !!defs[id].perSide === !!on) return;
        releaseFeed(id);
        const next = { ...defs[id] };
        if (on) {
            next.perSide = true;
            // Side 2 starts out wearing what side 1 wears; a side 2 kept from
            // an earlier time it was per side comes back as it was.
            if (!Object.keys(next.side2?.looks || {}).length && Object.keys(next.looks || {}).length) {
                next.side2 = { ...(next.side2 || {}), looks: { ...next.looks } };
            }
        } else delete next.perSide;
        writeDefs({ ...defs, [id]: next });
    }, []);

    // Side 2 mirrors side 1's positions, or draws them as they are.
    const setMirror = useCallback((id, on) => {
        const defs = rawDefs();
        if (!defs[id]) return;
        const next = { ...defs[id] };
        if (on) delete next.mirror;
        else {
            next.mirror = false;
            // Side 2 keeps exactly where it was drawn: its own positions start
            // as the mirror of side 1's.
            const offsets = Object.fromEntries(Object.entries(next.offsets || {})
                .map(([m, o]) => [m, mirrorOffset({ anchor: 'center', x: 0, y: 0, ...o })]));
            next.side2 = { ...(next.side2 || {}), offsets };
        }
        writeDefs({ ...defs, [id]: next });
    }, []);

    return {
        create, rename, remove, setMember, setResting, setScope, setOffset, setMemberLook, setSize,
        setPerSide, setMirror,
    };
}
