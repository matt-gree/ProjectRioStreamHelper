import { describe, it, expect } from 'vitest';
import { resolveCharacter, resolveBadge, artChain } from '../../public/layout/lib/charimage-mount.js';

const board = (player, extra = {}) => ({ score: { 2: { player, ...extra } } });

describe('resolveCharacter', () => {
    it('reads the side’s captain BY INDEX — the draft pick or the live captain', () => {
        // Draft: the Match projector writes the pick into slot 0, index 0.
        expect(resolveCharacter(board({ 1: { rio_captainIndex: 0, character: { 0: { name: 'Mario' } } } }), 2, { side: '1' }))
            .toEqual({ name: 'Mario', side: 1 });
        // Live: the feed's real nine and real captain index.
        const live = board({ 2: { rio_captainIndex: 3, character: { 0: { name: 'Goomba' }, 3: { name: 'Bowser' } } } });
        expect(resolveCharacter(live, 2, { subject: 'captain', side: 2 })).toEqual({ name: 'Bowser', side: 2 });
    });
    it('is nobody when the side has no captain yet', () => {
        expect(resolveCharacter(board({}), 2, { side: '1' })).toEqual({ name: '', side: 1 });
    });
    it('a hand pick has a name and no side', () => {
        expect(resolveCharacter(board({}), 2, { subject: 'manual', character: 'Yoshi' })).toEqual({ name: 'Yoshi', side: null });
    });
});

describe('resolveBadge', () => {
    const draft = board({ 1: { port: 0 }, 2: { port: 3 } });
    it('is off unless asked for, and needs a side', () => {
        expect(resolveBadge(draft, 2, {}, 1)).toBeNull();
        expect(resolveBadge(draft, 2, { portBadge: 'always' }, null)).toBeNull();
    });
    it('labels the 0-based port as P1–P4', () => {
        expect(resolveBadge(draft, 2, { portBadge: 'always' }, 1)).toEqual({ port: 0, text: 'P1' });
        expect(resolveBadge(draft, 2, { portBadge: 'draft' }, 2)).toEqual({ port: 3, text: 'P4' });
    });
    it('Draft Only steps down once a game is on the board — but not for a restored one', () => {
        const live = board({ 1: { port: 0 } }, { game_id: '123' });
        expect(resolveBadge(live, 2, { portBadge: 'draft' }, 1)).toBeNull();
        expect(resolveBadge(live, 2, { portBadge: 'always' }, 1)).toEqual({ port: 0, text: 'P1' });
        const restored = board({ 1: { port: 0 } }, { game_id: '123', restored: true });
        expect(resolveBadge(restored, 2, { portBadge: 'draft' }, 1)).toEqual({ port: 0, text: 'P1' });
    });
    it('draws nothing for a side with no port', () => {
        expect(resolveBadge(board({ 1: { port: null } }), 2, { portBadge: 'always' }, 1)).toBeNull();
    });
});

describe('artChain', () => {
    it('falls from the captain render to the full body to the portrait', () => {
        expect(artChain('captain')).toEqual(['captain', 'render', 'icon']);
        expect(artChain('render')).toEqual(['render', 'icon']);
        expect(artChain('icon')).toEqual(['icon']);
        expect(artChain('nonsense')).toEqual(['captain', 'render', 'icon']);
    });
});
