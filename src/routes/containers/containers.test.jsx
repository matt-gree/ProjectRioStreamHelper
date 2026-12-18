import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { TooltipProvider } from '../../components/ui/tooltip';
import { useSettingsStore, useStateStore } from '../../context/store';
import { useObsStore } from '../../context/obs';
import ContainersTab from './containers';
import ContainerStage from '../production/stage/container';
import { CONTAINER_TAB_KEY } from '../production/containers/containers';

/*
 * The Containers tab: the one workbench every container is built on, whether
 * or not any scene has a source for it.
 */

const C = 'card';
const defs = () => useSettingsStore.getState().production.container_defs;
const seed = (container_defs = {}) => useSettingsStore.setState({
    scoreboards: { active: [1] },
    production: { container_defs, automations: {} },
});

// The test env's localStorage has no working methods (see rack.test.jsx), and
// the tab's selection and the jump from a source panel both live there.
const stored = new Map();
const fakeLocalStorage = {
    getItem: k => (stored.has(k) ? stored.get(k) : null),
    setItem: (k, v) => stored.set(k, String(v)),
    removeItem: k => stored.delete(k),
    clear: () => stored.clear(),
};

beforeEach(() => {
    stored.clear();
    vi.stubGlobal('localStorage', fakeLocalStorage);
    seed({ [C]: { name: 'Card', width: 380, height: 294, members: ['statscard'] } });
    useStateStore.setState({ production: {} });
    useObsStore.setState({
        status: 'disconnected', sceneItems: {}, scenes: [], studioMode: false, programScene: null, previewScene: null,
    });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const ui = node => render(<MemoryRouter><TooltipProvider>{node}</TooltipProvider></MemoryRouter>);
// A container's row in the list; `aria-current` marks the one open.
const row = name => within(screen.getByRole('navigation', { name: 'Containers' }))
    .getByRole('button', { name: new RegExp(`^${name}`) });

describe('an empty tab', () => {
    it('leads with one press, and creating opens the new container', () => {
        seed();
        ui(<ContainersTab />);
        fireEvent.click(screen.getAllByRole('button', { name: /New container/ })[0]);
        fireEvent.change(screen.getByLabelText('Container name'), { target: { value: 'Lower Bar' } });
        fireEvent.click(screen.getByLabelText(/Stat Card/));
        fireEvent.click(screen.getByRole('button', { name: 'Create' }));

        expect(defs()['lower-bar']).toMatchObject({ name: 'Lower Bar', members: ['statscard'] });
        // Straight into it: the roster and the rules are what comes next.
        expect(row('Lower Bar')).toHaveAttribute('aria-current', 'true');
        expect(screen.getByRole('listbox', { name: 'Members' })).toBeInTheDocument();
    });
});

describe('the new-container form', () => {
    // The name is prefilled, so the only thing Create waits for is a member.
    it('starts named and creates once a member is picked', () => {
        seed({ 'container-1': { name: 'Container 1', width: 380, height: 294, members: ['roster'] } });
        ui(<ContainersTab />);
        fireEvent.click(screen.getAllByRole('button', { name: /New container/ })[0]);
        expect(screen.getByLabelText('Container name')).toHaveValue('Container 2');
        const create = screen.getByRole('button', { name: 'Create' });
        expect(create).toBeDisabled();
        fireEvent.click(screen.getByLabelText(/Stat Card/));
        fireEvent.click(create);
        expect(defs()['container-2']).toMatchObject({ name: 'Container 2', members: ['statscard'] });
    });

    it('falls back to the default when the name is cleared', () => {
        seed();
        ui(<ContainersTab />);
        fireEvent.click(screen.getAllByRole('button', { name: /New container/ })[0]);
        fireEvent.change(screen.getByLabelText('Container name'), { target: { value: '  ' } });
        fireEvent.click(screen.getByLabelText(/Stat Card/));
        fireEvent.click(screen.getByRole('button', { name: 'Create' }));
        expect(defs()['container-1']).toMatchObject({ name: 'Container 1' });
    });
});

describe('the list', () => {
    it('lists every container, the first open until another is picked', () => {
        seed({
            a: { name: 'Alpha', width: 380, height: 294, members: ['statscard'] },
            b: { name: 'Bravo', width: 380, height: 294, members: ['roster'] },
        });
        ui(<ContainersTab />);
        expect(row('Alpha')).toHaveAttribute('aria-current', 'true');
        fireEvent.click(row('Bravo'));
        expect(row('Alpha')).not.toHaveAttribute('aria-current');
        expect(row('Bravo')).toHaveAttribute('aria-current', 'true');
        expect(screen.getByLabelText('Container name')).toHaveValue('Bravo');
    });

    // Stored ids are resolved at read time: one naming a deleted container
    // falls back to the first rather than an empty pane.
    it('falls back to the first container when the stored one is gone', () => {
        stored.set(CONTAINER_TAB_KEY, JSON.stringify('gone'));
        ui(<ContainersTab />);
        expect(row('Card')).toHaveAttribute('aria-current', 'true');
    });

    it('says what it is showing, and why', () => {
        useStateStore.setState({ production: {
            feed: { container: { [C]: { element: 'statscard' } }, reason: { [C]: 'manual' } },
        } });
        ui(<ContainersTab />);
        expect(screen.getByText(/Stat Card · Pushed/)).toBeInTheDocument();
    });

    // A container kept for later is the point of the tab, so its absence from
    // OBS is said out loud — but only with OBS there to ask.
    it('marks a container no scene holds, only while OBS is connected', () => {
        ui(<ContainersTab />);
        expect(screen.queryByText('Not in OBS')).not.toBeInTheDocument();
        cleanup();
        useObsStore.setState({ status: 'connected', sceneItems: {}, scenes: ['Game'] });
        ui(<ContainersTab />);
        expect(within(row('Card')).getByText('Not in OBS')).toBeInTheDocument();
    });

    it('adds itself to the scene being built, hidden, in one press', async () => {
        const addBrowserSource = vi.fn(async ({ inputName, sceneName }) => ({ inputName, sceneName }));
        useObsStore.setState({
            status: 'connected', sceneItems: {}, scenes: ['Game', 'Break'], programScene: 'Break', addBrowserSource,
        });
        ui(<ContainersTab />);
        expect(screen.queryByLabelText('Add to scene')).not.toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: /Add to Break/ }));
        await waitFor(() => expect(addBrowserSource).toHaveBeenCalled());
        expect(addBrowserSource.mock.calls[0][0]).toMatchObject({
            inputName: 'Card', sceneName: 'Break', width: 380, height: 294, enabled: false,
        });
        expect(addBrowserSource.mock.calls[0][0].url).toMatch(/container\.html\?container=card/);
    });

    it('builds in the preview scene under studio mode, and stands down once there', () => {
        useObsStore.setState({
            status: 'connected', scenes: ['Game', 'Break'], programScene: 'Game', previewScene: 'Break', studioMode: true,
            sceneItems: { Break: [{ sourceName: 'Card', url: 'http://localhost:5260/layout/shared/container.html?container=card' }] },
        });
        ui(<ContainersTab />);
        expect(screen.queryByRole('button', { name: /Add to/ })).not.toBeInTheDocument();
    });
});

describe('the open container', () => {
    // The preview is the panel's subject: it draws the SELECTED member in the
    // container's own frame, and selecting another member redraws it.
    it('previews the selected member inside the container', () => {
        seed({ [C]: { name: 'Card', width: 452, height: 294, members: ['statscard', 'roster'] } });
        ui(<ContainersTab />);
        const frame = () => document.querySelector('iframe')?.getAttribute('src') ?? '';
        expect(frame()).toMatch(/container\.html\?container=card&preview=1&sample=1&feed=statscard/);
        fireEvent.click(screen.getByRole('option', { name: /Roster/ }));
        expect(screen.getByRole('option', { name: /Roster/ })).toHaveAttribute('aria-selected', 'true');
        expect(frame()).toMatch(/feed=roster/);
    });

    // Edit swaps the panel for the same picker a container is built with, the
    // current members already ticked; a pick that grows the container says so
    // beside Save.
    it('edits the roster in the picker, current members ticked', () => {
        ui(<ContainersTab />);
        fireEvent.click(screen.getByRole('button', { name: /Edit/ }));
        expect(screen.getByLabelText('Stat Card')).toBeChecked();
        expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled();
        fireEvent.click(screen.getByLabelText('Roster'));
        expect(screen.getByText('380 × 294 → 452 × 294')).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'Save' }));
        expect(defs()[C]).toMatchObject({ members: ['statscard', 'roster'], width: 452, height: 294 });
        // Back on the container, with the new member selected.
        expect(screen.getByRole('option', { name: /Roster/ })).toHaveAttribute('aria-selected', 'true');
    });

    // Unticking takes a member off — and says first how many rules go with it.
    it('takes a member off, naming the rules it takes along', () => {
        useSettingsStore.setState({
            production: {
                container_defs: { [C]: { name: 'Card', width: 452, height: 294, members: ['statscard', 'roster'] } },
                automations: { r1: { kind: 'when', event: 'batter_up', member: 'statscard', container: C, until: 7 } },
            },
        });
        ui(<ContainersTab />);
        fireEvent.click(screen.getByRole('button', { name: /Edit/ }));
        // The footer stands down while editing: the picker is the whole panel.
        expect(screen.queryByRole('button', { name: /Delete container/ })).not.toBeInTheDocument();
        fireEvent.click(screen.getByLabelText('Stat Card'));
        expect(screen.getByText('1 rule removed')).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'Save' }));
        expect(defs()[C].members).toEqual(['roster']);
        expect(useSettingsStore.getState().production.automations.r1).toBeUndefined();
    });
});

/*
 * Deleting a definition takes its feed, its resting occupant and every rule on
 * it (`detach`/`dropRules` in ./containers) — a larger blast radius than the
 * match delete, which has always confirmed. Never one click.
 */
/*
 * The selected member's LOOK and SETTINGS, edited here with the same pieces as
 * its own console panel. A member wears its look on the definition, because it
 * has no URL of its own; every setting in the section edits the worn look.
 */
describe('member looks', () => {
    const statscard = () => useSettingsStore.getState().overlays?.statscard ?? {};

    it('makes a look for the member and wears it in this container', () => {
        ui(<ContainersTab />);
        expect(screen.getByRole('combobox', { name: 'Look' })).toHaveValue('');
        fireEvent.click(screen.getByRole('button', { name: /New look/ }));
        const [[id, look]] = Object.entries(statscard().looks);
        expect(look.name).toBe('Look 1');
        expect(defs()[C].looks).toEqual({ statscard: id });
        // Worn here and nowhere else: this slot is not "another" wearer.
        expect(screen.queryByText(/Also on/)).not.toBeInTheDocument();
    });

    it('edits the worn look, leaving Main alone, and hands a setting back', () => {
        useSettingsStore.setState({
            overlays: { statscard: { showRoster: false, looks: { kb: { name: 'Break', values: {} } } } },
        });
        ui(<ContainersTab />);
        fireEvent.change(screen.getByRole('combobox', { name: 'Look' }), { target: { value: 'kb' } });
        expect(defs()[C].looks).toEqual({ statscard: 'kb' });
        fireEvent.click(screen.getByRole('button', { name: 'Roster' }));
        expect(statscard().looks.kb.values.showRoster).toBe(true);
        expect(statscard().showRoster).toBe(false);
        fireEvent.click(screen.getByRole('button', { name: 'Use Main for Roster' }));
        expect(statscard().looks.kb.values.showRoster ?? null).toBeNull();
    });

    it('edits Main when the member wears no look', () => {
        ui(<ContainersTab />);
        fireEvent.click(screen.getByRole('button', { name: 'Roster' }));
        expect(statscard().showRoster).toBe(true);
    });
});

describe('size', () => {
    it('picks a recommended size, and names what a smaller custom size clips', () => {
        ui(<ContainersTab />);
        fireEvent.click(screen.getByRole('button', { name: 'Container size' }));
        fireEvent.click(screen.getByRole('option', { name: /Full screen/ }));
        expect(defs()[C]).toMatchObject({ width: 1920, height: 1080 });

        fireEvent.click(screen.getByRole('button', { name: 'Container size' }));
        fireEvent.change(screen.getByLabelText('Width'), { target: { value: '300' } });
        fireEvent.blur(screen.getByLabelText('Width'));
        expect(screen.getByText('Clips Stat Card')).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'Set' }));
        expect(defs()[C]).toMatchObject({ width: 300, height: 1080 });
    });
});

/*
 * PER SIDE: one definition, two sources. "Both" on the scope's side picker
 * makes it so; each side then has its own source, URL and feed.
 */
describe('per side', () => {
    const scoped = () => seed({ [C]: {
        name: 'Card', width: 380, height: 294, members: ['statscard'],
        scope: { scoreboard: 1, team: 1 },
    } });

    it('turns a container per side, mirroring side 2 by default', () => {
        scoped();
        ui(<ContainersTab />);
        fireEvent.click(screen.getByRole('radio', { name: 'Both' }));
        expect(defs()[C].perSide).toBe(true);
        // Both sides carry the same, so the list row says it once.
        expect(within(row('Card')).getAllByText('empty')).toHaveLength(1);
        expect(within(row('Card')).queryByTitle('Side 1')).not.toBeInTheDocument();
        expect(screen.getByRole('checkbox', { name: 'Mirror side 2' })).toBeChecked();
        // The panel edits either side.
        fireEvent.click(within(screen.getByRole('radiogroup', { name: 'Edit side' }))
            .getByRole('radio', { name: 'Side 2' }));
        expect(document.querySelector('iframe').getAttribute('src')).toMatch(/&team=2/);
    });

    const paired = (extra = {}) => seed({ [C]: {
        name: 'Card', width: 380, height: 294, members: ['statscard'], perSide: true, ...extra,
    } });
    const side2 = () => fireEvent.click(within(screen.getByRole('radiogroup', { name: 'Edit side' }))
        .getByRole('radio', { name: 'Side 2' }));

    it('moves both sides together while side 2 mirrors', () => {
        paired({ offsets: { statscard: { anchor: 'left', x: 10, y: 0 } } });
        ui(<ContainersTab />);
        side2();
        const where = screen.getByRole('combobox', { name: /Where Stat Card sits/ });
        expect(where).toHaveValue('right');
        fireEvent.change(where, { target: { value: 'bottom-right' } });
        expect(defs()[C].offsets.statscard).toEqual({ anchor: 'bottom-left', x: 10, y: 0 });
    });

    it('places side 2 on its own once it stops mirroring, starting where it was', () => {
        paired({ offsets: { statscard: { anchor: 'left', x: 10, y: 0 } } });
        ui(<ContainersTab />);
        fireEvent.click(screen.getByRole('checkbox', { name: 'Mirror side 2' }));
        expect(defs()[C].side2.offsets.statscard).toEqual({ anchor: 'right', x: -10, y: 0 });
        side2();
        fireEvent.change(screen.getByRole('combobox', { name: /Where Stat Card sits/ }), { target: { value: 'top' } });
        expect(defs()[C].side2.offsets.statscard).toMatchObject({ anchor: 'top' });
        expect(defs()[C].offsets.statscard).toEqual({ anchor: 'left', x: 10, y: 0 });
    });

    it('gives each side its own look', () => {
        useSettingsStore.setState({ overlays: { statscard: { looks: { kb: { name: 'Break', values: {} } } } } });
        paired({ looks: { statscard: 'kb' } });
        ui(<ContainersTab />);
        expect(screen.getByRole('combobox', { name: 'Look' })).toHaveValue('kb');
        side2();
        expect(screen.getByRole('combobox', { name: 'Look' })).toHaveValue('');
        fireEvent.change(screen.getByRole('combobox', { name: 'Look' }), { target: { value: 'kb' } });
        expect(defs()[C].side2.looks).toEqual({ statscard: 'kb' });
        expect(defs()[C].looks).toEqual({ statscard: 'kb' });
    });

    it('starts side 2 in side 1\'s looks when the container goes per side', () => {
        useSettingsStore.setState({ overlays: { statscard: { looks: { kb: { name: 'Break', values: {} } } } } });
        seed({ [C]: {
            name: 'Card', width: 380, height: 294, members: ['statscard'],
            scope: { scoreboard: 1, team: 1 }, looks: { statscard: 'kb' },
        } });
        ui(<ContainersTab />);
        fireEvent.click(screen.getByRole('radio', { name: 'Both' }));
        expect(defs()[C].side2.looks).toEqual({ statscard: 'kb' });
    });

    it('adds the side the scene lacks, and says what each side carries', async () => {
        seed({ [C]: {
            name: 'Card', width: 380, height: 294, members: ['statscard'], perSide: true,
        } });
        useStateStore.setState({ production: { feed: { container: { [`${C}~2`]: { element: 'statscard' } } } } });
        const addBrowserSource = vi.fn(async ({ inputName, sceneName }) => ({ inputName, sceneName }));
        useObsStore.setState({
            status: 'connected', scenes: ['Game'], programScene: 'Game', addBrowserSource,
            sceneItems: { Game: [{ sourceName: 'Card 1', url: 'http://localhost:5260/layout/shared/container.html?container=card&team=1' }] },
        });
        ui(<ContainersTab />);
        // The sides differ, so each gets a line, tagged by its short name.
        expect(within(row('Card')).getByText('empty')).toBeInTheDocument();
        expect(within(row('Card')).getByText(/^Stat Card/)).toBeInTheDocument();
        expect(within(row('Card')).getByTitle('Side 2')).toHaveTextContent('2');
        fireEvent.click(screen.getByRole('button', { name: /Add to Game/ }));
        await waitFor(() => expect(addBrowserSource).toHaveBeenCalledTimes(1));
        expect(addBrowserSource.mock.calls[0][0]).toMatchObject({ inputName: 'Card Side 2', sceneName: 'Game' });
        expect(addBrowserSource.mock.calls[0][0].url).toMatch(/container=card&team=2/);
    });
});

describe('delete', () => {
    it('is on the container\'s row, and confirms first', () => {
        ui(<ContainersTab />);
        const nav = screen.getByRole('navigation', { name: 'Containers' });
        fireEvent.click(within(nav).getByRole('button', { name: 'Delete Card' }));
        expect(defs()[C]).toBeTruthy();
        expect(screen.getByText(/deletes its rules/)).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
        expect(defs()[C]).toBeFalsy();
    });
});

describe('the source panel', () => {
    it('operates the container and sends authoring to the tab', () => {
        render(
            <MemoryRouter>
                <TooltipProvider>
                    <Routes>
                        <Route path="/" element={<ContainerStage element={{ id: `container:${C}`, container: C }} placement={{ container: C }} />} />
                        <Route path="/containers" element={<p>containers tab</p>} />
                    </Routes>
                </TooltipProvider>
            </MemoryRouter>,
        );
        // Nothing that defines the container is on its source's panel.
        expect(screen.queryByText('Roster')).not.toBeInTheDocument();
        expect(screen.queryByRole('button', { name: /Delete/ })).not.toBeInTheDocument();
        expect(within(screen.getByText('Stat Card').closest('[data-member]'))
            .getByRole('button', { name: 'Show' })).toBeInTheDocument();

        fireEvent.click(screen.getByRole('button', { name: /Edit in Containers/ }));
        expect(JSON.parse(localStorage.getItem(CONTAINER_TAB_KEY))).toBe(C);
        expect(screen.getByText('containers tab')).toBeInTheDocument();
    });
});
