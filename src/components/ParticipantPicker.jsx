import { useEffect, useMemo, useState } from "react";
import { ChevronsUpDown, UserPlus, Check, X } from "lucide-react";
import { useShallow } from "zustand/react/shallow";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
    Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList,
} from "@/components/ui/command";
import { cn } from "@/lib/utils";
import { useParticipantsStore } from "../context/participants";

/* ------------------------------------------------------------------ *
 * ParticipantPicker — the one shared "pick a person" primitive.
 *
 * Resolves an existing address-book row or, on no match, creates one
 * (create-on-enrich) — and optionally lets the user use the raw typed
 * text without saving (the manual escape hatch, for fields like a
 * scoreboard's Rio Name).
 *
 * Props:
 *   value        current display string (e.g. the bound rioName)
 *   selectedId   optional registry id of the current selection. When given, the
 *                checkmark is keyed on row identity (p.id === selectedId) instead
 *                of matching the display string against each row's rioName — the
 *                latter mis-marks when the shown value is a display tag, or when
 *                two people collide on a name.
 *   onResolve    (row) => void     — a registry row was chosen/created
 *   onClear      () => void        — optional; adds a "Clear" row at the top
 *                                    (shown only while something is selected) so
 *                                    a pick can be taken back to unset.
 *   onRawValue   (text) => void    — optional; "Use 'X'" without saving.
 *                                    Omit to force registry-only selection.
 *   buildCreate  (query) => partial for POST /participants. Default seeds
 *                identities.rioName + display.tag from the typed text.
 *   placeholder, leftSection, className, disabled
 * ------------------------------------------------------------------ */
const defaultBuildCreate = (q) => ({
    identities: { rioName: q },
    display: { tag: q },
});

export default function ParticipantPicker({
    value = "",
    selectedId = null,
    onResolve,
    onClear,
    onRawValue,
    buildCreate = defaultBuildCreate,
    placeholder = "Pick or type a name…",
    searchPlaceholder = "Search address book…",
    leftSection = null,
    className,
    disabled = false,
}) {
    const [open, setOpen] = useState(false);
    const [query, setQuery] = useState("");
    const [busy, setBusy] = useState(false);

    const { participants, books, load, create } = useParticipantsStore(useShallow(s => ({
        participants: s.participants,
        books: s.books,
        load: s.load,
        create: s.create,
    })));

    // Lazy-load the registry the first time a picker is opened anywhere.
    useEffect(() => { if (open) load(); }, [open, load]);

    const q = query.trim();
    const ql = q.toLowerCase();
    const matches = useMemo(() => {
        if (!ql) return participants;
        return participants.filter(p => {
            const tag = (p.display?.tag || "").toLowerCase();
            const rio = (p.identities?.rioName || "").toLowerCase();
            const full = (p.display?.fullName || "").toLowerCase();
            return tag.includes(ql) || rio.includes(ql) || full.includes(ql);
        });
    }, [participants, ql]);

    /*
     * Sectioned by BOOK, main first. The same person can be kept in the main
     * book and in a league's, and two identical rows with no heading between
     * them is a coin toss for the producer picking one.
     */
    const grouped = useMemo(() => {
        const order = books.length ? books.map(b => b.id) : ["main"];
        const nameOf = Object.fromEntries(books.map(b => [b.id, b.name]));
        const byBook = new Map(order.map(id => [id, []]));
        for (const p of matches) {
            const id = p.book || "main";
            if (!byBook.has(id)) byBook.set(id, []);
            byBook.get(id).push(p);
        }
        return [...byBook.entries()]
            .filter(([, rows]) => rows.length)
            .map(([id, rows]) => ({
                id, rows,
                heading: id === "main" || !nameOf[id] ? "Address book" : nameOf[id],
            }));
    }, [matches, books]);

    // Exact existing match suppresses the "Add" affordance (avoids dupes).
    const exact = useMemo(
        () => participants.some(p =>
            (p.identities?.rioName || "").toLowerCase() === ql ||
            (p.display?.tag || "").toLowerCase() === ql
        ),
        [participants, ql]
    );

    const choose = (row) => {
        setOpen(false);
        setQuery("");
        onResolve?.(row);
    };

    const handleCreate = async () => {
        if (!q || busy) return;
        setBusy(true);
        try {
            const row = await create(buildCreate(q));
            choose(row);
        } finally {
            setBusy(false);
        }
    };

    const clear = () => {
        setOpen(false);
        setQuery("");
        onClear?.();
    };

    const useRaw = () => {
        setOpen(false);
        const text = q;
        setQuery("");
        onRawValue?.(text);
    };

    // Mark by identity when selectedId is supplied; else fall back to matching
    // the display string against the row's rioName (legacy callers).
    const isSelected = (p) => selectedId != null
        ? p.id === selectedId
        : (p.identities?.rioName || "") === value;

    const rowLabel = (p) => p.display?.tag || p.identities?.rioName || "(unnamed)";
    const rowSub = (p) => {
        const bits = [];
        if (p.identities?.rioName && p.identities.rioName !== p.display?.tag) bits.push(p.identities.rioName);
        if (p.display?.fullName) bits.push(p.display.fullName);
        return bits.join(" · ");
    };

    return (
        <Popover open={open} onOpenChange={setOpen}>
            <PopoverTrigger asChild disabled={disabled}>
                <button
                    type="button"
                    disabled={disabled}
                    className={cn(
                        "flex h-8 w-full items-center justify-between gap-2 rounded-md border border-input bg-transparent px-2.5 py-1 text-sm",
                        "focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 outline-none disabled:opacity-50",
                        !value && "text-muted-foreground",
                        className
                    )}
                >
                    <span className="flex min-w-0 items-center gap-1.5">
                        {leftSection}
                        <span className="truncate">{value || placeholder}</span>
                    </span>
                    <ChevronsUpDown className="size-4 shrink-0 opacity-50" />
                </button>
            </PopoverTrigger>
            <PopoverContent className="w-[var(--radix-popover-trigger-width)] p-0" align="start">
                <Command shouldFilter={false}>
                    <CommandInput
                        value={query}
                        onValueChange={setQuery}
                        placeholder={searchPlaceholder}
                    />
                    <CommandList>
                        {onClear && (value || selectedId) && !q && (
                            <CommandGroup>
                                <CommandItem value="__clear__" onSelect={clear} data-clear-participant>
                                    <X className="mr-1 size-4 opacity-70" />
                                    <span className="text-muted-foreground">Clear — back to TBD</span>
                                </CommandItem>
                            </CommandGroup>
                        )}
                        {matches.length === 0 && !q && (
                            <CommandEmpty>No saved people yet.</CommandEmpty>
                        )}
                        {grouped.map(g => (
                            <CommandGroup key={g.id} heading={g.heading}>
                                {g.rows.map((p) => (
                                    <CommandItem
                                        key={p.id}
                                        value={p.id}
                                        onSelect={() => choose(p)}
                                    >
                                        <Check className={cn(
                                            "mr-1 size-4",
                                            isSelected(p) ? "opacity-100" : "opacity-0"
                                        )} />
                                        <span className="flex min-w-0 flex-col">
                                            <span className="truncate">{rowLabel(p)}</span>
                                            {rowSub(p) && (
                                                <span className="truncate text-xs text-muted-foreground">{rowSub(p)}</span>
                                            )}
                                            {/* Still pickable — the Rio ID is what live games
                                                join on, so say it is missing before the pick
                                                rather than after. */}
                                            {!p.identities?.rioName && (
                                                <span className="truncate text-xs text-amber-300/80">No Rio ID</span>
                                            )}
                                        </span>
                                    </CommandItem>
                                ))}
                            </CommandGroup>
                        ))}
                        {q && (
                            <CommandGroup heading={matches.length ? undefined : "No match"}>
                                {onRawValue && (
                                    <CommandItem value={`__raw__${q}`} onSelect={useRaw}>
                                        Use “{q}” without saving
                                    </CommandItem>
                                )}
                                {!exact && (
                                    <CommandItem value={`__create__${q}`} onSelect={handleCreate} disabled={busy}>
                                        <UserPlus className="mr-1 size-4" />
                                        Add “{q}” to address book
                                    </CommandItem>
                                )}
                            </CommandGroup>
                        )}
                    </CommandList>
                </Command>
            </PopoverContent>
        </Popover>
    );
}
