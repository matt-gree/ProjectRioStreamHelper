/*
 * charimage-mount.js — Character Image: one character's art as its own source.
 *
 * The image counterpart of Info Text. WHO it draws is a setting, so each named
 * LOOK is a source of its own ("Side 1 Captain", "Mario Render"), exactly as an
 * Info Text look is "Bracket Link":
 *
 *   subject    captain | manual
 *   side       1 | 2            — whose captain (subject = captain)
 *   character  an MSB name      — subject = manual
 *   art        captain | render | icon
 *              captain  the captain render pack (game_assets/msb/captains/),
 *                       falling back to the full-body render for a character
 *                       that is not one of the twelve captains
 *              render   the full-body render (msb/characters/)
 *              icon     the square portrait (msb/characterIcons/)
 *   flip       mirror horizontally (a render faces one way; side 2 may want the other)
 *   anchor     center | bottom
 *   portBadge  off | draft | always — "P1".."P4" in that controller port's
 *              colour, for the side's port (subject = captain only: a hand-
 *              picked character has no side and so no port)
 *   badgeCorner, badgeSize
 *
 * THE CAPTAIN IS THE BOARD'S, by index — `character.{rio_captainIndex}.name` —
 * which answers both halves of a night: during the DRAFT the Match projector
 * writes the fixture's captain pick there (slot 0, index 0, only while no game
 * is on the board), and once a game is live the feed writes the real nine and
 * the real captain index. So a captain picked on the Match desk appears the
 * moment the match is on the board, and the source keeps following once the
 * game starts. The port is the board's too (`player.{T}.port`, 0-based — the
 * fixture's pick before a game, the real pad during one).
 *
 * "Draft" for the badge is: no game on the board (`game_id` empty), or one
 * restored from a previous session (`restored`) — the same states in which the
 * projector's picks are what the board holds.
 *
 * PRSH ships no MSB art; a missing file falls down the chain and, at the end,
 * blanks the source rather than drawing a broken image.
 *
 * Requires overlay-base.js (OverlayBase).
 */

import { injectStyle } from './mount-utils.js';
import { portColor, ensurePortPalette, inkOn } from './port-colors.js';

const CSS = `
.ci-root { position: absolute; inset: 0; overflow: hidden; }
.ci-img {
  position: absolute; inset: 0; width: 100%; height: 100%;
  object-fit: contain; object-position: 50% 50%;
}
.ci-root[data-anchor="bottom"] .ci-img { object-position: 50% 100%; }
.ci-root[data-flip="1"] .ci-img { transform: scaleX(-1); }
.ci-badge {
  position: absolute;
  min-width: calc(var(--ci-badge, 48px) * 1.5); height: var(--ci-badge, 48px);
  padding: 0 calc(var(--ci-badge, 48px) * 0.25);
  border-radius: calc(var(--ci-badge, 48px) * 0.22);
  display: flex; align-items: center; justify-content: center;
  font-family: var(--font-display, 'Rajdhani', 'Arial Narrow', sans-serif);
  font-weight: 700; font-size: calc(var(--ci-badge, 48px) * 0.62); line-height: 1;
  letter-spacing: 0.02em;
  box-shadow: 0 2px 8px rgba(0,0,0,0.45);
}
.ci-badge[hidden] { display: none; }
.ci-badge[data-corner="topLeft"]     { top: 4%; left: 4%; }
.ci-badge[data-corner="topRight"]    { top: 4%; right: 4%; }
.ci-badge[data-corner="bottomLeft"]  { bottom: 4%; left: 4%; }
.ci-badge[data-corner="bottomRight"] { bottom: 4%; right: 4%; }
`;

const ARTS = new Set(['captain', 'render', 'icon']);
const CORNERS = new Set(['topLeft', 'topRight', 'bottomLeft', 'bottomRight']);
const FOLDER = { captain: 'captains', render: 'characters', icon: 'characterIcons' };
// What each art falls back to when the pack has no file for this character.
const CHAIN = { captain: ['captain', 'render', 'icon'], render: ['render', 'icon'], icon: ['icon'] };

/**
 * Who the source draws and on which side — `{ name, side }`, name '' for
 * nobody. Pure over the State tree, so the console can ask the same question.
 */
export function resolveCharacter(state, sb, s) {
    const g = (obj, path, def) => {
        let v = obj;
        for (const k of String(path).split('.')) { if (v == null) return def; v = v[k]; }
        return v ?? def;
    };
    if ((s.subject ?? 'captain') === 'manual') {
        return { name: String(s.character ?? '').trim(), side: null };
    }
    const side = Number(s.side) === 2 ? 2 : 1;
    const base = `score.${sb}.player.${side}`;
    const idx = g(state, `${base}.rio_captainIndex`, null);
    const name = idx === null || idx === '' ? '' : String(g(state, `${base}.character.${idx}.name`, '') || '').trim();
    return { name, side };
}

/** The port badge's text and port, or null when it should not draw. */
export function resolveBadge(state, sb, s, side) {
    const mode = s.portBadge ?? 'off';
    if (mode === 'off' || !side) return null;
    const g = (path) => String(path).split('.').reduce((o, k) => (o == null ? o : o[k]), state);
    if (mode === 'draft') {
        const live = !!g(`score.${sb}.game_id`) && !g(`score.${sb}.restored`);
        if (live) return null;
    }
    const port = g(`score.${sb}.player.${side}.port`);
    if (!Number.isInteger(port) || port < 0 || port > 3) return null;
    return { port, text: `P${port + 1}` };
}

export function artChain(art) {
    return CHAIN[ARTS.has(art) ? art : 'captain'];
}

export function mountCharImage({ host, sb = 1 }) {
    injectStyle('charimage-mount-css', CSS);
    const SCOREBOARD = Number(sb) || 1;

    const root = document.createElement('div');
    root.className = 'ci-root';
    const img = document.createElement('img');
    img.className = 'ci-img';
    img.alt = '';
    img.hidden = true;
    const badge = document.createElement('div');
    badge.className = 'ci-badge';
    badge.hidden = true;
    root.append(img, badge);
    host.appendChild(root);

    // The URLs still to try for the current character, best first.
    let queue = [];
    let shownKey = '';
    img.addEventListener('error', () => {
        const next = queue.shift();
        if (next) { img.src = next; return; }
        img.hidden = true;
        img.removeAttribute('src');
        OverlayBase.setBlank?.('the asset pack has no art for this character', 'Character Image');
    });
    img.addEventListener('load', () => { img.hidden = false; OverlayBase.setBlank?.(null, 'Character Image'); });

    async function update(state, settings) {
        const s = OverlayBase.deepGet(settings, 'overlays.charimage', {}) || {};
        await ensurePortPalette();

        root.dataset.anchor = s.anchor === 'bottom' ? 'bottom' : 'center';
        root.dataset.flip = OverlayBase.settingOn(s.flip, false) ? '1' : '0';

        const { name, side } = resolveCharacter(state, SCOREBOARD, s);
        const id = name ? OverlayBase.charId(name) : undefined;
        const chain = artChain(s.art);
        const key = `${id}|${chain.join(',')}`;
        if (id === undefined) {
            queue = [];
            shownKey = '';
            img.hidden = true;
            img.removeAttribute('src');
            OverlayBase.setBlank?.(
                (s.subject ?? 'captain') === 'manual'
                    ? 'no character picked'
                    : `side ${side} has no captain on this board yet`,
                'Character Image',
            );
        } else if (key !== shownKey) {
            shownKey = key;
            const urls = chain.map(a => `${OverlayBase.BASE_URL}/game_assets/msb/${FOLDER[a]}/${id}.png`);
            img.src = urls[0];
            queue = urls.slice(1);
        }

        const b = id === undefined ? null : resolveBadge(state, SCOREBOARD, s, side);
        if (b) {
            const color = portColor(b.port) || 'var(--accent, #f59f00)';
            badge.textContent = b.text;
            badge.style.background = color;
            badge.style.color = portColor(b.port) ? inkOn(color) : '#fff';
            badge.dataset.corner = CORNERS.has(s.badgeCorner) ? s.badgeCorner : 'topLeft';
            const size = Number(s.badgeSize);
            root.style.setProperty('--ci-badge', `${Number.isFinite(size) && size > 0 ? size : 48}px`);
            badge.hidden = false;
        } else {
            badge.hidden = true;
        }
    }

    function dispose() { root.remove(); }

    return {
        update,
        dispose,
        shouldRender: (key) => key.startsWith(`score.${SCOREBOARD}.`),
        shouldRenderSettings: (key) => key.startsWith('overlays.'),
    };
}
