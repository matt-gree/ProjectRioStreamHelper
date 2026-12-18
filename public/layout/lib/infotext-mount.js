/*
 * infotext-mount.js — Info Text: chosen competition facts as plain text.
 *
 * What it draws is `overlays.infotext.fields` (see infotext-fields.js), so a
 * source wearing a LOOK draws that look's list — which is how one element is
 * the competition name in one source and the bracket link in another.
 *
 * SIZED LIKE THE PLAYER NAME, not like the Event Header: `fontSize` is the type
 * size in px, and the source's own box is a ceiling — the text shrinks to fit
 * it and never grows, so two sources set to 40 draw at 40 however they were
 * dragged, until one of them physically cannot hold it.
 *
 *   const it = mountInfoText({ host, sb });
 *   it.update(OverlayBase.state, OverlayBase.settings);
 *
 * Requires overlay-base.js (OverlayBase).
 */

import { socialMark } from './social-marks.js';
import { injectStyle } from './mount-utils.js';
import { drawnFields } from './infotext-fields.js';

const PAD = 0.1;   // of the type size, each side — room for the border and shadow

const CSS = `
.it-root {
  position: absolute; inset: 0; overflow: hidden;
  display: flex; flex-direction: column; justify-content: center;
  font-family: var(--font-display, 'Rajdhani', 'Arial Narrow', sans-serif);
  color: var(--text-primary, #ffffff);
}
.it-root, .it-root * { box-sizing: border-box; margin: 0; padding: 0; }
.it-root[data-align="left"] { align-items: flex-start; }
.it-root[data-align="center"] { align-items: center; }
.it-root[data-align="right"] { align-items: flex-end; }
.it-plate {
  display: inline-flex; flex-direction: column;
  padding: calc(var(--it-size, 40px) * ${PAD}) calc(var(--it-size, 40px) * ${PAD * 3});
  border-radius: calc(var(--it-size, 40px) * 0.2);
  max-width: none;
}
.it-plate.it-bar { background: var(--card-bg, rgba(0,0,0,0.72)); }
.it-root[data-align="left"] .it-plate { align-items: flex-start; }
.it-root[data-align="center"] .it-plate { align-items: center; }
.it-root[data-align="right"] .it-plate { align-items: flex-end; }
.it-line {
  display: flex; align-items: baseline; white-space: nowrap;
  gap: calc(var(--it-size, 40px) * 0.45);
  font-size: var(--it-size, 40px);
  line-height: 1.2;
  font-weight: 700;
  letter-spacing: calc(0.01em + var(--it-letter-spacing, 0px));
  filter: drop-shadow(0 0 var(--text-shadow-blur, 0px) var(--text-shadow-color, transparent));
  -webkit-text-stroke: var(--text-stroke-width, 0px) var(--text-stroke-color, transparent);
  paint-order: stroke fill;
}
.it-root[data-upper="1"] .it-line { text-transform: uppercase; }
.it-prefix { color: var(--accent, #f59f00); margin-right: 0.3em; }
.it-sep { color: var(--accent, #f59f00); font-size: 0.5em; align-self: center; opacity: 0.9; }
/* Between the names of a list field, inside one field's span (no flex gap there). */
.it-field > .it-sep { display: inline-block; margin: 0 0.9em; vertical-align: 0.35em; }
.it-mark {
  width: 0.82em; height: 0.82em; display: inline-block;
  vertical-align: baseline; margin-right: 0.3em; transform: translateY(0.07em);
}
`;

function sepNode(sep) {
    const d = document.createElement('span');
    d.className = 'it-sep';
    d.textContent = sep;
    return d;
}

// One field: its prefix, a platform mark for a handle, then its value — or, for
// a list field (Commentators, Organizers), each name with the separator between.
function fieldNode(f, sep) {
    const span = document.createElement('span');
    span.className = 'it-field';
    if (f.prefix) {
        const p = document.createElement('span');
        p.className = 'it-prefix';
        p.textContent = f.prefix;
        span.appendChild(p);
    }
    const mark = socialMark(f.id, 'it-mark');
    if (mark) span.appendChild(mark);
    const parts = f.parts?.length ? f.parts : [f.value];
    parts.forEach((v, i) => {
        if (i > 0) {
            if (sep) span.appendChild(sepNode(sep));
            else span.appendChild(document.createTextNode(', '));
        }
        span.appendChild(document.createTextNode(v));
    });
    return span;
}

export function mountInfoText({ host, sb = 1 }) {
    injectStyle('infotext-mount-css', CSS);
    const SCOREBOARD = Number(sb) || 1;

    const root = document.createElement('div');
    root.className = 'it-root';
    const plate = document.createElement('div');
    plate.className = 'it-plate';
    root.appendChild(plate);
    host.appendChild(root);

    let asked = 40;

    // Shrink, never grow: the requested size unless this box cannot hold it.
    function fit() {
        root.style.setProperty('--it-size', `${asked}px`);
        if (!plate.childNodes.length) return;
        const w = root.clientWidth || window.innerWidth;
        const h = root.clientHeight || window.innerHeight;
        const nw = plate.scrollWidth;
        const nh = plate.scrollHeight;
        if (!nw || !nh || !w || !h) return;
        const k = Math.min(1, w / nw, h / nh);
        if (k < 0.999) root.style.setProperty('--it-size', `${(asked * k).toFixed(2)}px`);
    }

    let ro = null;
    if (typeof ResizeObserver === 'function') {
        ro = new ResizeObserver(() => fit());
        ro.observe(root);
    }
    const onFonts = () => fit();
    if (document.fonts) {
        document.fonts.addEventListener('loadingdone', onFonts);
        document.fonts.ready.then(onFonts).catch(() => {});
    }

    function update(state, settings) {
        OverlayBase.applyDesignSettings('infotext');
        const s = (key, def) => OverlayBase.deepGet(settings, `overlays.infotext.${key}`, def);

        asked = Number(s('fontSize', 40)) || 40;
        const spacing = Number(s('letterSpacing', 0));
        root.style.setProperty('--it-letter-spacing', `${Number.isFinite(spacing) ? spacing : 0}px`);
        root.dataset.align = ['left', 'center', 'right'].includes(s('align', 'center')) ? s('align', 'center') : 'center';
        root.dataset.upper = OverlayBase.settingOn(s('uppercase', false), false) ? '1' : '0';
        plate.classList.toggle('it-bar', s('bgStyle', 'none') === 'bar');

        const fields = drawnFields(s('fields', null), state, SCOREBOARD, settings);
        const stack = s('arrange', 'line') === 'stack';
        const sep = String(s('separator', '◆') ?? '');

        plate.innerHTML = '';
        if (stack) {
            for (const f of fields) {
                const line = document.createElement('div');
                line.className = 'it-line';
                line.appendChild(fieldNode(f, sep));
                plate.appendChild(line);
            }
        } else if (fields.length) {
            const line = document.createElement('div');
            line.className = 'it-line';
            fields.forEach((f, i) => {
                if (i > 0 && sep) line.appendChild(sepNode(sep));
                line.appendChild(fieldNode(f, sep));
            });
            plate.appendChild(line);
        }
        plate.hidden = fields.length === 0;
        OverlayBase.setBlank?.(fields.length ? null : 'every field is off or empty', 'Info Text');
        fit();
    }

    function dispose() {
        if (ro) ro.disconnect();
        if (document.fonts) document.fonts.removeEventListener('loadingdone', onFonts);
        root.remove();
    }

    return {
        update,
        dispose,
        shouldRender: (key) => key.startsWith('tournamentInfo.')
            || key === `score.${SCOREBOARD}.match`
            || key === `score.${SCOREBOARD}.phase`
            || key.startsWith('match.')
            || key.startsWith('commentary.'),
        shouldRenderSettings: (key) => key.startsWith('overlays.'),
    };
}
