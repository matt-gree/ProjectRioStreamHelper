import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { render, renderHook, screen, cleanup, fireEvent } from '@testing-library/react';
import { LookRow } from './look';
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
    useStateStore.setState({ score: { 1: { player: { 1: { rio_captainIndex: 0, port: 1, character: { 0: { name: 'Mario' } } } } } } });
    useStagingStore.setState({ pending: {}, order: [] });
    useObsStore.setState({ status: 'disconnected', sceneItems: {}, scenes: [] });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const el = ELEMENTS.find(e => e.id === 'charimage');

describe('Character Image', () => {
    it('is titled by its look, like Info Text', () => {
        useSettingsStore.setState({ overlays: { charimage: { looks: { kc: { name: 'Side 1 Captain', values: {} } } } } });
        const p = { element: el, board: 1, variant: 'kkc' };
        const { result } = renderHook(() => usePlacementLabel([p, { ...p, variant: '' }]));
        expect(result.current(p).name).toBe('Side 1 Captain');
        expect(result.current({ ...p, variant: '' }).name).toBe('Character Image');
    });

    it('its panel offers who it shows and the port badge', () => {
        render(<TooltipProvider><Stage selection="charimage" /></TooltipProvider>);
        expect(screen.getByText('Shows')).toBeTruthy();
        expect(screen.getByText('Port Badge')).toBeTruthy();
        expect(screen.getByText('Art')).toBeTruthy();
    });

    it('renaming its look renames its OBS sources', () => {
        useSettingsStore.setState({ overlays: { charimage: { looks: { kc: { name: 'Side 1 Captain', values: {} } } } } });
        const renameSourcesForLook = vi.fn(() => Promise.resolve(1));
        useObsStore.setState({ renameSourcesForLook });
        const url = 'http://localhost:5260/layout/image/charimage.html?scoreboard=1&look=kc';
        const p = { element: el, board: 1, scene: 'Draft', variant: 'kkc', item: { id: 4, sourceName: 'Side 1 Captain', url } };
        render(<TooltipProvider><LookRow element={el} placement={p} /></TooltipProvider>);
        fireEvent.click(screen.getByRole('button', { name: 'Rename Side 1 Captain' }));
        const input = screen.getByRole('textbox', { name: 'Look name' });
        fireEvent.change(input, { target: { value: 'P1 Captain' } });
        fireEvent.keyDown(input, { key: 'Enter' });
        expect(useSettingsStore.getState().overlays.charimage.looks.kc.name).toBe('P1 Captain');
        expect(renameSourcesForLook).toHaveBeenCalledWith('kc', 'Side 1 Captain', 'P1 Captain');
    });
});
