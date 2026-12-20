/*
 * Passes over PRSH's own browser sources in OBS — every input, not only the
 * mirrored scenes, because a source in a scene nobody expanded is exactly the
 * one that would otherwise be missed:
 *
 *   repairSourceAddresses   a URL that no longer reaches PRSH gets one that does
 *   reloadDeadSources       a source that loaded while PRSH was down is reloaded
 *   upgradeRetiredNames     a name in a retired form gets today's
 *   upgradeRetiredCanvases  a source at an outgrown canvas is offered a resize
 *   followUrlWithName       a name PRSH gave follows the URL it describes
 *
 * The first four run after every connect (obs.jsx); the first two also on
 * every PRSH reconnect (socket.jsx).
 */
import { checkObsSources, obsHostSetting } from '../lib/obs-reach';
import { deadSources, pageKey } from '../lib/obs-pages';
import { notifications } from '../lib/notify';
import { upgradeRetiredCanvas } from '../routes/production/sources/canvas-migrate';
import { renameForLook, renameForUrl, upgradeRetiredName } from '../routes/production/sources/sourcename';
import { useObsStore } from './obs';
import { inputSettingsFor, isPrshUrl, session } from './obs-session';
import { useSettingsStore } from './store';

/*
 * THE ADDRESS REPAIR — every PRSH browser source whose URL no longer reaches
 * PRSH from where OBS is gets the address that does.
 *
 * A source's address goes stale with nothing to say so: made on the PRSH
 * machine it says 127.0.0.1 and OBS is elsewhere; the router hands PRSH a new
 * IP; LAN access goes off; PRSH moves off a busy port. The rack recognises a
 * source by its PATH, so a dead one went on listing as healthy while the scene
 * drew nothing. Only BROKEN sources are rewritten (the server judges, see
 * server/source_addresses.py) — a rewrite reloads the source, and this runs on
 * every OBS connect and every PRSH reconnect (a LAN or port change needs a
 * restart, and the console's OBS connection survives one), mid-show included.
 *
 * ALL inputs, not the mirrored scenes, like the rename pass. One toast when
 * something moved; a louder one when nothing CAN reach PRSH (OBS on another
 * machine with LAN access off), because then the fix is the producer's.
 */
export async function repairSourceAddresses(gen = session.generation) {
    if (!session.client) return;
    let inputs;
    try {
        ({ inputs } = await session.client.call('GetInputList', { inputKind: 'browser_source' }));
    } catch {
        return;
    }
    const byUrl = new Map();
    for (const { inputName } of inputs || []) {
        if (gen !== session.generation) return;
        const url = (await inputSettingsFor(inputName, gen))?.url;
        if (!url || !isPrshUrl(url)) continue;
        if (!byUrl.has(url)) byUrl.set(url, []);
        byUrl.get(url).push(inputName);
    }
    if (!byUrl.size || gen !== session.generation) return;
    const { fixed, unreachable } = await checkObsSources([...byUrl.keys()], obsHostSetting(useSettingsStore.getState()));
    if (gen !== session.generation) return;
    let moved = 0;
    for (const [from, to] of Object.entries(fixed)) {
        for (const inputName of byUrl.get(from) || []) {
            try {
                await session.client.call('SetInputSettings', { inputName, inputSettings: { url: to }, overlay: true });
                moved++;
            } catch { /* removed meanwhile */ }
        }
    }
    if (moved) {
        notifications.show({
            id: 'source-addresses',
            color: 'green',
            message: `Pointed ${moved} PRSH source${moved === 1 ? '' : 's'} in OBS at PRSH's current address — `
                + `${moved === 1 ? 'it' : 'they'} could no longer reach it.`,
        });
    }
    const stranded = unreachable.reduce((n, url) => n + (byUrl.get(url)?.length || 0), 0);
    if (stranded) {
        notifications.show({
            id: 'source-addresses-unreachable',
            color: 'yellow',
            autoClose: false,
            title: `${stranded} PRSH source${stranded === 1 ? '' : 's'} can't reach PRSH`,
            message: 'OBS is on another computer and LAN access is off. Turn on LAN access on the Connections tab and restart PRSH.',
        });
    }
}

/*
 * THE DEAD-SOURCE RELOAD — every PRSH browser source that should have a page
 * loaded and has none is refreshed, exactly as the producer used to by hand.
 *
 * A source that loads while PRSH is not listening gets Chromium's error page,
 * and OBS never retries a failed top-level load — so OBS opened before PRSH, a
 * PRSH restart or update, or an animated (`shutdown`) source cut to while PRSH
 * was down all left a blank source that stayed blank after PRSH came back.
 * Proven against the producer's OBS logs: every `chrome-error://chromewebdata/`
 * load there falls inside a window PRSH was not listening.
 *
 * The server knows which overlay pages are live inside OBS (each registers on
 * its socket, server/overlay_pages.py); `deadSources` (lib/obs-pages.js) names
 * the inputs with no page behind them. Runs on every OBS connect and every
 * PRSH reconnect (socket.jsx) — the two moments a dead source can first be
 * seen from here, and the second is the one that cures a PRSH restart.
 *
 * GRACE first, because both triggers fire while healthy pages are still
 * arriving: OBS's websocket comes up before its browser sources finish
 * loading, and after a PRSH restart the console's socket can reconnect before
 * every overlay's backoff (2s max, overlay-base.js) brings it back. Calling a
 * page dead early only costs a blink, but a blink on air is a real cost, so the
 * grace is generous and a source reloaded here is not reloaded again for a
 * while. One run at a time; a trigger mid-run asks for one more pass.
 */
const RELOAD_GRACE_MS = 8000;
const RELOAD_COOLDOWN_MS = 30000;
const reloadedAt = new Map();
let reloadRun = null;
let reloadAgain = false;

export function reloadDeadSources({ graceMs = RELOAD_GRACE_MS } = {}) {
    if (reloadRun) {
        reloadAgain = true;
        return reloadRun;
    }
    reloadRun = (async () => {
        do {
            reloadAgain = false;
            await new Promise(r => setTimeout(r, graceMs));
            if (!session.client) break;
            await reloadDeadOnce(session.generation);
        } while (reloadAgain);
    })().finally(() => { reloadRun = null; });
    return reloadRun;
}

async function reloadDeadOnce(gen) {
    let inputs;
    try {
        ({ inputs } = await session.client.call('GetInputList', { inputKind: 'browser_source' }));
    } catch {
        return;
    }
    const candidates = [];
    for (const { inputName } of inputs || []) {
        if (gen !== session.generation) return;
        const settings = await inputSettingsFor(inputName, gen);
        const url = settings?.url;
        if (!url || !isPrshUrl(url) || !pageKey(url)) continue;
        // obs-websocket reports only non-default settings, and obs-browser's
        // default is no shutdown.
        const shutdown = settings.shutdown === true;
        let showing = true;
        if (shutdown) {
            try {
                ({ videoShowing: showing } = await session.client.call('GetSourceActive', { sourceName: inputName }));
            } catch {
                continue;
            }
        }
        candidates.push({ inputName, url, shutdown, showing });
    }
    if (!candidates.length || gen !== session.generation) return;
    let live;
    try {
        const r = await fetch('/api/v1/overlays/pages');
        if (!r.ok) return;
        live = await r.json();
    } catch {
        return;
    }
    if (gen !== session.generation) return;
    const now = Date.now();
    const dead = deadSources(candidates, live.pages, live.port)
        .filter(name => now - (reloadedAt.get(name) || 0) > RELOAD_COOLDOWN_MS);
    let reloaded = 0;
    for (const inputName of dead) {
        try {
            await session.client.call('PressInputPropertiesButton', { inputName, propertyName: 'refreshnocache' });
            reloadedAt.set(inputName, now);
            reloaded++;
        } catch { /* removed meanwhile */ }
    }
    if (reloaded) {
        console.info('[OBS] reloaded PRSH sources with no page loaded:', dead);
        notifications.show({
            id: 'source-reloads',
            color: 'green',
            message: `Reloaded ${reloaded} PRSH source${reloaded === 1 ? '' : 's'} in OBS that `
                + `${reloaded === 1 ? 'was' : 'were'} blank — ${reloaded === 1 ? 'it' : 'they'} had tried to load while PRSH wasn't running.`,
        });
    }
}

/* Test seam: forget the cooldown and any run in flight. */
export function resetDeadSourceReloads() {
    reloadedAt.clear();
    reloadRun = null;
    reloadAgain = false;
}

/*
 * A source's NAME follows its URL — when PRSH named it.
 *
 * The URL is what a source reads; the name is only what OBS lists it as. When a
 * board switch or a producer's own edit in OBS Properties changes the URL, a
 * name PRSH gave it ("Stat Bar — Side 1 (Board 1)") would go on describing the
 * old one. So a name that is one PRSH gives the OLD url is rewritten to the one
 * it gives the new url; anything else is the producer's and is never touched
 * (../routes/production/sourcename). Every PRSH console receives the event, so a
 * second one's rename finds the old name gone and is dropped.
 */
export function followUrlWithName(inputName, url) {
    if (!url || !isPrshUrl(url)) return;
    const items = Object.values(useObsStore.getState().sceneItems).flat();
    const before = items.find(it => it.sourceName === inputName)?.url;
    const settings = useSettingsStore.getState() || {};
    const active = settings?.scoreboards?.active;
    const next = renameForUrl(inputName, before, url, {
        boards: Array.isArray(active) && active.length ? active : [1],
        mode: settings?.production?.side_labels,
        overlays: settings?.overlays,
    });
    if (!next) return;
    session.client?.call('SetInputName', { inputName, newInputName: next })
        .catch(() => { /* name taken, or another console got there first */ });
}

/*
 * A LOOK WAS RENAMED — every OBS source wearing it whose name is the one PRSH
 * gave it for the old look name takes the new one. Only for elements NAMED BY
 * THEIR LOOK (Info Text, Character Image), where the look's name is the
 * source's (`renameForLook`). ALL browser inputs, like the other passes: a
 * source in a scene nobody expanded must not keep the old name. A name the
 * producer typed in OBS is never touched.
 */
export async function renameSourcesForLook(lookId, from, to, gen = session.generation) {
    if (!session.client || !lookId || !to || from === to) return 0;
    let inputs;
    try {
        ({ inputs } = await session.client.call('GetInputList', { inputKind: 'browser_source' }));
    } catch {
        return 0;
    }
    const settings = useSettingsStore.getState() || {};
    const active = settings?.scoreboards?.active;
    const opts = { boards: Array.isArray(active) && active.length ? active : [1], mode: settings?.production?.side_labels };
    let moved = 0;
    for (const { inputName } of inputs || []) {
        if (gen !== session.generation) return moved;
        const url = (await inputSettingsFor(inputName, gen))?.url;
        if (!url || !isPrshUrl(url)) continue;
        let id = null;
        try { id = new URL(url).searchParams.get('look'); } catch { /* not a URL */ }
        if (id !== lookId) continue;
        const next = renameForLook(inputName, url, from, to, opts);
        if (!next) continue;
        try {
            await session.client.call('SetInputName', { inputName, newInputName: next });
            moved++;
        } catch { /* name taken, or another console got there first */ }
    }
    return moved;
}

/*
 * THE ONE-TIME RENAME PASS — every PRSH browser source still wearing a name in a
 * retired form ("Stat Bar — Side 1 1", "Scoreboard Small 2") gets today's
 * ("Stat Bar — Side 1 (Board 1)"). See `upgradeRetiredName`.
 *
 * Runs on every connect, and that is what "one-time" means here: it only ever
 * matches a retired form, so after the first pass there is nothing left for it
 * to do and a name the producer typed is never a candidate. ALL inputs, not the
 * mirrored scenes — a source in a scene nobody has expanded is exactly the one
 * that would otherwise keep its old name forever. One toast, only when
 * something moved.
 */
export async function upgradeRetiredNames(gen) {
    if (!session.client) return;
    let inputs;
    try {
        ({ inputs } = await session.client.call('GetInputList', { inputKind: 'browser_source' }));
    } catch {
        return;
    }
    const settings = useSettingsStore.getState() || {};
    const active = settings?.scoreboards?.active;
    const ctx = {
        boards: Array.isArray(active) && active.length ? active : [1],
        mode: settings?.production?.side_labels,
    };
    let renamed = 0;
    for (const { inputName } of inputs || []) {
        if (gen !== session.generation) return;
        const url = (await inputSettingsFor(inputName, gen))?.url;
        if (!url || !isPrshUrl(url)) continue;
        const next = upgradeRetiredName(inputName, url, ctx);
        if (!next) continue;
        try {
            // InputNameChanged moves the mirror and the settings cache.
            await session.client.call('SetInputName', { inputName, newInputName: next });
            renamed++;
        } catch { /* the new name is taken — leave this one as it is */ }
    }
    if (renamed && gen === session.generation) {
        notifications.show({
            color: 'green',
            message: `Renamed ${renamed} PRSH source${renamed === 1 ? '' : 's'} in OBS to name `
                + 'the side and board plainly — e.g. “Stat Bar — Side 1 (Board 2)”.',
        });
    }
}

/*
 * THE RETIRED-CANVAS PROMPT — every PRSH browser source still at a canvas its
 * element has since outgrown (`RETIRED_CANVASES`: the Stat Bar 452x118 and the
 * Stat Card 380x240, before their roster band).
 *
 * At the old resolution the page fits its taller canvas into the old box and
 * the whole card draws smaller. Whether to fix that is the PRODUCER's call — a
 * finished scene is theirs — so this asks, once, in one toast:
 *
 *   Resize     grows each source (`growBrowserSource`): it stays where and as
 *              big as it was on screen, a crop keeps showing the same area,
 *              and the new height opens underneath.
 *   Keep size  touches nothing, and is remembered in this browser (by source
 *              name AND size) so the question is not asked on every connect.
 *
 * Only a resolution EXACTLY at a retired size is a candidate, so a size set by
 * hand never is, and once resized there is nothing left to ask about.
 */
const KEPT_CANVASES = 'prsh.ui.production.keptCanvases';
const keptKey = (name, s) => `${name}@${s.width}x${s.height}`;
function readKept() {
    try {
        const v = JSON.parse(localStorage.getItem(KEPT_CANVASES) || '[]');
        return new Set(Array.isArray(v) ? v : []);
    } catch { return new Set(); }
}
function writeKept(set) {
    try { localStorage.setItem(KEPT_CANVASES, JSON.stringify([...set])); } catch { /* private window */ }
}
// A Keep size is an answer about a SOURCE, so it follows the source's name — or
// a rename would ask the question again on the next connect. Split on the LAST
// '@': a source name may hold one, the size never does.
export function renameKeptCanvases(from, to) {
    const kept = readKept();
    let moved = false;
    const next = new Set([...kept].map((k) => {
        const at = k.lastIndexOf('@');
        if (at < 0 || k.slice(0, at) !== from) return k;
        moved = true;
        return `${to}${k.slice(at)}`;
    }));
    if (moved) writeKept(next);
}

export async function upgradeRetiredCanvases(gen) {
    if (!session.client) return;
    let inputs;
    try {
        ({ inputs } = await session.client.call('GetInputList', { inputKind: 'browser_source' }));
    } catch {
        return;
    }
    const kept = readKept();
    const stale = [];
    for (const { inputName } of inputs || []) {
        if (gen !== session.generation) return;
        const settings = await inputSettingsFor(inputName, gen);
        const url = settings?.url;
        if (!url || !isPrshUrl(url)) continue;
        const next = upgradeRetiredCanvas(url, settings.width, settings.height);
        if (!next) continue;
        const from = { width: Number(settings.width), height: Number(settings.height) };
        if (kept.has(keptKey(inputName, from))) continue;
        stale.push({ inputName, from, to: { width: next.width, height: next.height } });
    }
    if (!stale.length || gen !== session.generation) return;

    const n = stale.length;
    const plural = n === 1 ? '' : 's';
    notifications.show({
        id: 'retired-canvases',
        color: 'yellow',
        autoClose: false,
        title: `Resize ${n} stat card source${plural} in OBS?`,
        // Short: sonner sets the two buttons BESIDE the text, so every word
        // here narrows the column the rest wraps into.
        message: 'They grew a roster row. Resize keeps each looking the same on screen.',
        action: {
            label: 'Resize',
            onClick: async () => {
                const failed = [];
                let done = 0;
                for (const s of stale) {
                    try {
                        await useObsStore.getState().growBrowserSource({
                            sourceName: s.inputName, from: s.from, width: s.to.width, height: s.to.height,
                        });
                        done++;
                    } catch {
                        failed.push(s.inputName);
                    }
                }
                if (done) {
                    notifications.show({
                        color: 'green',
                        message: `Resized ${done} source${done === 1 ? '' : 's'} — each draws where and as big as it did.`,
                    });
                }
                if (failed.length) {
                    notifications.show({
                        color: 'red',
                        message: `Couldn’t resize ${failed.join(', ')} — set its size in OBS Properties instead.`,
                    });
                }
            },
        },
        cancel: {
            label: 'Keep size',
            onClick: () => {
                const set = readKept();
                for (const s of stale) set.add(keptKey(s.inputName, s.from));
                writeKept(set);
            },
        },
    });
}
