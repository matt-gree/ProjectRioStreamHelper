import { describe, it, expect } from 'vitest';
import { normalizeFields, fieldSource, drawnFields, FIELD_IDS } from '../../public/layout/lib/infotext-fields.js';

const STATE = {
    tournamentInfo: {
        name: 'Slice 2026', event_name: 'MSB Singles', phase: 'Pools', entrants: '48',
        bracket_link: 'https://www.start.gg/tournament/slice/', organizer_0_name: 'A', organizer_2_name: 'C',
    },
    score: { 1: { match: 3, phase: 'Winners Final' } },
    commentary: { 0: { name: 'MattGree', visible: true }, 1: { name: 'Hidden', visible: false }, 2: { name: 'Flatbread', visible: true } },
    match: { 3: { phase: 'Top 8' } },
};
const SETTINGS = { overlays: { eventheader: { bands: { footer: [{ id: 'twitter', on: true, text: '@NNL' }] } } } };

describe('Info Text fields', () => {
    it('defaults to the competition name alone, every other field offered and off', () => {
        const f = normalizeFields(undefined);
        expect(f.map(e => e.id)).toEqual(FIELD_IDS);
        expect(f.filter(e => e.on).map(e => e.id)).toEqual(['competition']);
    });

    it('keeps a stored order, drops unknown and duplicate ids, appends the rest off', () => {
        const f = normalizeFields([{ id: 'phase' }, { id: 'nope' }, { id: 'competition', on: false }, { id: 'phase' }]);
        expect(f.slice(0, 2)).toEqual([
            { id: 'phase', on: true, text: '', prefix: '' },
            { id: 'competition', on: false, text: '', prefix: '' },
        ]);
        expect(f.slice(2).every(e => !e.on)).toBe(true);
        expect(f).toHaveLength(FIELD_IDS.length);
    });

    it('reads the shared sources the Event Header reads, plus the new ones', () => {
        const src = (id) => fieldSource(id, STATE, 1, SETTINGS);
        expect(src('phase')).toBe('Top 8');
        expect(src('round')).toBe('Winners Final');
        expect(src('entrants')).toBe('48 entrants');
        expect(src('organizers')).toBe('A · C');
        expect(src('bracket')).toBe('start.gg/tournament/slice');
        // A typed link on any site wins over the loaded start.gg event.
        const typed = { ...STATE, tournamentInfo: { ...STATE.tournamentInfo, bracket_url: 'https://challonge.com/nnl26' } };
        expect(fieldSource('bracket', typed, 1, SETTINGS)).toBe('challonge.com/nnl26');
        // A handle typed once on the Event Header.
        expect(src('twitter')).toBe('@NNL');
        expect(src('youtube')).toBe('');
    });

    it('draws on fields with something behind them, override and prefix included', () => {
        const out = drawnFields([
            { id: 'competition', on: true, text: 'SLICE' },
            { id: 'bracket', on: true, prefix: 'Bracket:' },
            { id: 'youtube', on: true },
            { id: 'phase', on: false },
        ], STATE, 1, SETTINGS);
        expect(out).toEqual([
            { id: 'competition', prefix: '', value: 'SLICE', parts: ['SLICE'] },
            { id: 'bracket', prefix: 'Bracket:', value: 'start.gg/tournament/slice', parts: ['start.gg/tournament/slice'] },
        ]);
    });


    it('lists the commentators who are switched on, as parts the overlay separates', () => {
        expect(fieldSource('commentary', STATE, 1, SETTINGS)).toBe('MattGree · Flatbread');
        const [f] = drawnFields([{ id: 'commentary', on: true, prefix: 'Commentary:' }], STATE, 1, SETTINGS);
        expect(f.prefix).toBe('Commentary:');
        expect(f.parts).toEqual(['MattGree', 'Flatbread']);
        // Typed text replaces the list whole.
        const [t] = drawnFields([{ id: 'commentary', on: true, text: 'The usual suspects' }], STATE, 1, SETTINGS);
        expect(t.parts).toEqual(['The usual suspects']);
    });
});
