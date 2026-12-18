/*
 * LOOK GROUPS — named sets of looks, so one event's looks stay out of every
 * other event's Look pickers.
 *
 *   production.look_groups.{gid} = { name, collection: string | null }
 *   overlays.{type}.looks.{id}.group = gid      (absent = ungrouped)
 *
 * A group is the PRODUCER'S: they name it and file looks into it. It may also
 * be LINKED to an OBS scene collection, and while that collection is open the
 * console shows that group's looks without being asked — open tonight's
 * collection and tonight's looks are there, open your usual one and they aren't.
 *
 * The group is only a FILTER on the console. Nothing on air reads it: a source
 * wears a look by id (`?look=`), so a source wearing a look from a group that is
 * not shown keeps wearing it, and its own picker always lists it.
 *
 * Which group the picker shows is a browser-local CHOICE (per-producer
 * workspace, like the rack's selection): FOLLOW (the group linked to the open
 * collection, else ungrouped looks only), a group by id, or ALL. A stored id
 * naming a deleted group is resolved at read time as FOLLOW.
 */

export const LOOK_GROUPS_KEY = 'production.look_groups';
export const LOOK_GROUP_CHOICE_KEY = 'prsh.ui.production.lookGroup';
export const FOLLOW = null;
export const ALL = 'all';

const isBag = (v) => !!v && typeof v === 'object' && !Array.isArray(v);

// Every group, in the order it was made.
export function groupsOf(bag) {
    if (!isBag(bag)) return [];
    return Object.entries(bag)
        .filter(([, g]) => isBag(g))
        .map(([id, g]) => ({ id, name: g.name || 'Untitled group', collection: g.collection || null }));
}

/*
 * What the picker shows: `{ id, all, follow, linked }` — `id` the group whose
 * looks are offered (null = ungrouped only), `all` every look, `follow` whether
 * that answer came from the open collection, `linked` the group linked to it.
 */
export function resolveGroup(choice, groups, collection) {
    const linked = collection ? groups.find(g => g.collection === collection) ?? null : null;
    if (choice === ALL) return { id: null, all: true, follow: false, linked };
    const picked = choice ? groups.find(g => g.id === choice) : null;
    if (picked) return { id: picked.id, all: false, follow: false, linked };
    return { id: linked?.id ?? null, all: false, follow: true, linked };
}

/*
 * The looks a picker lists: ungrouped ones, the shown group's, and — whatever
 * the filter — the one this source is wearing. A look naming a group that no
 * longer exists counts as ungrouped.
 */
export function visibleLooks(looks, active, wornId, groups) {
    if (active.all) return looks;
    const known = new Set(groups.map(g => g.id));
    return looks.filter(l => !l.group || !known.has(l.group) || l.group === active.id || l.id === wornId);
}

// The group a new look is filed in: the one shown, if one is.
export const groupForNewLook = (active) => (active.all ? null : active.id);

// A new group's id. Lowercase alphanumerics, so it is a safe settings key.
export function newGroupId(taken = []) {
    const used = new Set(taken);
    for (;;) {
        const id = `g${Math.random().toString(36).slice(2, 8)}`;
        if (!used.has(id)) return id;
    }
}

// The settings keys that file a look in `gid`, across every element.
export function looksInGroup(overlays, gid) {
    const keys = [];
    for (const [type, bag] of Object.entries(overlays ?? {})) {
        for (const [id, look] of Object.entries(isBag(bag?.looks) ? bag.looks : {})) {
            if (isBag(look) && look.group === gid) keys.push(`overlays.${type}.looks.${id}.group`);
        }
    }
    return keys;
}

/*
 * The writes that link `gid` to `collection` (null = unlink). A collection
 * answers to ONE group, or FOLLOW could not say which to show — so any other
 * group linked to it is unlinked in the same commit.
 */
export function planLink(groups, gid, collection) {
    const sets = [{ key: `${LOOK_GROUPS_KEY}.${gid}.collection`, value: collection || null }];
    if (collection) {
        for (const g of groups) {
            if (g.id !== gid && g.collection === collection) {
                sets.push({ key: `${LOOK_GROUPS_KEY}.${g.id}.collection`, value: null });
            }
        }
    }
    return sets;
}
