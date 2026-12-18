import { memo, useState } from 'react';
import { Check, ChevronDown, Copy, Plus, Trash2 } from 'lucide-react';
import { useObsStore } from '../../context/obs';
import { Group, Stack, Text, Title } from '../../components/ui/primitives';
import { Popover, PopoverTrigger, PopoverContent } from '../../components/ui/popover';
import { Badge } from '../../components/ui/badge';
import { Button } from '../../components/ui/button';
import { CopyButton } from '../../components/ui/copy-button';
import { notifications } from '../../lib/notify';
import { useCopyableUrl } from '../../lib/obs-reach';
import { cn } from '../../lib/utils';
import { NumberField } from '../production/kit';
import { absoluteOverlayUrl } from '../production/board/bindings';
import { NewContainerForm } from '../production/sources/newcontainer';
import { ContainerEditor } from '../production/containers/editor';
import { memberName, REASONS, useFeedReason } from '../production/containers/automations';
import { useShallow } from 'zustand/react/shallow';
import { useSideLabels } from '../production/sides';
import { feedIdOf } from '../../../public/layout/lib/container-sides.js';
import {
    clippedMembers, containerOfSource, containerUrl, recommendedSizes, resizeContainerSources,
    useCarrying, useContainerActions, useContainerScenes, useContainerTabSelection, useSharedContainers,
} from '../production/containers/containers';

/*
 * THE CONTAINERS TAB — the one workbench every container is built on.
 *
 * A container is a definition (name · roster · positions · scope · rules) that
 * OBS sources point at, and the definition outlives every one of them: take a
 * container out of every scene and it is still here, ready to go back in.
 *
 * WHY A TAB. It was a desk on the console first, and building a container is
 * heavy authoring — the console's depth rule puts that on a tab. The stage
 * column between rack and rail could hold one container at a time, a preview
 * the size of a thumbnail, and an Edit that had to take over the whole panel.
 * Flying a container (show, hold, hand back) stays on its SOURCE panel in the
 * console, which links here with that container selected.
 *
 * Master-detail: every container down the left, the selected one on the right
 * around a large preview. The selection is browser-local and RESOLVED AT READ
 * TIME — a stored id for a deleted container falls back to the first.
 */
// Sized for the middle of three columns (the editor's), not a column of its own.
const PREVIEW_H = 300;

export default function ContainersTab() {
    const list = useSharedContainers();
    const [stored, setSelected] = useContainerTabSelection();
    const [creating, setCreating] = useState(false);
    const { create } = useContainerActions();
    const selected = list.find(d => d.id === stored) ?? list[0] ?? null;

    const onCreate = (name, members) => {
        const id = create(name, members);
        setCreating(false);
        setSelected(id);
    };
    const pick = (id) => { setCreating(false); setSelected(id); };

    return (
        <div className="flex flex-col gap-3">
            <Title order={3}>Containers</Title>
            {/* The list column appears once there is a list: on an empty tab
                the detail's one press is the whole answer. */}
            <div className={cn('grid items-start gap-4', list.length > 0 && 'lg:grid-cols-[16rem_minmax(0,1fr)]')}>
                {list.length > 0 && <nav aria-label="Containers" className="flex flex-col gap-1 rounded-md border border-border p-1.5">
                    {list.map(def => (
                        <ContainerRow
                            key={def.id} def={def}
                            active={!creating && selected?.id === def.id}
                            onPick={() => pick(def.id)}
                        />
                    ))}
                    <Button
                        size="xs" variant="ghost" className="justify-start text-muted-foreground"
                        onClick={() => setCreating(true)}
                    >
                        <Plus size={13} className="mr-1" /> New container
                    </Button>
                </nav>}

                <section className="min-w-0 rounded-md border border-border p-4">
                    {creating ? (
                        <NewContainerForm
                            onCreate={onCreate} onCancel={() => setCreating(false)} height={PREVIEW_H}
                        />
                    ) : selected ? (
                        <ContainerDetail key={selected.id} def={selected} />
                    ) : (
                        <div className="flex min-h-48 flex-col items-center justify-center gap-3">
                            <Text size="sm" dimmed>No containers yet</Text>
                            <Button size="sm" onClick={() => setCreating(true)}>
                                <Plus size={14} className="mr-1" /> New container
                            </Button>
                        </div>
                    )}
                </section>
            </div>
        </div>
    );
}

/*
 * One container in the list: its name, what it carries now and why, and — only
 * with OBS there to ask — that no scene has a source for it.
 */
const ContainerRow = memo(function ContainerRow({ def, active, onPick }) {
    const scenes = useContainerScenes(def.id);
    const connected = useObsStore(s => s.status === 'connected');
    return (
        <div className={cn('group relative rounded-md', active ? 'bg-accent/60' : 'hover:bg-accent/30')}>
            <button
                type="button" onClick={onPick} aria-current={active ? 'true' : undefined}
                className="flex w-full min-w-0 flex-col items-start gap-0.5 rounded-md px-2 py-1.5 pr-8 text-left"
            >
                <span className="flex w-full min-w-0 items-center gap-2">
                    <span className="label-display min-w-0 flex-1 truncate text-sm text-foreground">{def.name}</span>
                    {connected && !scenes.length && <NotInObs />}
                </span>
                <CarryingLines def={def} />
            </button>
            <DeleteContainer def={def} shown={active} />
        </div>
    );
});

/*
 * On the container's own row in the list, two-step: a delete takes the feed,
 * the resting member and every rule with it (`detach`/`dropRules` in
 * ../production/containers). The OBS sources stay; removing those instead is
 * how a container is kept for later. Shown on the selected row and on hover.
 */
function DeleteContainer({ def, shown }) {
    const { remove } = useContainerActions();
    const [open, setOpen] = useState(false);
    return (
        <Popover open={open} onOpenChange={setOpen}>
            <PopoverTrigger asChild>
                <Button
                    size="xs" variant="ghost" aria-label={`Delete ${def.name || def.id}`}
                    className={cn(
                        'absolute right-1 top-1 h-6 w-6 p-0 text-muted-foreground hover:text-destructive',
                        'focus-visible:opacity-100 group-hover:opacity-100',
                        shown || open ? 'opacity-100' : 'opacity-0',
                    )}
                >
                    <Trash2 />
                </Button>
            </PopoverTrigger>
            <PopoverContent align="start" side="right" className="w-60">
                <Stack gap="xs">
                    <Text size="sm" className="text-foreground">Delete “{def.name || def.id}”?</Text>
                    <Text size="xs" className="text-muted-foreground">
                        Clears what it is showing and deletes its rules.
                        Its OBS sources stay — delete those in OBS.
                    </Text>
                    <Group gap="xs" className="justify-end">
                        <Button size="xs" variant="ghost" onClick={() => setOpen(false)}>Cancel</Button>
                        <Button size="xs" variant="destructive" onClick={() => remove(def.id)}>Delete</Button>
                    </Group>
                </Stack>
            </PopoverContent>
        </Popover>
    );
}

/*
 * What it carries now and why. A per-side container is two instances, but
 * they usually agree — so one line when they do, and a line per side, tagged
 * with the side's short name, only when they differ.
 */
function CarryingLines({ def }) {
    // Both always asked for: a single-sided container answers its one feed twice.
    const one = useCarryingText(feedIdOf(def.id, def, 1));
    const two = useCarryingText(feedIdOf(def.id, def, 2));
    if (!def.perSide || one.text === two.text) return <CarryingLine {...one} />;
    return (<>
        <CarryingLine {...one} side={1} />
        <CarryingLine {...two} side={2} />
    </>);
}

function useCarryingText(feedId) {
    const carrying = useCarrying(feedId);
    const reason = useFeedReason(feedId);
    const now = carrying ? memberName(carrying) : null;
    return {
        text: (now ?? 'empty') + (now && reason && REASONS[reason] ? ` · ${REASONS[reason].label}` : ''),
        hint: reason ? REASONS[reason]?.hint : undefined,
    };
}

function CarryingLine({ text, hint, side = null }) {
    const sides = useSideLabels();
    const label = side ? sides.label(side) : '';
    return (
        <span className="flex w-full min-w-0 items-center gap-1.5 text-xs text-muted-foreground" title={hint}>
            {side && (
                <span
                    title={label}
                    className="shrink-0 rounded bg-foreground/10 px-1 text-[10px] font-semibold leading-4 tabular-nums text-foreground/70"
                >
                    {/\d$/.test(label) ? label.slice(-1) : label.charAt(0)}
                </span>
            )}
            <span className="min-w-0 truncate">{text}</span>
        </span>
    );
}

function NotInObs() {
    return (
        <Badge
            className="shrink-0 bg-amber-500/15 text-[10px] font-semibold uppercase tracking-wider text-amber-300"
            title="No scene has a source for this container"
        >
            Not in OBS
        </Badge>
    );
}

// The selected container: its name (renamed where it is named), then the editor.
const ContainerDetail = memo(function ContainerDetail({ def }) {
    const scenes = useContainerScenes(def.id);
    const connected = useObsStore(s => s.status === 'connected');
    const { rename } = useContainerActions();
    return (
        <div className="flex flex-col gap-4">
            <div className="flex min-w-0 items-center gap-2">
                <input
                    aria-label="Container name" value={def.name === def.id ? '' : def.name} placeholder={def.id}
                    onChange={e => rename(def.id, e.target.value)}
                    className="label-display min-w-0 flex-1 rounded border border-transparent bg-transparent px-1 text-base text-foreground outline-none hover:border-border focus:border-ring"
                />
                {connected && !scenes.length && <NotInObs />}
                <SizeControl def={def} />
            </div>
            <ContainerEditor
                def={def} previewHeight={PREVIEW_H}
                footer={<DetailFoot def={def} scenes={scenes} connected={connected} />}
            />
        </div>
    );
});

/*
 * THE CONTAINER'S SIZE — a choice, offered as the sizes PRSH recommends for
 * this roster (`recommendedSizes`) plus a width × height of your own. A size
 * a member does not fit is allowed, and the member it clips is named in amber
 * beside it first, because PRSH never scales. Applying resizes every OBS
 * source of the container at the scale it draws at, like growing one does.
 */
const SizeControl = memo(function SizeControl({ def }) {
    const { setSize } = useContainerActions();
    const [open, setOpen] = useState(false);
    const [custom, setCustom] = useState({ width: def.width, height: def.height });
    const options = recommendedSizes(def.members);
    const clips = (size) => clippedMembers(def.members, size).map(el => el.name);
    const customClips = clips(custom);

    const apply = async (width, height) => {
        setOpen(false);
        if (width === def.width && height === def.height) return;
        setSize(def.id, width, height);
        try {
            const n = await resizeContainerSources(def.id, width, height);
            if (n) {
                notifications.show({
                    color: 'green',
                    message: `Resized ${n === 1 ? 'its OBS source' : `${n} OBS sources`} to ${width} × ${height}`,
                });
            }
        } catch (e) {
            notifications.show({ color: 'red', message: `Resized the container, but OBS refused: ${e.message}` });
        }
    };

    return (
        <Popover open={open} onOpenChange={(o) => { setOpen(o); if (o) setCustom({ width: def.width, height: def.height }); }}>
            <PopoverTrigger asChild>
                <Button size="xs" variant="ghost" className="h-7 shrink-0 tabular-nums text-muted-foreground" aria-label="Container size">
                    {def.width} × {def.height} <ChevronDown size={12} />
                </Button>
            </PopoverTrigger>
            <PopoverContent align="end" className="w-80 p-1.5">
                <div role="listbox" aria-label="Recommended sizes" className="flex flex-col">
                    {options.map((o) => {
                        const on = o.width === def.width && o.height === def.height;
                        const clipped = clips(o);
                        return (
                            <button
                                key={o.id} type="button" role="option" aria-selected={on}
                                onClick={() => apply(o.width, o.height)}
                                className={cn(
                                    'flex items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs hover:bg-accent/50',
                                    on && 'bg-accent/40',
                                )}
                            >
                                <Check size={12} className={cn('shrink-0', on ? 'opacity-100' : 'opacity-0')} />
                                <span className="min-w-0 flex-1 text-foreground">{o.label}</span>
                                {clipped.length > 0 && (
                                    <span className="truncate text-amber-400/90">clips {clipped.join(', ')}</span>
                                )}
                                <span className="shrink-0 tabular-nums text-muted-foreground">{o.width} × {o.height}</span>
                            </button>
                        );
                    })}
                </div>
                <div className="mt-1 flex items-center gap-1.5 border-t border-border/60 px-2 pt-2">
                    <Text size="xs" span dimmed className="mr-auto">Custom</Text>
                    <NumberField
                        value={custom.width} min={1} ariaLabel="Width" clearable={false}
                        onChange={v => setCustom(c => ({ ...c, width: v || 1 }))}
                    />
                    <Text size="xs" span dimmed>×</Text>
                    <NumberField
                        value={custom.height} min={1} ariaLabel="Height" clearable={false}
                        onChange={v => setCustom(c => ({ ...c, height: v || 1 }))}
                    />
                    <Button size="xs" className="h-7" onClick={() => apply(custom.width, custom.height)}>Set</Button>
                </div>
                {customClips.length > 0 && (
                    <Text size="xs" className="px-2 pt-1 text-amber-400/90">Clips {customClips.join(', ')}</Text>
                )}
            </PopoverContent>
        </Popover>
    );
});

function CopyUrl({ url, label }) {
    const copyable = useCopyableUrl(url);
    return (
        <CopyButton value={copyable}>
            {({ copied, copy }) => (
                <Button size="xs" variant="ghost" onClick={copy} className="shrink-0">
                    {copied
                        ? <><Check size={11} className="mr-0.5" /> Copied</>
                        : <><Copy size={11} className="mr-0.5" /> {label}</>}
                </Button>
            )}
        </CopyButton>
    );
}

/*
 * WHERE IT IS ON SCREEN — the scenes holding a source for it, one press to
 * add it to the scene being built (both sides of a per-side one), and Copy URL
 * whatever OBS is doing. Any other scene is the rack's + Add.
 * Delete is on the container's row in the list.
 */
const DetailFoot = memo(function DetailFoot({ def, scenes, connected }) {
    // The scene the producer is building: studio mode's preview, else program.
    const scene = useObsStore(s => (s.studioMode ? s.previewScene : s.programScene) || null);
    const [adding, setAdding] = useState(false);
    const sides = useSideLabels();
    // One container, or one source per side — each side its own URL.
    const targets = def.perSide ? [1, 2] : [null];
    const urlFor = side => absoluteOverlayUrl(containerUrl(def.id, side));
    const nameFor = side => (side ? `${def.name} ${sides.label(side)}` : def.name);
    // Which sides the current scene already has a source for.
    const held = useObsStore(useShallow((s) => {
        const out = [];
        for (const it of (scene && s.sceneItems?.[scene]) || []) {
            if (!it?.url || containerOfSource(it.url) !== def.id) continue;
            let team = null;
            try { team = Number(new URL(it.url).searchParams.get('team')) || null; } catch { /* keep */ }
            out.push(def.perSide ? (team === 2 ? 2 : 1) : null);
        }
        return out;
    }));
    const missing = targets.filter(side => !held.includes(side));

    // ONE press: every side this scene lacks, hidden, like every console add
    // path — the eye on its row is the deliberate act that puts it on air.
    const addHere = async () => {
        setAdding(true);
        try {
            for (const side of missing) {
                await useObsStore.getState().addBrowserSource({
                    inputName: nameFor(side), url: urlFor(side), width: def.width, height: def.height,
                    sceneName: scene, enabled: false,
                });
            }
            notifications.show({
                color: 'green',
                message: `Added ${def.name} to ${scene} — hidden. Flip it on when you're ready.`,
            });
        } catch (e) {
            notifications.show({ color: 'red', message: e?.message || 'Failed to add to OBS' });
        }
        setAdding(false);
    };

    return (
        <div className="flex flex-wrap items-center gap-2 border-t border-border/60 pt-3">
            {connected && scenes.length > 0 && (
                <Text size="xs" span dimmed className="min-w-0 truncate">In {scenes.join(', ')}</Text>
            )}
            {connected && scene && missing.length > 0 && (
                <Button size="xs" variant="secondary" disabled={adding} onClick={addHere}>
                    <Plus /> {adding ? 'Adding…' : `Add to ${scene}`}
                </Button>
            )}
            {targets.map(side => (
                <CopyUrl key={side ?? 'one'} url={urlFor(side)} label={side ? `Copy ${sides.label(side)} URL` : 'Copy URL'} />
            ))}
        </div>
    );
});
