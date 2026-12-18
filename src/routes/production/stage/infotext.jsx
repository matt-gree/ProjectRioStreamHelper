import { useCallback, useMemo, useState } from 'react';
import { Eye, EyeOff } from 'lucide-react';
import { useShallow } from 'zustand/react/shallow';
import { Text } from '../../../components/ui/primitives';
import { Button } from '../../../components/ui/button';
import { cn } from '../../../lib/utils';
import { useStateStore, useSettingsStore } from '../../../context/store';
import { usePending } from '../../../context/staging';
import { boardOfUrl } from '../../../lib/obs-binding';
import { IconToggle, TextRow } from '../kit';
import { MoveButtons, StagedDot, stageSettingsSet } from '../controls';
import { DirectStage } from './generic';
import { useOverlaySettings, settingKey } from './overlay-settings';
import {
    FIELDS, normalizeFields, fieldSource, fieldValue, drawnFields,
} from '../../../../public/layout/lib/infotext-fields.js';

/*
 * Info Text stage — one ribbon of every field this source can say, in draw
 * order, with an eye per field and ◀ ▶ to move the selected one; under it, the
 * selected field's Text and Prefix. The Event Header's band ribbon, one band.
 *
 * EACH SOURCE IS A NAMED LOOK ("Competition Title", "Bracket Link"): the Look
 * row above picks, makes and names it, and the look carries both this field
 * list and its own styling, so every control on the panel edits the worn look.
 * A look that has not touched its fields follows Main's; the first edit copies
 * Main's list into it.
 */

const FIELDS_KEY = 'fields';
const NO_BAG = Object.freeze({});

// The slice of State and Settings fieldSource reads, so the panel answers
// exactly what the overlay will draw.
function useSourceTrees(board) {
    // Flat, so useShallow can compare it; reassembled into the tree shape below.
    const { info, m, phase, matches, commentary } = useStateStore(useShallow(s => ({
        info: s?.tournamentInfo,
        m: s?.score?.[board]?.match,
        phase: s?.score?.[board]?.phase,
        matches: s?.match,
        commentary: s?.commentary,
    })));
    const state = useMemo(
        () => ({ tournamentInfo: info, score: { [board]: { match: m, phase } }, match: matches, commentary }),
        [info, m, phase, matches, commentary, board],
    );
    const bands = useSettingsStore(s => s?.overlays?.eventheader?.bands);
    const settings = useMemo(() => ({ overlays: { eventheader: { bands } } }), [bands]);
    return { state, settings };
}

/** The field list this panel edits (the worn look's, staged value first), and one setter. */
function useInfoTextFields() {
    const os = useOverlaySettings('infotext', 'infotext', 'Info Text');
    const key = settingKey(os.ns, FIELDS_KEY);
    const pending = usePending(`settings:${key}`);
    const own = os.look ? os.bag?.looks?.[os.look]?.values?.[FIELDS_KEY] : undefined;
    const fields = normalizeFields(pending ? pending.value : (own ?? os.bag?.[FIELDS_KEY]));
    const set = useCallback((next, label) => stageSettingsSet(key, next, `Info Text: ${label}`), [key]);
    const followMain = useCallback(() => stageSettingsSet(key, null, 'Info Text: fields follow Main'), [key]);
    return { fields, set, staged: !!pending, look: os.look, lookOwns: own != null, followMain };
}

// What a source will draw, as one readable line — the rack's subject row.
export function useInfoTextLine(board, look) {
    const bag = useSettingsStore(s => s?.overlays?.infotext ?? NO_BAG);
    const { state, settings } = useSourceTrees(board);
    const raw = (look ? bag?.looks?.[look]?.values?.[FIELDS_KEY] : null) ?? bag?.[FIELDS_KEY];
    return drawnFields(raw, state, board, settings)
        .map(f => (f.prefix ? `${f.prefix} ${f.value}` : f.value)).join(' · ');
}

export default function InfoTextStage({ element, placement }) {
    const board = boardOfUrl(placement?.item?.url) ?? 1;
    const { fields, set, staged, look, lookOwns, followMain } = useInfoTextFields();
    const { state, settings } = useSourceTrees(board);
    const [sel, setSel] = useState(0);
    const e = fields[sel] ?? fields[0];

    const move = (from, to) => {
        if (to < 0 || to >= fields.length) return;
        const next = [...fields];
        [next[from], next[to]] = [next[to], next[from]];
        set(next, `${FIELDS[fields[from].id].label} moved`);
        setSel(to);
    };
    const toggle = (i) => set(
        fields.map((x, n) => (n === i ? { ...x, on: !x.on } : x)),
        `${FIELDS[fields[i].id].label} ${fields[i].on ? 'hidden' : 'shown'}`,
    );
    const write = (patch, label) => set(
        fields.map((x, n) => (n === sel ? { ...x, ...patch } : x)),
        `${FIELDS[e.id].label} ${label}`,
    );

    const source = fieldSource(e.id, state, board, settings);
    const field = FIELDS[e.id];

    return (
        <>
            <DirectStage element={element} placement={placement} />

            <div className="mt-1 flex flex-col gap-3 border-t border-border/60 pt-2">
                <div className="flex min-h-6 flex-wrap items-center gap-2">
                    <Text size="xs" className="label-display shrink-0 text-muted-foreground">Fields</Text>
                    <StagedDot show={staged} />
                    {look && (lookOwns ? (
                        <Button size="xs" variant="ghost" className="ml-auto h-6" onClick={followMain}>
                            Use Main&rsquo;s fields
                        </Button>
                    ) : (
                        <Text size="xs" span className="ml-auto text-muted-foreground">Following Main&rsquo;s fields</Text>
                    ))}
                </div>

                <div className="flex min-w-0 items-center gap-2">
                    <MoveButtons
                        axis="x" label={field.label}
                        canUp={sel > 0} canDown={sel < fields.length - 1}
                        onUp={() => move(sel, sel - 1)} onDown={() => move(sel, sel + 1)}
                    />
                    <div
                        role="tablist" aria-label="Info Text fields"
                        className="flex min-w-0 flex-1 flex-wrap items-stretch gap-1 rounded-md border border-border bg-card/40 p-1"
                    >
                        {fields.map((x, i) => {
                            const drawn = fieldValue(x, state, board, settings);
                            const live = x.on && !!drawn;
                            return (
                                <div
                                    key={x.id}
                                    className={cn(
                                        'flex min-w-0 items-center gap-1 rounded pr-1 transition-colors',
                                        live ? 'bg-rio-500/15' : 'bg-card',
                                        !x.on && 'opacity-60',
                                        i === sel && 'ring-1 ring-rio-400',
                                    )}
                                >
                                    <button
                                        type="button" role="tab" aria-selected={i === sel}
                                        aria-label={`${FIELDS[x.id].label} — position ${i + 1} of ${fields.length}`}
                                        onClick={() => setSel(i)}
                                        className="flex min-h-10 min-w-0 flex-col justify-center gap-0.5 rounded py-1 pl-2 text-left"
                                    >
                                        <Text
                                            size="xs" span truncate
                                            className={cn('min-w-0', live ? 'text-rio-300' : 'text-muted-foreground')}
                                        >
                                            {FIELDS[x.id].label}
                                        </Text>
                                        <Text span truncate className="min-w-0 max-w-48 text-[10px] text-muted-foreground/80">
                                            {drawn || 'Nothing behind it'}
                                        </Text>
                                    </button>
                                    <IconToggle
                                        icon={Eye} offIcon={EyeOff} on={x.on}
                                        label={`${x.on ? 'Hide' : 'Show'} ${FIELDS[x.id].label}`}
                                        onClick={() => toggle(i)}
                                    />
                                </div>
                            );
                        })}
                    </div>
                </div>

                <div className="flex min-w-0 flex-col gap-1.5 rounded-md border border-rio-400/35 p-3">
                    <div className="flex min-h-7 flex-wrap items-center gap-2">
                        <Text size="xs" span className="label-display shrink-0 text-muted-foreground">{field.label}</Text>
                        {!e.on && <Text size="xs" span className="text-muted-foreground">Hidden</Text>}
                    </div>
                    <TextRow
                        label="Text" value={e.text}
                        placeholder={source || (field.where ? `Blank — nothing in ${field.where}` : 'Type the line to show')}
                        onChange={(text) => write({ text }, 'text')}
                    />
                    <TextRow
                        label="Prefix" value={e.prefix}
                        placeholder={e.id === 'commentary' ? 'e.g. Commentary:' : 'e.g. Bracket:'}
                        onChange={(prefix) => write({ prefix }, 'prefix')}
                    />
                    <Text size="xs" className="text-muted-foreground">
                        {field.where
                            ? (source ? `Blank Text uses ${field.where}.` : `Nothing in ${field.where} yet.`)
                            : 'No source: what you type is all it draws.'}
                    </Text>
                </div>
            </div>
        </>
    );
}
