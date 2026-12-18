/*
 * infotext-fields.js — what an Info Text source can say, and where each piece
 * comes from.
 *
 * Info Text is the Event Header's fields with no band around them: ONE line (or
 * a stack) of whichever competition facts a producer picks, drawn in its own
 * small source so it can sit anywhere in a scene — the competition's name in a
 * corner, name + phase over a camera, the bracket link on a break screen.
 *
 * EACH SOURCE IS A NAMED LOOK. The field list is an ordinary setting,
 * `overlays.infotext.fields` = `[{id, on, text, prefix}]` in draw order, so a
 * LOOK carries its own list beside its own font, size and alignment — and for
 * this element the look's NAME is the source's name: the rack titles a source
 * wearing "Bracket Link" as Bracket Link, and the Add picker offers each look
 * as a row of its own (server/api/v1/layouts.py `_info_text_layouts`). Main is
 * a source with no look. `text` overrides a field's source (blank falls back to
 * it) and `prefix` is a label drawn before the value ("Bracket:"). A look that
 * has not touched its fields follows Main's list.
 *
 * The SOURCES are shared with the Event Header — the same tournamentInfo keys,
 * the same bound-match Phase and Round — so a fact authored once on the
 * Competition tab or the Match desk reaches both. The two social handles are
 * typed on the Event Header; an Info Text field with no text of its own takes
 * the handle typed there, so the stream's account is entered once.
 *
 * Imports nothing, so the console (src/routes/production/stage/infotext.jsx)
 * imports it rather than restating it — the panel's readout and the overlay
 * cannot disagree about what a field draws.
 */

export const FIELDS = {
    competition: { label: 'Competition', where: 'Competition → Tournament info' },
    event: { label: 'Event', where: 'the loaded start.gg event' },
    phase: { label: 'Phase', where: 'the bound match, else Competition' },
    round: { label: 'Round', where: 'the bound match' },
    location: { label: 'Location', where: 'Competition → Tournament info' },
    dates: { label: 'Dates', where: 'Competition → Tournament info' },
    entrants: { label: 'Entrants', where: 'the loaded start.gg event' },
    organizers: { label: 'Organizers', where: 'Competition → Organizers' },
    commentary: { label: 'Commentators', where: 'the Commentary panel (casters switched on)' },
    bracket: { label: 'Bracket link', where: 'Competition → Bracket Link, else the start.gg event' },
    twitter: { label: 'Twitter / X', where: 'the Event Header’s Twitter field' },
    youtube: { label: 'YouTube', where: 'the Event Header’s YouTube field' },
    message: { label: 'Message', where: null },
};

export const FIELD_IDS = Object.keys(FIELDS);

// A new source says the competition's name and nothing else; every other field
// is in the list, switched off, ready to be turned on and moved.
export const DEFAULT_ON = new Set(['competition']);

const entry = (id, on, text = '', prefix = '') => ({ id, on, text, prefix });

/*
 * Known ids only, no duplicates, anything missing appended switched off. An
 * absent list is the default (competition on). Run by both runtimes on every
 * read, because a settings file is hand-editable and a look saved before a
 * field existed must still offer it.
 */
export function normalizeFields(raw) {
    const out = [];
    const seen = new Set();
    const list = Array.isArray(raw) ? raw : null;
    for (const e of list ?? []) {
        const id = e?.id;
        if (!FIELDS[id] || seen.has(id)) continue;
        seen.add(id);
        out.push(entry(id, e.on !== false, String(e.text ?? ''), String(e.prefix ?? '')));
    }
    for (const id of FIELD_IDS) {
        if (seen.has(id)) continue;
        out.push(entry(id, list ? false : DEFAULT_ON.has(id)));
    }
    return out;
}

const get = (obj, path) => {
    let v = obj;
    for (const k of path.split('.')) {
        if (v == null) return undefined;
        v = v[k];
    }
    return v;
};
const str = (v) => (v == null ? '' : String(v).trim());

// A handle typed on the Event Header, whichever band it sits in.
function eventHeaderText(settings, id) {
    const bands = get(settings, 'overlays.eventheader.bands') || {};
    for (const band of Object.values(bands)) {
        const hit = Array.isArray(band) ? band.find(e => e && e.id === id) : null;
        if (hit && str(hit.text)) return str(hit.text);
    }
    return '';
}

/*
 * A LIST field draws several names, and the overlay puts its accent separator
 * between them just as it does between fields ("MattGree ◆ Flatbread"), so it
 * hands over the parts rather than one string. Everywhere a single string is
 * wanted (the console's readouts) they are joined with LIST_JOIN.
 */
export const LIST_FIELDS = new Set(['organizers', 'commentary']);
export const LIST_JOIN = ' · ';

export function fieldParts(id, state) {
    const names = [];
    if (id === 'organizers') {
        const info = get(state, 'tournamentInfo') || {};
        for (let i = 0; i < 3; i += 1) {
            const v = str(info[`organizer_${i}_name`]);
            if (v) names.push(v);
        }
    } else if (id === 'commentary') {
        // The casters the Commentary panel has switched ON, in slot order — the
        // same `visible` the Commentary overlay honours, so the two agree on who
        // is on the desk. Four slots (server/commentary.py MAX_SLOTS).
        for (let i = 0; i < 4; i += 1) {
            const c = get(state, `commentary.${i}`);
            if (!c || c.visible === false) continue;
            const v = str(c.name);
            if (v) names.push(v);
        }
    }
    return names;
}

/**
 * What a field draws with no override of its own.
 *
 * @param id       a FIELDS id
 * @param state    the State tree (tournamentInfo, score, match, commentary)
 * @param sb       the board Phase and Round are read from
 * @param settings the Settings tree — only the two handles read it
 */
export function fieldSource(id, state, sb, settings) {
    const info = get(state, 'tournamentInfo') || {};
    const name = str(info.name);
    switch (id) {
        case 'competition': return name;
        case 'event': return str(info.event_name) || name;
        case 'location': return str(info.location);
        case 'dates': return str(info.date);
        case 'phase': {
            const m = get(state, `score.${sb}.match`);
            const fromMatch = m !== '' && m != null ? str(get(state, `match.${m}.phase`)) : '';
            return fromMatch || str(info.phase);
        }
        case 'round': return str(get(state, `score.${sb}.phase`));
        case 'entrants': {
            const n = str(info.entrants);
            return n ? `${n} entrants` : '';
        }
        case 'organizers': case 'commentary': return fieldParts(id, state).join(LIST_JOIN);
        // The typed public link (any site — Challonge, start.gg…) first, then
        // the loaded start.gg event. Drawn without its scheme: "start.gg/…" is
        // what a viewer types, and https:// is width spent on nothing.
        case 'bracket': return (str(info.bracket_url) || str(info.bracket_link)).replace(/^https?:\/\/(www\.)?/i, '').replace(/\/$/, '');
        case 'twitter': case 'youtube': return eventHeaderText(settings, id);
        default: return '';
    }
}

// One entry's drawn value: its override, else its source.
export const fieldValue = (e, state, sb, settings) =>
    str(e?.text) || fieldSource(e?.id, state, sb, settings);

/*
 * What a source will draw, in order: switched-on fields with something behind
 * them, each with its prefix. A field with nothing behind it is absent, not a
 * gap.
 */
export function drawnFields(entries, state, sb, settings) {
    return normalizeFields(entries)
        .filter(e => e.on)
        .map((e) => {
            const value = fieldValue(e, state, sb, settings);
            // Typed text replaces the list whole, so it is one part.
            const parts = LIST_FIELDS.has(e.id) && !str(e.text) ? fieldParts(e.id, state) : [value];
            return { id: e.id, prefix: str(e.prefix), value, parts };
        })
        .filter(f => f.value);
}
