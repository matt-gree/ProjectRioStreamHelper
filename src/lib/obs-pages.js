/*
 * obs-pages.js — which PRSH browser sources in OBS have no page behind them.
 *
 * A browser source that tries to load while PRSH is not listening lands on
 * Chromium's network error page (`chrome-error://chromewebdata/`), and OBS's
 * browser source never retries a failed top-level load: the producer saw a
 * blank source until they pressed Refresh on it in OBS. It happens whenever
 * OBS loads a source in a moment PRSH is down — OBS opened before PRSH, a PRSH
 * restart or update, and every SHOW of an animated source (they carry
 * `shutdown`, so each show is a fresh load) while PRSH is down. The page never
 * arrived, so nothing in the overlay runtime can help.
 *
 * What the server can say is which pages DID arrive: every overlay inside OBS
 * registers its path + query on its socket (server/overlay_pages.py). This is
 * the comparison — the pure half of `reloadDeadSources`
 * (src/context/obs-source-passes.js), which supplies the inputs and reloads
 * what this names.
 */

// Layouts that hand off to another page on load, so the page that registers
// is not the URL OBS holds. Each maps to the page it lands on and the flag it
// adds (see public/layout/bracket/{winners,losers}_only.html).
const REDIRECTS = {
    '/layout/bracket/winners_only.html': ['/layout/bracket/index.html', 'winners_only'],
    '/layout/bracket/losers_only.html': ['/layout/bracket/index.html', 'losers_only'],
};

/*
 * The identity of an overlay page: path + query, params sorted, the LAN PIN's
 * `key` dropped (it is an access token, not part of what the page draws).
 * Host and scheme are not part of it — OBS may say 127.0.0.1 where the page
 * reports nothing at all. Null for anything that is not an overlay page.
 */
export function pageKey(url) {
    let u;
    try {
        u = new URL(url, 'http://prsh.invalid');
    } catch {
        return null;
    }
    let path = u.pathname;
    if (!path.startsWith('/layout/') || !path.endsWith('.html')) return null;
    const params = new URLSearchParams(u.search);
    params.delete('key');
    const redirect = REDIRECTS[path];
    if (redirect) {
        path = redirect[0];
        params.set(redirect[1], 'true');
    }
    params.sort();
    const q = params.toString();
    return q ? `${path}?${q}` : path;
}

// The port a URL names, as a number ('' means the scheme's default).
function portOf(url) {
    try {
        const u = new URL(url);
        return Number(u.port || (u.protocol === 'https:' ? 443 : 80));
    } catch {
        return null;
    }
}

/*
 * `inputs`: [{ inputName, url, shutdown, showing }] — every PRSH browser input.
 * `pages`: the live OBS pages the server reports. `port`: PRSH's port.
 *
 * Which inputs SHOULD have a page: one without `shutdown` always does (OBS
 * keeps its browser for the life of the source), one with `shutdown` only
 * while it is showing somewhere (OBS destroys the browser when it is not, and
 * the next show is a fresh load that can only succeed now PRSH is up). An input
 * on another port is some other server's, and is the address repair's business.
 *
 * Counted per page identity, because two inputs can share one URL: when fewer
 * pages answer than inputs expect one, every input with that URL is named —
 * which of the two is the dead one is not knowable from here, and reloading a
 * live page costs one blink where leaving a dead one costs a blank source.
 */
export function deadSources(inputs, pages, port) {
    const live = new Map();
    for (const p of pages || []) {
        const k = pageKey(p);
        if (k) live.set(k, (live.get(k) || 0) + 1);
    }
    const expected = new Map();
    for (const input of inputs || []) {
        if (input.shutdown && !input.showing) continue;
        if (port != null && portOf(input.url) !== Number(port)) continue;
        const k = pageKey(input.url);
        if (!k) continue;
        if (!expected.has(k)) expected.set(k, []);
        expected.get(k).push(input.inputName);
    }
    const dead = [];
    for (const [k, names] of expected) {
        if ((live.get(k) || 0) < names.length) dead.push(...names);
    }
    return dead;
}
