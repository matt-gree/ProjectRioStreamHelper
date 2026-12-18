import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { render, renderHook, screen, cleanup, fireEvent } from '@testing-library/react';
import { usePlacementLabel } from '../sources/placements';
import { ELEMENTS } from '../elements';
import { TooltipProvider } from '../../../components/ui/tooltip';
import { useSettingsStore, useStateStore } from '../../../context/store';
import { useStagingStore } from '../../../context/staging';
import { useObsStore } from '../../../context/obs';
import { Stage } from './index';

const store = new Map();
beforeEach(() => {
    store.clear();
    vi.stubGlobal('localStorage', {
        getItem: (k) => (store.has(k) ? store.get(k) : null),
        setItem: (k, v) => store.set(k, String(v)),
        removeItem: (k) => store.delete(k),
        clear: () => store.clear(),
    });
    useSettingsStore.setState({ overlays: {}, scoreboards: { active: [1] }, production: {} });
    useStateStore.setState({ tournamentInfo: { name: 'Slice 2026', phase: 'Pools' } });
    useStagingStore.setState({ pending: {}, order: [] });
    useObsStore.setState({ status: 'disconnected', sceneItems: {}, scenes: [] });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const ui = () => render(<TooltipProvider><Stage selection="infotext" /></TooltipProvider>);
const fields = () => useSettingsStore.getState().overlays?.infotext?.fields;

describe('the Info Text panel', () => {
    it('shows what each field draws, and the eye writes the field list', () => {
        ui();
        expect(screen.getAllByText('Slice 2026').length).toBeGreaterThan(0);
        fireEvent.click(screen.getByRole('button', { name: 'Show Phase' }));
        expect(fields().find(f => f.id === 'phase').on).toBe(true);
    });

    it('edits the worn look\u2019s own list, leaving Main alone', () => {
        useSettingsStore.setState({
            overlays: { infotext: { looks: { kb: { name: 'Bracket Link', values: {} } } } },
        });
        ui();
        fireEvent.change(screen.getByRole('combobox', { name: 'Look' }), { target: { value: 'kb' } });
        expect(screen.getByText(/Following Main/)).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'Show Bracket link' }));
        const ov = useSettingsStore.getState().overlays.infotext;
        expect(ov.looks.kb.values.fields.find(f => f.id === 'bracket').on).toBe(true);
        expect(ov.fields).toBeUndefined();
        // ...and its style is the look's too, like any element.
        expect(screen.getByRole('button', { name: 'Use Main\u2019s fields' })).toBeInTheDocument();
    });

    it('a source wearing a look is titled by the look\u2019s name', () => {
        useSettingsStore.setState({ overlays: { infotext: { looks: { kb: { name: 'Bracket Link', values: {} } } } } });
        const el = ELEMENTS.find(e => e.id === 'infotext');
        const p = { element: el, board: null, variant: 'kkb' };
        const { result } = renderHook(() => usePlacementLabel([p, { ...p, variant: '' }]));
        expect(result.current(p)).toEqual({ name: 'Bracket Link', detail: null });
        expect(result.current({ ...p, variant: '' }).name).toBe('Info Text');
    });
});
