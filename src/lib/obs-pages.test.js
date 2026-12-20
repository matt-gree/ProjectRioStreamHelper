import { describe, it, expect } from 'vitest';
import { deadSources, pageKey } from './obs-pages';

// Which PRSH sources in OBS have no page behind them — the ones sitting on
// Chromium's error page because they loaded while PRSH was down.
describe('pageKey', () => {
    it('is path + sorted query, whatever host or param order OBS holds', () => {
        expect(pageKey('http://127.0.0.1:5260/layout/scoreboard1/roster.html?team=1&scoreboard=1'))
            .toBe(pageKey('/layout/scoreboard1/roster.html?scoreboard=1&team=1'));
        expect(pageKey('http://localhost:5260/layout/eventheader/eventheader.html'))
            .toBe('/layout/eventheader/eventheader.html');
    });

    it('drops the LAN PIN key and the fragment', () => {
        expect(pageKey('http://192.168.1.4:5260/layout/schedule/schedule.html?key=abc#x'))
            .toBe('/layout/schedule/schedule.html');
    });

    it('follows the bracket pages that redirect on load', () => {
        expect(pageKey('http://127.0.0.1:5260/layout/bracket/winners_only.html?phase=2'))
            .toBe(pageKey('/layout/bracket/index.html?winners_only=true&phase=2'));
    });

    it('is null for anything that is not an overlay page', () => {
        expect(pageKey('http://127.0.0.1:5260/gc/?port=1')).toBeNull();
        expect(pageKey('http://127.0.0.1:5260/layout/lib/overlay-base.js')).toBeNull();
        expect(pageKey('not a url at all ::')).toBeNull();
    });
});

describe('deadSources', () => {
    const at = (path) => `http://127.0.0.1:5260${path}`;
    const input = (inputName, path, extra = {}) => ({ inputName, url: at(path), shutdown: false, showing: false, ...extra });

    it('names a resident source with no live page, and nothing that has one', () => {
        const inputs = [
            input('Roster 1', '/layout/scoreboard1/roster.html?team=1&scoreboard=1'),
            input('Schedule', '/layout/schedule/schedule.html'),
        ];
        const pages = ['/layout/scoreboard1/roster.html?scoreboard=1&team=1'];
        expect(deadSources(inputs, pages, 5260)).toEqual(['Schedule']);
    });

    it('names every PRSH source when no page loaded at all — OBS opened before PRSH', () => {
        const inputs = [input('A', '/layout/a/a.html'), input('B', '/layout/b/b.html')];
        expect(deadSources(inputs, [], 5260)).toEqual(['A', 'B']);
    });

    it('expects a page from a shutdown source only while it is showing', () => {
        const inputs = [
            input('Commentary', '/layout/commentary/commentary.html', { shutdown: true, showing: true }),
            input('Matchup', '/layout/matchup/matchup.html', { shutdown: true, showing: false }),
        ];
        expect(deadSources(inputs, [], 5260)).toEqual(['Commentary']);
    });

    it('counts pages per URL, so a shared URL with one page short names both inputs', () => {
        const inputs = [input('PN', '/layout/scoreboard1/playername.html?team=1'), input('PN 2', '/layout/scoreboard1/playername.html?team=1')];
        expect(deadSources(inputs, ['/layout/scoreboard1/playername.html?team=1'], 5260)).toEqual(['PN', 'PN 2']);
        expect(deadSources(inputs, ['/layout/scoreboard1/playername.html?team=1', '/layout/scoreboard1/playername.html?team=1'], 5260)).toEqual([]);
    });

    it('leaves a source on another port alone — some other server, or the address repair\'s job', () => {
        const inputs = [{ inputName: 'Other', url: 'http://127.0.0.1:5299/layout/a/a.html', shutdown: false, showing: false }];
        expect(deadSources(inputs, [], 5260)).toEqual([]);
    });
});
