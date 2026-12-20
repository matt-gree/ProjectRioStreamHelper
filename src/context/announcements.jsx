import { useEffect, useRef } from 'react';
import { toast } from 'sonner';
import { ExternalLink } from 'lucide-react';
import { Anchor, Stack, Text } from '../components/ui/primitives';
import { Button } from '../components/ui/button';
import { useSocket, useSocketSubscribe } from './socket';
import { openUpdateSettings } from './updater';

// Maps a severity to the matching sonner toast variant.
const SEVERITY_VARIANT = {
    info: 'info',
    success: 'success',
    warn: 'warning',
    warning: 'warning',
    error: 'error',
    critical: 'error',
};

// The release toast. Its one job is to get the producer to Settings →
// Updates, where the download and the restart are two presses they time —
// so the press is the toast's only filled control, and "What's new" sits
// beside it as a quiet second rather than a third line of red text under it.
// Pressing Update… dismisses the toast: it otherwise sat over the header of
// the Settings modal it had just opened, and the Settings row carries the
// update from there (closing hides it for this session only, as for any
// announcement).
function renderUpdate(item, toastId) {
    return (
        <div className="mt-1 flex items-center gap-1.5">
            <Button
                size="sm"
                className="h-7 px-3 text-xs"
                onClick={() => { toast.dismiss(toastId); openUpdateSettings(); }}
            >
                Update…
            </Button>
            {item.link_url && (
                <Button asChild variant="ghost" size="sm" className="h-7 px-2 text-xs text-muted-foreground">
                    <a href={item.link_url} target="_blank" rel="noopener noreferrer">
                        {item.link_text || 'What’s new'}
                        <ExternalLink className="size-3" />
                    </a>
                </Button>
            )}
        </div>
    );
}

function renderAnnouncement(item) {
    return (
        <Stack gap="xs">
            {item.body && <Text size="sm">{item.body}</Text>}
            {item.link_url && (
                <Anchor
                    href={item.link_url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-sm font-medium"
                >
                    {item.link_text || 'Open link'} →
                </Anchor>
            )}
        </Stack>
    );
}

export default function AnnouncementsListener() {
    const socket = useSocket();
    const shownRef = useRef(new Set());

    const show = (items) => {
        for (const item of items) {
            if (!item?.id || shownRef.current.has(item.id)) continue;
            shownRef.current.add(item.id);
            const variant = SEVERITY_VARIANT[item.severity] || 'info';
            // Closing the toast only hides it for this session. Announcements
            // reappear on next app launch until the user clicks
            // "Clear announcements" in Settings or they expire.
            const id = `announcement-${item.id}`;
            if (item.action === 'update') {
                toast(item.title, {
                    id,
                    description: renderUpdate(item, id),
                    duration: Infinity,
                    closeButton: true,
                    classNames: { title: 'text-sm font-semibold' },
                });
                continue;
            }
            toast[variant](item.title, {
                id,
                description: renderAnnouncement(item),
                duration: Infinity,
                closeButton: true,
            });
        }
    };

    useSocketSubscribe('v1.announcements.set', (payload) => {
        const items = payload?.items || [];
        // Hide any on-screen toasts no longer in the active list
        // (e.g. user clicked "Clear announcements" in Settings).
        const activeIds = new Set(items.map(i => i.id));
        for (const id of Array.from(shownRef.current)) {
            if (!activeIds.has(id)) {
                toast.dismiss(`announcement-${id}`);
                shownRef.current.delete(id);
            }
        }
        show(items);
    });

    useEffect(() => {
        const fetchInitial = () => {
            socket.emit('v1.announcements.get', {}, (resp) => {
                if (resp?.items) show(resp.items);
            });
        };
        if (socket.connected) fetchInitial();
        else socket.once('connect', fetchInitial);
        return () => socket.off('connect', fetchInitial);
    }, [socket]);

    return null;
}
