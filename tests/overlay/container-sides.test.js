/*
 * PER-SIDE CONTAINERS: one definition, two sources. The feed id each side
 * reads, and side 2's mirrored positions. The server's half is
 * `container_instances` in server/automations.py (tests/unit/test_automations.py).
 */
import { describe, it, expect } from 'vitest';
import {
    feedIdOf, feedIdsOf, looksForSide, mirrorOffset, offsetsForSide, parseFeedId, wornLooks,
} from '../../public/layout/lib/container-sides.js';

const single = { members: ['statsbar'] };
const paired = { members: ['statsbar'], perSide: true, offsets: {
    statsbar: { anchor: 'bottom-left', x: 12, y: -4 },
} };

describe('feed ids', () => {
    it('keeps a single-sided container on its plain id', () => {
        expect(feedIdOf('stats', single, 2)).toBe('stats');
        expect(feedIdsOf('stats', single)).toEqual(['stats']);
    });

    it('gives a per-side container one id per side, side 1 when unnamed', () => {
        expect(feedIdOf('stats', paired, 2)).toBe('stats~2');
        expect(feedIdOf('stats', paired, null)).toBe('stats~1');
        expect(feedIdsOf('stats', paired)).toEqual(['stats~1', 'stats~2']);
    });

    it('reads a feed id back', () => {
        expect(parseFeedId('stats~2')).toEqual({ id: 'stats', team: 2 });
        expect(parseFeedId('stats')).toEqual({ id: 'stats', team: null });
        expect(parseFeedId('my-stats~9')).toEqual({ id: 'my-stats~9', team: null });
    });
});

describe('mirrored positions', () => {
    it('flips left and right, and the horizontal nudge', () => {
        expect(mirrorOffset({ anchor: 'bottom-left', x: 12, y: -4 }))
            .toEqual({ anchor: 'bottom-right', x: -12, y: -4 });
        expect(mirrorOffset({ anchor: 'top', x: 0, y: 3 })).toEqual({ anchor: 'top', x: -0, y: 3 });
    });

    it('mirrors side 2 only, and only while the container mirrors', () => {
        expect(offsetsForSide(paired, 1)).toBe(paired.offsets);
        expect(offsetsForSide(paired, 2).statsbar).toEqual({ anchor: 'bottom-right', x: -12, y: -4 });
        expect(offsetsForSide(single, 2)).toBeNull();
    });

    it('draws side 2 where it was put once it stops mirroring, else as side 1', () => {
        const own = { anchor: 'top', x: 0, y: 8 };
        expect(offsetsForSide({ ...paired, mirror: false }, 2)).toEqual(paired.offsets);
        expect(offsetsForSide({ ...paired, mirror: false, side2: { offsets: { statsbar: own } } }, 2).statsbar).toEqual(own);
        // Mirroring ignores side 2's own (kept for when it stops).
        expect(offsetsForSide({ ...paired, side2: { offsets: { statsbar: own } } }, 2).statsbar.anchor).toBe('bottom-right');
    });
});

describe('looks per side', () => {
    const def = { ...paired, looks: { statsbar: 'ka' }, side2: { looks: { statsbar: 'kb' } } };

    it('reads each side\'s own', () => {
        expect(looksForSide(def, 1)).toEqual({ statsbar: 'ka' });
        expect(looksForSide(def, 2)).toEqual({ statsbar: 'kb' });
        expect(looksForSide({ ...def, perSide: false }, 2)).toEqual({ statsbar: 'ka' });
        expect(looksForSide(undefined, 1)).toEqual({});
    });

    it('lists every look worn, side 2 only when per side', () => {
        expect(wornLooks(def)).toEqual([
            { member: 'statsbar', look: 'ka', team: 1 }, { member: 'statsbar', look: 'kb', team: 2 },
        ]);
        expect(wornLooks({ ...def, perSide: false })).toEqual([{ member: 'statsbar', look: 'ka', team: null }]);
    });
});
