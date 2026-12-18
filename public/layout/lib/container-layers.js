/*
 * container-layers.js — the layer engine behind every shared container.
 *
 * A container is one OBS browser source that hosts whichever of its MEMBERS is
 * fed to it. This module owns the mechanics of that: one retained LAYER per
 * member the container has stood up, a native-size BOX centered inside each
 * layer, and an opacity cross-fade between them.
 *
 * It deliberately knows nothing about OverlayBase, the element mounts, or
 * three.js/GSAP. The registry of members — which mount to stand up, what its
 * update takes, what its native size is — is passed in by `fed-container.js`,
 * which is also where the imports live. That split is what makes this file
 * testable in jsdom against a fake registry (`container-layers.test.js`);
 * everything below used to be an if-chain inside the wiring, where none of it
 * could be reached by a test.
 *
 *   import { createLayers, memberBox, resolveFeed } from '/layout/lib/container-layers.js';
 *
 * REGISTRY CONTRACT — one entry per member id:
 *
 *   size      [w, h] native pixel size. Omit for a member that has no native
 *             size of its own and simply fills whatever it is given.
 *   mount     (box, ctx, sel) => { update, dispose, replay?, idle? }, sync or async —
 *             `container-members.js` reaches every real mount through a dynamic
 *             import, so a container loads only what it stands up. `box` is the
 *             sized, centered element to render into; `ctx` is whatever the
 *             caller passed to `show` (state, perf, …); `sel` is the selection
 *             that caused this layer to be built, for a member that binds its
 *             frame of reference at MOUNT time rather than per update. Pair
 *             that with `identity` or the layer outlives the scope it bound.
 *             `idle` is called once the member has faded OUT (swapped for
 *             another, or the feed cleared). A layer is retained, not torn down,
 *             so a member that animates on its own clock — the spotlight's 3D
 *             spray orbit renders every frame — would otherwise go on drawing,
 *             invisibly, on the streamer's GPU for the rest of the night.
 *             Returning, the member gets `update` then `replay` as usual.
 *   payload   (sel) => second argument for `mount.update`. Defaults to the
 *             selection itself; the hit visualizer takes a bare board number.
 *   identity  (sel) => layer key, when one member needs more than one layer.
 *             Defaults to the member id. The hit caches stadium and playback
 *             per board, so a board change has to be a separate mount rather
 *             than an update.
 */

import { injectStyle } from './mount-utils.js';

const DEFAULT_FADE_MS = 200;

/*
 * What this container is actually being asked to draw, from three sources of
 * intent in precedence order.
 *
 *   live          the feed key — what is ON AIR in this container.
 *   forceElement  ?feed= — draw THIS occupant whatever the container carries.
 *                 Several members share one container URL, so a gallery preview
 *                 of one of them resolves to the same page as a preview of its
 *                 siblings; without naming the occupant every one of them
 *                 previews as whatever is currently fed. Overrides the element
 *                 only, so the rest of the live selection still applies.
 *   previewSel    ?feedsel= — draw THIS content, whatever (if anything) is fed.
 *                 A pickable member has no live selection until the producer
 *                 picks one, and picking writes the live feed key — i.e. goes ON
 *                 AIR — which made an off-air preview impossible. The console
 *                 hands the STANDING INTENT here instead. Layers over
 *                 forceElement's base: element type comes from ?feed=, content
 *                 fields (board, side, character, role) from here.
 *
 * Both preview inputs are gated on PREVIEW_MODE by the caller, so a source on
 * air always follows the real feed.
 *
 * SCOPE IS NOT AN INPUT HERE. A container's frame of reference lives in its
 * DEFINITION (`container_defs.{id}.scope`), and both writers of the feed key
 * apply it before writing: the automation engine via `_scope_of`
 * (server/automations.py), a producer's Push via `useMemberScope`
 * (src/routes/production/containers/feeds.js). So the payload that arrives is already
 * scoped, and a mirrored pair is two scoped definitions — not two differently
 * URL-scoped sources of one. Don't re-add a `scope` argument: a second place to
 * apply it can only disagree with the first.
 */
export function resolveFeed({ live = null, forceElement = null, previewSel = null } = {}) {
    const base = forceElement ? { ...(live || {}), element: forceElement } : live;
    const withContent = previewSel ? { ...(base || {}), ...previewSel } : base;
    if (!withContent || !withContent.element) return null;
    return withContent;
}

/*
 * The box a member gets inside this container: its own native size, centered.
 *
 * There is no scaling system — OBS does placement — so a member never grows or
 * shrinks to its container. It renders at native size and centers, which is
 * safe for exactly the reason scaling was not: no aspect math, no resampling,
 * no blur.
 *
 * FILL is the fallback for the one case where a native box would be a lie: a
 * member with no declared native size, which means "I am whatever I am given"
 * (the fluid layouts).
 *
 * A member LARGER than its container is CLIPPED, not filled. The container's
 * size is the producer's choice now (src/routes/production/containers —
 * `recommendedSizes`), and a box smaller than a member is a deliberate one, so
 * the member draws at native size where its anchor puts it and the layer cuts
 * off what falls outside — the anchor choosing which part shows. Filling would
 * have handed the member a smaller viewport, and every mount that fits its art
 * to its viewport would have SCALED it, which is the one thing a container
 * never does. `overflow` stays on the result so the shell can say so once.
 */
export function memberBox(native, container, offset = null, content = null) {
    const [nw, nh] = Array.isArray(native) ? native : [];
    if (!nw || !nh) return { fill: true };
    const cw = Number(container?.width) || 0;
    const ch = Number(container?.height) || 0;
    // No container size known (a legacy shell whose definition is gone): trust
    // the member's own size rather than guessing from the viewport.
    if (!cw || !ch) return { fill: false, width: nw, height: nh };
    const box = { fill: false, width: nw, height: nh };
    const drawn = drawnWithin(content, nw, nh);
    if (drawn) {
        // Anchored by what it DRAWS: the canvas is placed so that the drawn box
        // lands where the anchor says — centred by default, like a canvas is.
        if (drawn.width > cw || drawn.height > ch) box.overflow = true;
        return { ...box, ...contentOffset(drawn, cw, ch, offset) };
    }
    if (nw > cw || nh > ch) box.overflow = true;
    const at = memberOffset(nw, nh, cw, ch, offset);
    return at ? { ...box, ...at } : box;
}

/*
 * A member's DRAWN box — what it actually puts on screen, in its own canvas
 * pixels — when its mount reports one (`contentBox()`), else null and the
 * canvas stands in.
 *
 * A member's canvas is the most it could ever draw: the Stat Bar's 452×174 is
 * its card with every band open, and with its roster band off it draws 452×118
 * at the top of that. Anchored by the canvas it sat 28px above centre and, in a
 * container its own size, could not be moved at all. So a mount that knows its
 * card's real edges reports them, and the container anchors those.
 *
 * Opt-in per mount and from the mount's own geometry — never measured off the
 * page, which would make a member drift whenever a name got longer mid-show.
 * A box outside the canvas is ignored rather than trusted.
 */
function drawnWithin(c, nw, nh) {
    if (!c) return null;
    const x = Number(c.x) || 0, y = Number(c.y) || 0;
    const w = Number(c.width), h = Number(c.height);
    if (!(w > 0 && h > 0) || x < 0 || y < 0 || x + w > nw + 0.5 || y + h > nh + 0.5) return null;
    return { x, y, width: w, height: h };
}

export function contentOffset(drawn, cw, ch, offset) {
    const { h, v, x, y } = anchorOf(offset);
    return {
        left: Math.round((cw - drawn.width) * H_ANCHOR[h] - drawn.x) + x,
        top: Math.round((ch - drawn.height) * V_ANCHOR[v] - drawn.y) + y,
    };
}

/*
 * Where a member sits in its container: an ANCHOR, plus a nudge.
 *
 * Called an OFFSET, not a placement — `placement` is already the console's word
 * for a rack row (one source, in one scene) and overloading it would make two
 * unrelated things share a name in the same subsystem.
 *
 * Centering alone is what stops a container holding a band. A 1920×80 ticker
 * centered in a full-canvas container floats 500px above where a ticker belongs,
 * and the bands are the elements most worth putting in a container — they are
 * bottom-anchored by nature (their themes are authored `xMidYMax`, pinned to the
 * bottom of the canvas and cropped).
 *
 * Two fields rather than one, because raw coordinates alone would make "put it
 * at the bottom" a sum the producer has to do — and redo whenever the container
 * or the member changes size. The anchor is the intent and survives a resize;
 * `x`/`y` are the nudge on top of it, in container pixels, positive right/down.
 *
 * THIS IS NOT A SCALING SYSTEM and must not become one. A member is drawn at its
 * native size, always; this decides only where that box is put. Absent — which
 * is every container that existed before this — returns null and leaves the
 * old flex centering exactly as it was.
 */
const H_ANCHOR = { left: 0, center: 0.5, right: 1 };
const V_ANCHOR = { top: 0, center: 0.5, bottom: 1 };

// "bottom-left" and friends; a bare "bottom" means bottom-center.
function anchorOf(offset) {
    const { anchor = 'center', x = 0, y = 0 } = offset && typeof offset === 'object' ? offset : {};
    const parts = String(anchor).split('-');
    return {
        anchor,
        v: parts.find(p => p in V_ANCHOR) ?? 'center',
        h: parts.find(p => p in H_ANCHOR) ?? 'center',
        x: Number(x) || 0,
        y: Number(y) || 0,
    };
}

export function memberOffset(nw, nh, cw, ch, offset) {
    if (!offset || typeof offset !== 'object') return null;
    const { anchor, h, v, x, y } = anchorOf(offset);
    if (anchor === 'center' && !x && !y) return null;   // the default, expressed
    return {
        left: Math.round((cw - nw) * H_ANCHOR[h]) + x,
        top: Math.round((ch - nh) * V_ANCHOR[v]) + y,
    };
}

const CSS = `
.fc-layer {
  position: absolute; inset: 0; overflow: hidden; display: flex; align-items: center;
  justify-content: center; pointer-events: none; opacity: 0;
  transition: opacity var(--fc-fade, ${DEFAULT_FADE_MS}ms) ease;
}
.fc-layer[data-active="1"] { opacity: 1; }
/* "flex: none" is load-bearing, not tidying. The layer is a flex box, so a
   sized .fc-box is a flex ITEM and inherits flex-shrink: 1 — in any viewport
   narrower than the member, its declared width silently collapsed to the
   viewport's while its height stayed native, and the member was drawn into a
   squashed box that overflowed top and bottom. On air the source is the
   container's own size so it never bit; a scaled-down preview is exactly the
   case where the viewport IS narrower. */
.fc-box { position: relative; flex: none; }
.fc-box.fc-fill { position: absolute; inset: 0; }
/* An OFFSET member takes itself out of the layer's flex centering and sits where
   its anchor puts it. Absent (every container before offsets existed) leaves the
   box a plain flex item, centered exactly as before. */
.fc-box.fc-at { position: absolute; }
/* A member that RE-PLACES itself (its drawn box changed — a band opened)
   glides there on the card's own 0.45s, rather than jumping while its card
   tweens. Never on the first placement, which happens before it is shown. */
.fc-box.fc-glide { transition: left 0.45s cubic-bezier(0.33, 1, 0.68, 1), top 0.45s cubic-bezier(0.33, 1, 0.68, 1); }
`;
/*
 * No `will-change: opacity` on the layers, deliberately. It would pin every one
 * of them to its own composited layer for the life of the page, and a resident
 * composited layer is rastered once and GPU-scaled thereafter — the same thing
 * that made the scoreboard's meld blurry after its first animation. A plain
 * `transition: opacity` promotes only while the fade is running; a settled
 * active layer at opacity 1 is not composited at all.
 */

/*
 * The layer host for one container.
 *
 * MEMBERS STAY MOUNTED. Swapping used to tear the outgoing member down and
 * build the incoming one, which is a hard cut — and a hard cut is disqualifying
 * for the automation this exists to serve, where a container flips several times
 * an inning. Retaining the layers means the outgoing frame is still there to
 * fade THROUGH, which is what a cross-fade is; it is also what removes the
 * rebuild cost from the swap (the hit visualizer's GL context in particular).
 *
 * Layers are built LAZILY, on first use, rather than eagerly from the roster: a
 * mounted-but-never-shown member costs a GL context or a GSAP timeline for
 * nothing.
 *
 * Only the ACTIVE member is updated. The outgoing one is intentionally left
 * exactly as it was — a cross-fade wants a still frame to fade out of, not a
 * member re-rendering behind its own dissolve — and a hidden member re-reading
 * a HUD feed is pure cost. A member coming back from idle is updated first and
 * then replayed, so it re-enters with its own animation rather than popping in
 * mid-pose.
 */
export function createLayers({
    host, registry, container = null, offsets = null, fadeMs = DEFAULT_FADE_MS,
    doc = typeof document !== 'undefined' ? document : null,
    warn = (...a) => console.warn('[container-layers]', ...a),
    raf = (fn) => (typeof requestAnimationFrame === 'function' ? requestAnimationFrame(fn) : fn()),
} = {}) {
    if (doc) injectStyle('container-layers-css', CSS, doc);
    if (host && fadeMs !== DEFAULT_FADE_MS) host.style.setProperty('--fc-fade', `${fadeMs}ms`);

    const layers = new Map();
    // Builds in flight, by layer key — see `show`.
    const building = new Map();
    let activeKey = null;
    let disposed = false;
    let zTop = 1;

    const specOf = (element) => (element ? registry[element] : null) || null;
    const warned = new Set();

    function applyGeom(element, box, geom) {
        if (geom.overflow && !warned.has(element)) {
            warned.add(element);
            warn(`"${element}" is larger than this `
                + `${container.width}×${container.height} container — clipped to it, `
                + 'at native size.');
        }
        if (geom.fill) {
            box.classList.add('fc-fill');
            return;
        }
        box.style.width = `${geom.width}px`;
        box.style.height = `${geom.height}px`;
        if (geom.left !== undefined) {
            box.classList.add('fc-at');
            box.style.left = `${geom.left}px`;
            box.style.top = `${geom.top}px`;
        } else {
            box.classList.remove('fc-at');
            box.style.left = '';
            box.style.top = '';
        }
    }

    /*
     * Re-place a member by what it draws now (`contentBox`, see `memberBox`).
     * Run after every update, because a setting or a look can open or close a
     * band; the first time is before the layer is shown, so it snaps, and every
     * move after that glides.
     */
    function place(entry) {
        if (typeof entry.mount.contentBox !== 'function') return;
        let drawn = null;
        try { drawn = entry.mount.contentBox(); } catch (e) { warn(`"${entry.element}" contentBox:`, e); }
        const geom = memberBox(entry.spec.size, container, offsets?.[entry.element], drawn);
        const key = `${geom.left}:${geom.top}`;
        if (entry.placedAt === key) return;
        if (entry.placedAt !== undefined) entry.box.classList.add('fc-glide');
        entry.placedAt = key;
        applyGeom(entry.element, entry.box, geom);
    }

    function keyOf(element, sel) {
        const spec = specOf(element);
        if (!spec) return null;
        return spec.identity ? spec.identity(sel) : element;
    }

    async function build(element, key, ctx, sel) {
        const spec = specOf(element);
        const layer = doc.createElement('div');
        layer.className = 'fc-layer';
        layer.dataset.member = element;
        layer.dataset.active = '0';

        const box = doc.createElement('div');
        box.className = 'fc-box';
        applyGeom(element, box, memberBox(spec.size, container, offsets?.[element]));
        layer.appendChild(box);
        host.appendChild(layer);

        let mount;
        try {
            // `await` so a member may reach its own module through a dynamic
            // import (container-members.js does, so a container downloads only
            // the mounts it actually stands up). A synchronous mount — every
            // test registry, and any future one — awaits to itself unchanged.
            mount = await spec.mount(box, ctx, sel);
        } catch (e) {
            // A member that cannot stand up must not take the container with it:
            // the source stays alive and the next feed still draws.
            warn(`"${element}" failed to mount:`, e);
            layer.remove();
            return null;
        }
        const entry = { key, element, layer, box, mount, spec, everActive: false };
        layers.set(key, entry);
        return entry;
    }

    // Tell the member that just faded out that nobody can see it. After the
    // fade, not at its start, so the outgoing frame doesn't jump mid-dissolve;
    // skipped if it was brought back up in the meantime.
    function idleLater(entry) {
        if (typeof entry.mount.idle !== 'function') return;
        setTimeout(() => {
            if (disposed || activeKey === entry.key) return;
            try { entry.mount.idle(); } catch (e) { warn(`"${entry.element}" failed to idle:`, e); }
        }, fadeMs);
    }

    function activate(key) {
        const outgoing = activeKey !== null && activeKey !== key ? layers.get(activeKey) : null;
        for (const [k, entry] of layers) {
            const on = k === key;
            entry.layer.dataset.active = on ? '1' : '0';
            // The incoming layer paints over the outgoing one for the duration of
            // the fade. z-index rather than re-appending the node: moving a
            // subtree that owns a WebGL canvas can cost its context.
            if (on) { zTop += 1; entry.layer.style.zIndex = String(zTop); }
        }
        activeKey = key;
        if (outgoing) idleLater(outgoing);
    }

    /*
     * Draw `element` with `sel`, cross-fading from whatever was up.
     *
     * The incoming member is updated BEFORE it is revealed, so the fade brings
     * up finished content rather than dissolving into a stale frame and popping.
     * Returns false when the registry has no such member — the caller decides
     * what to say about that.
     */
    async function show(element, sel, ctx = {}) {
        if (disposed) return false;
        const key = keyOf(element, sel);
        if (!key) return false;

        /*
         * One build per key, even under overlapping shows. Building is async now
         * (a member's module may be dynamically imported), so a second `show` for
         * the same key can arrive while the first is still standing it up — and
         * two builds of one member means two mounts, which for the hit visualizer
         * is two GL contexts, one of them orphaned. The in-flight promise is the
         * dedupe: whoever asks second awaits the same build.
         */
        let entry = layers.get(key);
        if (!entry) {
            let pending = building.get(key);
            if (!pending) {
                pending = build(element, key, ctx, sel)
                    .finally(() => building.delete(key));
                building.set(key, pending);
            }
            entry = await pending;
        }
        if (!entry || disposed) return false;

        const payload = entry.spec.payload ? entry.spec.payload(sel) : sel;
        try {
            await entry.mount.update(ctx.state, payload);
        } catch (e) {
            warn(`"${element}" failed to update:`, e);
        }
        if (disposed) return false;
        place(entry);

        if (activeKey !== key) {
            const returning = entry.everActive;
            activate(key);
            entry.everActive = true;
            // A member returning from idle re-enters with its own animation. A
            // freshly built one already played it on mount.
            if (returning && typeof entry.mount.replay === 'function') {
                raf(() => { if (!disposed && activeKey === key) entry.mount.replay(); });
            }
        }
        return true;
    }

    // Nothing fed: fade everything out, keep it all mounted. The container is
    // transparent, which is the honest rendering of an empty container.
    function clear() {
        if (activeKey === null) return;
        const outgoing = layers.get(activeKey);
        for (const entry of layers.values()) entry.layer.dataset.active = '0';
        activeKey = null;
        if (outgoing) idleLater(outgoing);
    }

    function dispose() {
        disposed = true;
        for (const entry of layers.values()) {
            try { entry.mount.dispose(); } catch (e) { warn('dispose', e); }
        }
        layers.clear();
        activeKey = null;
        host.replaceChildren();
    }

    // The member on screen, or null. Read by the caller's blank reporting and
    // by the OBS re-show replay, which must replay the ACTIVE member only.
    function active() {
        const entry = activeKey ? layers.get(activeKey) : null;
        return entry ? { element: entry.element, mount: entry.mount } : null;
    }

    return { show, clear, dispose, active, get size() { return layers.size; } };
}
