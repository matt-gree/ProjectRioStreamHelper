import { describe, it, expect } from 'vitest';
import {
    ALL, FOLLOW, groupForNewLook, groupsOf, looksInGroup, newGroupId, planLink, resolveGroup, visibleLooks,
} from './look-groups';

const groups = groupsOf({
    gslice: { name: 'SLICE', collection: 'Slice 26' },
    gleague: { name: 'League', collection: null },
});
const looks = [
    { id: 'kmain', name: 'Plain' },
    { id: 'kbreak', name: 'Break', group: 'gslice' },
    { id: 'kwide', name: 'Wide', group: 'gleague' },
    { id: 'korphan', name: 'Orphan', group: 'ggone' },
];
const ids = (ls) => ls.map(l => l.id);

describe('look groups', () => {
    it('follows the open OBS collection to the group linked to it', () => {
        const a = resolveGroup(FOLLOW, groups, 'Slice 26');
        expect(a).toMatchObject({ id: 'gslice', follow: true, all: false });
        expect(ids(visibleLooks(looks, a, null, groups))).toEqual(['kmain', 'kbreak', 'korphan']);
        expect(groupForNewLook(a)).toBe('gslice');
    });

    // The usual collection has no group: only ungrouped looks, so tonight's stay out.
    it('shows ungrouped looks only on a collection with no group, or with OBS closed', () => {
        for (const collection of ['Standard', null]) {
            const a = resolveGroup(FOLLOW, groups, collection);
            expect(a.id).toBeNull();
            expect(ids(visibleLooks(looks, a, null, groups))).toEqual(['kmain', 'korphan']);
            expect(groupForNewLook(a)).toBeNull();
        }
    });

    it('honours a picked group over the collection, and ALL over everything', () => {
        expect(resolveGroup('gleague', groups, 'Slice 26')).toMatchObject({ id: 'gleague', follow: false });
        const all = resolveGroup(ALL, groups, 'Slice 26');
        expect(ids(visibleLooks(looks, all, null, groups))).toEqual(ids(looks));
        expect(groupForNewLook(all)).toBeNull();
        // A remembered id naming a deleted group is FOLLOW.
        expect(resolveGroup('ggone', groups, 'Slice 26')).toMatchObject({ id: 'gslice', follow: true });
    });

    // A source's own picker must always list what it wears, or it would read as Main.
    it('always offers the look being worn', () => {
        const a = resolveGroup(FOLLOW, groups, 'Standard');
        expect(ids(visibleLooks(looks, a, 'kwide', groups))).toContain('kwide');
    });

    it('links a collection to one group only', () => {
        expect(planLink(groups, 'gleague', 'Slice 26')).toEqual([
            { key: 'production.look_groups.gleague.collection', value: 'Slice 26' },
            { key: 'production.look_groups.gslice.collection', value: null },
        ]);
        expect(planLink(groups, 'gslice', null)).toEqual([
            { key: 'production.look_groups.gslice.collection', value: null },
        ]);
    });

    it('finds every look filed in a group, across elements', () => {
        const overlays = {
            statsbar: { looks: { ka: { name: 'A', group: 'gslice' }, kb: { name: 'B' } } },
            roster: { looks: { kc: { name: 'C', group: 'gslice' } } },
            global: { accentColor: '#fff' },
        };
        expect(looksInGroup(overlays, 'gslice')).toEqual([
            'overlays.statsbar.looks.ka.group', 'overlays.roster.looks.kc.group',
        ]);
        expect(newGroupId(['gx'])).toMatch(/^g[a-z0-9]+$/);
    });
});
