import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('obs-websocket-js', () => ({ default: class {}, EventSubscription: { All: 0, SceneItemTransformChanged: 0 } }));

const { session } = await import('./obs-session');
const { reloadDeadSources, resetDeadSourceReloads } = await import('./obs-source-passes');
const { notifications } = await import('../lib/notify');

// The reload pass end to end against a fake OBS: a source that loaded while
// PRSH was down (no page registered) is refreshed; a healthy one is not.
function fakeObs(inputs, active = {}) {
    const calls = [];
    session.client = {
        call: vi.fn(async (req, args) => {
            calls.push([req, args]);
            if (req === 'GetInputList') return { inputs: Object.keys(inputs).map(inputName => ({ inputName })) };
            if (req === 'GetInputSettings') return { inputSettings: inputs[args.inputName] };
            if (req === 'GetSourceActive') return { videoActive: false, videoShowing: !!active[args.sourceName] };
            if (req === 'PressInputPropertiesButton') return {};
            throw new Error(`unexpected ${req}`);
        }),
    };
    return calls;
}

function serverPages(pages, port = 5260) {
    global.fetch = vi.fn(async () => ({ ok: true, json: async () => ({ port, pages }) }));
}

const reloads = (calls) => calls.filter(([r]) => r === 'PressInputPropertiesButton').map(([, a]) => a);

describe('reloadDeadSources', () => {
    let shown;
    beforeEach(() => {
        resetDeadSourceReloads();
        session.inputCache.clear();
        shown = [];
        vi.spyOn(notifications, 'show').mockImplementation((o) => { shown.push(o); });
    });
    afterEach(() => {
        session.client = null;
        vi.restoreAllMocks();
    });

    it('refreshes exactly the PRSH sources with no page loaded', async () => {
        const calls = fakeObs({
            'Roster 1': { url: 'http://127.0.0.1:5260/layout/scoreboard1/roster.html?team=1&scoreboard=1' },
            'Schedule': { url: 'http://127.0.0.1:5260/layout/schedule/schedule.html' },
            'Commentary': { url: 'http://127.0.0.1:5260/layout/commentary/commentary.html', shutdown: true },
            'Matchup': { url: 'http://127.0.0.1:5260/layout/matchup/matchup.html', shutdown: true },
            'YouTube Chat': { url: 'https://www.youtube.com/live_chat?v=x' },
        }, { Commentary: true });
        serverPages(['/layout/scoreboard1/roster.html?team=1&scoreboard=1']);

        await reloadDeadSources({ graceMs: 0 });

        expect(reloads(calls)).toEqual([
            { inputName: 'Schedule', propertyName: 'refreshnocache' },
            { inputName: 'Commentary', propertyName: 'refreshnocache' },
        ]);
        expect(shown).toHaveLength(1);
        expect(shown[0].message).toMatch(/Reloaded 2 PRSH sources/);
    });

    it('does nothing when every source has its page', async () => {
        const calls = fakeObs({ 'Schedule': { url: 'http://127.0.0.1:5260/layout/schedule/schedule.html' } });
        serverPages(['/layout/schedule/schedule.html']);
        await reloadDeadSources({ graceMs: 0 });
        expect(reloads(calls)).toEqual([]);
        expect(shown).toEqual([]);
    });

    it('does not reload the same source again straight away', async () => {
        const calls = fakeObs({ 'Schedule': { url: 'http://127.0.0.1:5260/layout/schedule/schedule.html' } });
        serverPages([]);
        await reloadDeadSources({ graceMs: 0 });
        await reloadDeadSources({ graceMs: 0 });
        expect(reloads(calls)).toHaveLength(1);
    });

    it('reloads nothing when it cannot ask PRSH which pages are live', async () => {
        const calls = fakeObs({ 'Schedule': { url: 'http://127.0.0.1:5260/layout/schedule/schedule.html' } });
        global.fetch = vi.fn(async () => { throw new Error('down'); });
        await reloadDeadSources({ graceMs: 0 });
        expect(reloads(calls)).toEqual([]);
    });
});
