import { memo, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { Check, Copy, Eye, EyeOff, Plus } from 'lucide-react';
import { useObsStore } from '../../../context/obs';
import { Button } from '../../../components/ui/button';
import { CopyButton } from '../../../components/ui/copy-button';
import { SimpleTooltip } from '../../../components/ui/simple-tooltip';
import { notifications } from '../../../lib/notify';
import { IconToggle } from '../kit';
import {
    absoluteOverlayUrl, instanceUrl, placementDims, setSourceVisibility, useDisplayedEnabled,
} from '../board/bindings';
import { lookNameForUrl, sourceNameFor } from './sourcename';
import { useSettingsStore } from '../../../context/store';
import { sideLabel, useSideLabels } from '../sides';
import { useActiveBoards } from '../board/boards';
import { useContainerPush } from '../containers/feeds';
import { useContainerOf, useMemberScope, useSharedContainers } from '../containers/containers';
import { isFedPlacement, slotOf } from './placements';
import { sideOfVariant } from './instances';
import { StagedDot } from '../controls';
import { useCopyableUrl } from '../../../lib/obs-reach';

/*
 * The source strip — the OBS transport contract every stage panel wears in its
 * header (production-console-contract skill).
 *
 * THREE SLOTS, ALWAYS THIS ORDER, ALWAYS THIS PLACE — led by one that is
 * always there (Copy URL, the OBS-independent path):
 *
 *     [ COPY ]   [ BIND ]   [ AIR ]   [ PUSH ]
 *      its URL    add to     show/     hand content to the
 *      (always)   OBS        hide      shared container (fed only)
 *
 * It sits immediately right of the panel's state chip, and the two read the
 * SAME binding: the chip says what the source is doing, the strip is the verb
 * set for doing something about it. They cannot disagree.
 *
 * Slots are progressive, not conditional-by-element: an unbound element shows
 * only Bind, because Air and Push would have nothing to act on. Once bound,
 * Bind retires and Air appears. This is why the old dead-end prose ("add its
 * browser source in OBS") is gone — the panel that told you what to do now
 * does it.
 *
 * WHICH SOURCE the strip acts on follows the PLACEMENT, and this is the whole
 * reason one strip can serve both:
 *   its own row  → the element's own dedicated source.
 *   a container  → the SHARED CONTAINER it is a member of. "On air" for a
 *                  member has never meant anything else, and Push is the slot
 *                  that distinguishes its content from the container carrying
 *                  it.
 * Not the element: a member that owns a source is both, one row each, and
 * asking the element answered with whichever kind it was declared as — which
 * is how a dedicated source ended up wearing a Push (see placementFlavor).
 *
 * The strip is a STAGE surface. Rail cards keep their quick face (visibility as
 * row one) — a QuickCard header is 8px shorter and already spoken for. Both
 * route through the same hooks, so the two surfaces stay honest.
 */

// Where a newly-added source should land: the studio preview scene when Studio
// Mode is on (that is what preview is FOR — build it off-air, then Take), else
// the program scene.
function useAddTargetScene() {
    return useObsStore(useShallow(s => (
        s.studioMode && s.previewScene ? s.previewScene : s.programScene
    )));
}

// What Bind would create for this element: its own layout for a direct
// element, and for a fed one the source of the container whose roster names it
// — sized and named from the definition, since that is the only place a
// container's name and native size live.
function useBindTarget(element, board, placement) {
    const containers = useSharedContainers();
    const boards = useActiveBoards();
    const { mode } = useSideLabels();
    const { container } = useContainerOf(element);
    const variant = placement?.variant ?? '';
    if (!isFedPlacement(placement)) {
        // Board-scoped: create the source for the board the panel is pointed at.
        // Suffix the name only on a multi-board rig — otherwise the producer
        // gets two identically-named sources they can tell apart only by opening
        // the URL, and on a single-board rig a "1" that means nothing.
        // A size or side variant is a different source and earns its own name —
        // two browser sources both called "Scoreboard" that differ only by
        // dimensions is the thing a producer can't undo later without opening
        // each one. Named by the one function every add path shares
        // (./sourcename), so Bind and the Add picker agree.
        const dims = placementDims({ element, variant });
        return {
            inputName: sourceNameFor({ element, variant, board, boards, mode, lookName: lookNameForUrl(instanceUrl(element, board, variant), useSettingsStore.getState().overlays) }),
            url: instanceUrl(element, board, variant),
            width: dims.width,
            height: dims.height,
        };
    }
    // The row's OWN container, not a lookup from the element: a
    // container-scoped member may sit on several rosters (that exception is
    // what makes a mirrored pair buildable), so asking `useContainerOf` here is
    // a coin flip between the two sides.
    const entry = containers.find(c => c.id === (placement?.slot ?? container));
    // A per-side container's slot binds ITS side's source.
    const side = entry?.perSide ? (sideOfVariant(variant) ?? 1) : null;
    return {
        inputName: entry ? (side ? `${entry.name} ${sideLabel(side, mode)}` : entry.name) : element.name,
        url: entry ? `${entry.url}${side ? `&team=${side}` : ''}` : element.url,
        width: entry?.width || element.width,
        height: entry?.height || element.height,
    };
}

/*
 * The standing slot — Copy URL. Always, whatever OBS is doing.
 *
 * It began as what Bind turned into with OBS closed, and that tied an
 * OBS-independent verb to the connection: a producer whose OBS is on another
 * machine is exactly the one who is also connected to a local one, and the
 * moment a source was bound the URL left the panel altogether. Nothing about
 * copying a string needs OBS, so nothing about OBS decides whether it shows.
 *
 * WHICH URL follows the same placement as every other slot: a bound source's
 * own URL as OBS holds it (a producer's `?intro=0` and all), else what Bind
 * would create — same builder, so what they paste is what Add would have made.
 *
 * It LEADS the strip rather than joining the end: the header right-anchors the
 * strip, so a constant slot on the leading edge leaves Bind · Air · Push
 * exactly where they have always been.
 */
const CopySlot = memo(function CopySlot({ element, board, placement }) {
    const target = useBindTarget(element, board, placement);
    const url = placement?.item?.url || absoluteOverlayUrl(target.url);
    // The LAN address while PRSH listens on one: it pastes into OBS on either machine.
    const copyable = useCopyableUrl(url);
    return (
        <CopyButton value={copyable}>
            {({ copied, copy }) => (
                <SimpleTooltip label={
                    copied
                        ? 'Copied — paste it into a browser source'
                        : placement?.item?.url
                            ? `Copy the URL “${placement.item.sourceName}” is loading`
                            : `Copy this overlay’s URL (${target.width}×${target.height})`
                }>
                    <Button size="xs" variant="secondary" onClick={copy} className="shrink-0">
                        {copied
                            ? <><Check size={11} className="mr-0.5" /> Copied</>
                            : <><Copy size={11} className="mr-0.5" /> Copy URL</>}
                    </Button>
                </SimpleTooltip>
            )}
        </CopyButton>
    );
});

/*
 * Slot 1 — Bind. Only while the element has no source we can see, and only
 * with OBS connected — it is the one verb that needs the connection, and with
 * none the Copy URL beside it is the whole answer.
 *
 * Adds HIDDEN (enabled: false). Adding a source is setup, and setup must never
 * be the thing that puts something on the broadcast — the Air switch beside it
 * is the one deliberate act that does. (The old Setup layout browser added
 * VISIBLE, because it was a setup surface with nothing live to disturb; it's
 * gone now, and every console add path is hidden.)
 */
const BindSlot = memo(function BindSlot({ element, board, placement }) {
    const status = useObsStore(s => s.status);
    const scene = useAddTargetScene();
    const target = useBindTarget(element, board, placement);
    const [adding, setAdding] = useState(false);

    if (status !== 'connected') return null;

    const add = async () => {
        setAdding(true);
        try {
            const res = await useObsStore.getState().addBrowserSource({
                ...target, sceneName: scene, enabled: false,
            });
            notifications.show({
                message: `Added “${res.inputName}” to ${res.sceneName} — hidden. Flip it on when you're ready.`,
                color: 'green',
            });
        } catch (e) {
            notifications.show({ message: e?.message || 'Failed to add to OBS', color: 'red' });
        }
        setAdding(false);
    };

    return (
        <SimpleTooltip label={scene ? `Add to “${scene}”, hidden` : 'No scene to add into'}>
            <Button
                size="xs" variant="secondary" onClick={add} disabled={adding || !scene}
                className="shrink-0"
            >
                <Plus size={11} className="mr-0.5" />
                {adding ? 'Adding…' : 'Add to OBS'}
            </Button>
        </SimpleTooltip>
    );
});

/*
 * Slot 2 — Air. Show/hide, staging-aware exactly as the body row it replaces
 * was (setSourceVisibility owns the gateway).
 *
 * An eye, not a switch. A switch is a chunky two-state track that wants a label
 * to its left, and this strip has no room for one — it would be the loudest
 * thing in a 36px header that already states its status in the chip. The kit's
 * IconToggle is the console's existing on/off idiom and reads at a glance:
 * open eye = visible, struck eye = hidden. Its engaged tone is rio, not
 * emerald, so the ONLY emerald in the header stays the AIR chip.
 */
const AirSlot = memo(function AirSlot({ binding }) {
    const { enabled, staged } = useDisplayedEnabled(binding.scene, binding.item);
    // Say WHERE, because with scenes as the grouping axis the same overlay can
    // be a row in three of them and "on air" is true of at most one.
    const where = binding.where === 'program' ? 'on air'
        : binding.where === 'preview' ? 'in preview'
            : `in ${binding.scene}`;
    return (
        <>
            <StagedDot show={staged} />
            <IconToggle
                icon={Eye} offIcon={EyeOff} on={enabled}
                label={`${enabled ? 'Hide' : 'Show'} ${binding.item.sourceName} ${where}`}
                onClick={() => setSourceVisibility(binding.scene, binding.item, !enabled)}
            />
        </>
    );
});

/*
 * Slot 3 — Push (fed elements only). Whether THIS element's content is the one
 * the shared container is carrying.
 *
 * Deliberately uniform across fed elements, including the pickable ones where
 * "picking IS feeding": there the slot reads Clear once something is fed, and a
 * disabled Push before anything ever has been. A slot that appears and vanishes
 * per element is the mishmash this contract exists to end — one that stays put
 * and goes honestly grey is not.
 */
const PushSlot = memo(function PushSlot({ element, container }) {
    // The container's own frame of reference, not board 1 — it is what decides
    // which board a suggestion is drawn from (../containers useMemberScope).
    const { scoreboard } = useMemberScope(element, container);
    const { mine, staged, canPush, toggle } = useContainerPush(element, scoreboard, container);
    return (
        <>
            <StagedDot show={staged} />
            <SimpleTooltip label={
                mine ? 'Take this off the container'
                    : canPush ? 'Put this on the container'
                        : 'Pick content in the panel first'
            }>
                <span className="shrink-0">
                    <Button
                        size="xs" variant={mine ? 'ghost' : 'default'}
                        disabled={!mine && !canPush} onClick={toggle}
                    >
                        {mine ? 'Clear' : 'Push'}
                    </Button>
                </span>
            </SimpleTooltip>
        </>
    );
});

/*
 * The strip. Pass as PanelShell's `primaryAction`.
 *
 * The source it commands is the SELECTED PLACEMENT's — this element, in this
 * scene — handed down rather than re-resolved here, which is what stops the
 * header from toggling one scene's copy while the row the producer clicked
 * meant another's. For a fed element the placement is the shared container it
 * feeds, exactly as before: "on air" for a fed element has never meant anything
 * else, and Push is the slot that distinguishes its content from the container
 * carrying it.
 *
 * Bind still renders when there is no placement. With unbound rack rows gone
 * that is no longer the fresh-rig case (the rack's + is), but it remains the
 * live one: delete a shared container's source while its fed element is on the
 * stage and this is the panel that puts it back.
 *
 * Desks render nothing here: they have no OBS source (chip DESK), and letting a
 * desk's own actions colonise this slot would cost the strip the one thing that
 * makes it scannable — that its position always means the same three verbs.
 */
export const SourceStrip = memo(function SourceStrip({ element, board, placement }) {
    /*
     * PUSH IS A SLOT'S VERB, NOT AN ELEMENT'S. It renders for a row that IS a
     * member's place on a container — where handing the container this
     * element's content is the only thing "putting it up" can mean. The same
     * element's own dedicated source has nothing to push into and gets the eye
     * alone; it used to get a Push aimed at whichever container claimed the
     * element, or at none, which is how the Character Spotlight's own panel
     * ended up offering a button whose only outcome was an explanation.
     */
    return (
        <div className="flex shrink-0 items-center gap-1.5">
            <CopySlot element={element} board={board} placement={placement} />
            {placement?.item
                ? <AirSlot binding={placement} />
                : <BindSlot element={element} board={board} placement={placement} />}
            {isFedPlacement(placement) && <PushSlot element={element} container={slotOf(placement)} />}
        </div>
    );
});
