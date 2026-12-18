import { describe, it, expect } from 'vitest';
import { containerSample } from '../../public/layout/lib/container-members.js';

/*
 * A container's demo/preview sample plays on the board (and side) its SCOPE
 * reads. It was always board 1, so a board-2 container's scorecard drew board
 * 1's per-board style (title, phase bar, score block) the moment demo mode went
 * on — the producer's own styling ignored exactly when they were checking it.
 */
describe('containerSample', () => {
    it('samples on the scope board, game and seeds alike', () => {
        const s = containerSample('c1', 'scorecard', null, 2);
        expect(s.state['production.feed.container.c1']).toMatchObject({ element: 'scorecard', scoreboard: 2 });
        expect(s.tokens).toEqual({ sb: 2 });
        // The seeds keep their {sb} token, resolved against `tokens` by OverlayBase.
        expect(Object.keys(s.settings)).toContain('overlays.scorecard.{sb}.phaseText');
    });

    it('samples a sided member as the given side', () => {
        const s = containerSample('c1~2', 'statscard', 2, 3);
        expect(s.state['production.feed.container.c1~2']).toMatchObject({ scoreboard: 3, team: 2 });
        expect(s.tokens).toEqual({ sb: 3, team: 2 });
    });

    it('with no scope keeps the member’s own default (board 1) and names no tokens', () => {
        const s = containerSample('c1', 'scorecard');
        expect(s.state['production.feed.container.c1']).toMatchObject({ scoreboard: 1 });
        expect(s.tokens).toBeUndefined();
    });
});
