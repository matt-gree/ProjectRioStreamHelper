import { memo, useMemo, useState } from 'react';
import { Check, Layers, Link2, Plus, Trash2 } from 'lucide-react';
import { useSettingsStore } from '../../../context/store';
import { useObsStore } from '../../../context/obs';
import { usePersistentState } from '../../../hooks/usePersistentState';
import { cn } from '../../../lib/utils';
import { Stack, Text } from '../../../components/ui/primitives';
import { Button } from '../../../components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '../../../components/ui/popover';
import { KIT_INPUT } from '../kit';
import {
    ALL, FOLLOW, LOOK_GROUP_CHOICE_KEY, LOOK_GROUPS_KEY,
    groupsOf, looksInGroup, newGroupId, planLink, resolveGroup,
} from './look-groups';

/*
 * The Look row's group control — which group's looks the picker offers, and the
 * place groups are made, linked to an OBS scene collection, and deleted. The
 * model and its rules are in look-groups.js (this file is its UI).
 */

const NO_GROUPS = Object.freeze({});
const validChoice = (v) => v === null || typeof v === 'string';

export function useLookGroups() {
    const bag = useSettingsStore(s => s?.production?.look_groups ?? NO_GROUPS);
    const groups = useMemo(() => groupsOf(bag), [bag]);
    const collection = useObsStore(s => (s.status === 'connected' ? s.sceneCollection : null));
    const [choice, setChoice] = usePersistentState(LOOK_GROUP_CHOICE_KEY, FOLLOW, validChoice);
    const active = useMemo(() => resolveGroup(choice, groups, collection), [choice, groups, collection]);
    return { groups, collection, choice, setChoice, active };
}

export function activeGroupLabel(active, groups) {
    if (active.all) return 'All looks';
    return groups.find(g => g.id === active.id)?.name ?? 'Ungrouped';
}

export const LookGroupMenu = memo(function LookGroupMenu() {
    const { groups, collection, choice, setChoice, active } = useLookGroups();
    const [open, setOpen] = useState(false);
    const [name, setName] = useState('');
    const [confirming, setConfirming] = useState(null);

    // A group the producer just made is the one they want to see.
    const create = (groupName, linkTo = null) => {
        const v = String(groupName ?? '').trim();
        if (!v) return;
        const id = newGroupId(groups.map(g => g.id));
        const store = useSettingsStore.getState();
        store.applyBatch([
            { key: `${LOOK_GROUPS_KEY}.${id}`, value: { name: v, collection: null } },
            ...(linkTo ? planLink(groups, id, linkTo) : []),
        ]);
        setChoice(linkTo ? FOLLOW : id);
        setName('');
    };

    const toggleLink = (g) => {
        const to = g.collection && g.collection === collection ? null : collection;
        useSettingsStore.getState().applyBatch(planLink(groups, g.id, to));
    };

    // Deleting a group never deletes a look: its looks go back to ungrouped.
    const remove = (g) => {
        const store = useSettingsStore.getState();
        store.applyBatch([], [...looksInGroup(store.overlays, g.id), `${LOOK_GROUPS_KEY}.${g.id}`]);
        if (choice === g.id) setChoice(FOLLOW);
        setConfirming(null);
    };

    const followHint = !collection
        ? 'OBS not connected — ungrouped looks only'
        : active.linked ? `${collection} → ${active.linked.name}` : `${collection} has no group`;
    const unlinkedCollection = collection && !groups.some(g => g.collection === collection);

    return (
        <Popover open={open} onOpenChange={(o) => { setOpen(o); if (!o) setConfirming(null); }}>
            <PopoverTrigger asChild>
                <Button size="xs" variant="ghost" className="h-7 max-w-40 text-muted-foreground"
                    aria-label="Look group" title="Which looks this picker offers">
                    <Layers /> <span className="truncate">{activeGroupLabel(active, groups)}</span>
                </Button>
            </PopoverTrigger>
            <PopoverContent align="start" className="w-72 p-2">
                <Stack gap="xs">
                    <Text size="xs" className="px-1 font-semibold uppercase tracking-wider text-muted-foreground">
                        Show looks from
                    </Text>
                    <Choice on={choice === FOLLOW || (!!choice && choice !== ALL && !groups.some(g => g.id === choice))}
                        onClick={() => setChoice(FOLLOW)} label="OBS scene collection" hint={followHint} />
                    {groups.map(g => (
                        <div key={g.id} className="flex items-center gap-1">
                            <Choice on={choice === g.id} onClick={() => setChoice(g.id)} label={g.name}
                                hint={g.collection ? `Linked to ${g.collection}` : null} className="flex-1" />
                            <Button size="xs" variant="ghost"
                                className={cn('h-7 w-7 p-0', g.collection ? 'text-primary' : 'text-muted-foreground')}
                                disabled={!collection && !g.collection}
                                aria-label={g.collection === collection && collection
                                    ? `Unlink ${g.name} from ${collection}`
                                    : collection ? `Link ${g.name} to ${collection}` : `Unlink ${g.name}`}
                                title={g.collection === collection && collection
                                    ? `Unlink from ${collection}`
                                    : collection ? `Link to ${collection}` : (g.collection ? `Unlink from ${g.collection}` : 'Connect OBS to link')}
                                onClick={() => (collection ? toggleLink(g)
                                    : useSettingsStore.getState().applyBatch(planLink(groups, g.id, null)))}
                            >
                                <Link2 />
                            </Button>
                            {confirming === g.id ? (
                                <Button size="xs" variant="destructive" className="h-7" onClick={() => remove(g)}>
                                    Delete
                                </Button>
                            ) : (
                                <Button size="xs" variant="ghost" className="h-7 w-7 p-0 text-muted-foreground hover:text-destructive"
                                    aria-label={`Delete group ${g.name}`} title="Delete group — its looks become ungrouped"
                                    onClick={() => setConfirming(g.id)}>
                                    <Trash2 />
                                </Button>
                            )}
                        </div>
                    ))}
                    <Choice on={choice === ALL} onClick={() => setChoice(ALL)} label="All looks" />
                    <div className="mt-1 flex items-center gap-1 border-t border-border pt-2">
                        <input
                            aria-label="New group name" placeholder="New group" value={name}
                            onChange={e => setName(e.target.value)}
                            onKeyDown={(e) => { if (e.key === 'Enter') create(name); }}
                            className={cn(KIT_INPUT, 'flex-1')}
                        />
                        <Button size="xs" variant="ghost" className="h-7 w-7 p-0" aria-label="Add group"
                            disabled={!name.trim()} onClick={() => create(name)}>
                            <Plus />
                        </Button>
                    </div>
                    {unlinkedCollection && (
                        <Button size="xs" variant="ghost" className="h-7 justify-start text-muted-foreground"
                            onClick={() => create(collection, collection)}>
                            <Plus /> <span className="truncate">Group for {collection}</span>
                        </Button>
                    )}
                </Stack>
            </PopoverContent>
        </Popover>
    );
});

function Choice({ on, onClick, label, hint, className }) {
    return (
        <button type="button" role="menuitemradio" aria-checked={on} onClick={onClick}
            className={cn('flex min-w-0 items-start gap-2 rounded px-1 py-1 text-left hover:bg-muted', className)}>
            <Check className={cn('mt-0.5 size-3.5 shrink-0', on ? 'text-primary' : 'invisible')} />
            <span className="min-w-0">
                <span className="block truncate text-xs text-foreground">{label}</span>
                {hint && <span className="block truncate text-[10px] text-muted-foreground">{hint}</span>}
            </span>
        </button>
    );
}
