import React, { useState, useEffect, useRef, useMemo } from 'react';
import { createPortal } from 'react-dom';
import { supabaseClient } from '../services/supabaseClient';
import KOLCell, { KolData } from './KOLCell';
import { PRODUCTS, DEFAULT_PRODUCT } from '../types';
import { fetchYouTubeChannelDetails, getYouTubeVideoId, fetchYouTubeVideoDetails } from '../services/youtubeService';
import { 
    Calendar, Filter, Search, ArrowUpDown, Plus, Trash2, Edit2, Check,
    Play, X, ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight, Loader2, Youtube, FileText, RotateCcw
} from 'lucide-react';

interface VideoRecord {
    id: string;
    video_url: string;
    title?: string | null;
    released_date?: string | null;
    current_views?: number | null;
}

interface CollaborationRow {
    id: string;
    kol_id: string;
    /** Which product the deal is for. Absent on a row written before the
     *  column existed; `DEFAULT_PRODUCT` is what those rows are. */
    product?: string | null;
    start_month?: string | null;
    payment_status?: string | null;
    progress_status?: string | null;
    custom_status?: string | null;
    is_custom_status?: boolean | null;
    report_links?: string | null;
    released_date?: string | null;
    agreement_link?: string | null;
    total_package?: string | null;
    content_count?: number | null;
    actual_spent?: number | null;
    notes?: string | null;
    kols?: KolData | null;
    videosList?: VideoRecord[];
}

/* ---------------------------------------------------------------------------
   Deal status is DERIVED, never typed.

   It used to be a free-text field with a tag picker on top of it, and the
   result was two tags nobody could delete — "All done" with a lower-case d
   sitting on 19 deals alongside the real "All Done", and a "Canceled" that
   the picker could not reach. Those were not a UI bug: they were rows of
   data, so every attempt to remove the tag left the value behind.

   Now the status is a pure function of the two things the team actually
   updates — how many videos have been reported, and how much of the package
   has been paid — so there is no stored string to drift. A legacy value in
   `progress_status` is simply ignored on read.

   The ladder, lowest to highest:
     Not Started         nothing reported, nothing paid
     In Progress         money has moved, no video is out yet
     Nth Content Aired   N videos reported, still short of the agreed count
     All Content Aired   every agreed video is out, payment still open
     All Done            every agreed video is out and the package is paid
--------------------------------------------------------------------------- */

/** The columns this table can be ordered by. */
type SortField = 'start_month' | 'kol_name' | 'progress_status' | 'total_package' | 'payment_percent';

const STATUS_NOT_STARTED = 'Not Started';
const STATUS_IN_PROGRESS = 'In Progress';
export const STATUS_ALL_AIRED = 'All Content Aired';
export const STATUS_ALL_DONE = 'All Done';

/* English ordinals, correct past ten. A hand-written list of ten was the
   first version, and it quietly broke on the deal that agreed 24 videos:
   the 16th rung fell off the end of the list, so that row derived a status
   the filter did not know about and vanished whenever the filter was on. */
const ordinal = (n: number) => {
    const rem100 = n % 100;
    if (rem100 >= 11 && rem100 <= 13) return `${n}th`;
    return `${n}${['th', 'st', 'nd', 'rd'][n % 10] ?? 'th'}`;
};
export const airedLabel = (n: number) => `${ordinal(n)} Content Aired`;

export const deriveProgressStatus = (opts: {
    airedCount: number;
    agreedCount: number;
    spent: number;
    packageTotal: number;
}): string => {
    const target = Math.max(opts.agreedCount || 0, 1);
    const fullyPaid = opts.packageTotal > 0 && opts.spent >= opts.packageTotal;

    if (opts.airedCount >= target) return fullyPaid ? STATUS_ALL_DONE : STATUS_ALL_AIRED;
    if (opts.airedCount > 0) return airedLabel(opts.airedCount);
    if (opts.spent > 0) return STATUS_IN_PROGRESS;
    return STATUS_NOT_STARTED;
};

/** Every status that can exist given the largest package in the table. */
export const statusLadder = (maxAgreed: number): string[] => {
    // Every rung the data can actually produce, so no derived status can be
    // missing from the filter and take its rows out of the table with it.
    const rungs = Math.max(maxAgreed - 1, 0);
    return [
        STATUS_NOT_STARTED,
        STATUS_IN_PROGRESS,
        ...Array.from({ length: rungs }, (_, i) => airedLabel(i + 1)),
        STATUS_ALL_AIRED,
        STATUS_ALL_DONE,
    ];
};

export const SYSTEM_DEFAULT_PROGRESS_TAGS = [STATUS_NOT_STARTED, STATUS_IN_PROGRESS, STATUS_ALL_DONE];

const calcPopoverPosition = (
    anchorRect?: DOMRect | null,
    width = 300,
    height = 340,
    margin = 12
): React.CSSProperties => {
    if (!anchorRect) return { position: 'fixed', zIndex: 99999 };
    const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
    const vw = typeof window !== 'undefined' ? window.innerWidth : 1200;

    const spaceBelow = vh - anchorRect.bottom;
    const spaceAbove = anchorRect.top;

    const openUpward = spaceBelow < height && spaceAbove > spaceBelow;

    let top: number;
    if (openUpward) {
        top = Math.max(margin, anchorRect.top - height - 6);
    } else {
        top = Math.min(vh - height - margin, anchorRect.bottom + 6);
    }
    top = Math.max(margin, top);

    let left = anchorRect.left;
    if (left + width > vw - margin) {
        left = Math.max(margin, vw - width - margin);
    }
    left = Math.max(margin, left);

    return {
        position: 'fixed',
        top: `${top}px`,
        left: `${left}px`,
        maxHeight: `${Math.min(height, vh - 2 * margin)}px`,
        zIndex: 99999,
    };
};

const getProgressTagStyle = (status?: string | null) => {
    if (!status) return '';
    const t = status.trim();
    if (t === STATUS_ALL_DONE) return 'tp-chip-positive';
    if (t === STATUS_ALL_AIRED) return 'tp-chip-aired-all';
    if (t === STATUS_IN_PROGRESS) return 'tp-chip-info';
    if (t === STATUS_NOT_STARTED) return '';
    // The aired rungs warm from yellow through orange to violet as the deal
    // approaches its agreed count, so progress is readable down the column
    // without stopping to read each label.
    const n = parseInt(t, 10);
    if (Number.isFinite(n) && n > 0 && t.includes('Content Aired')) {
        return `tp-chip-aired-${Math.min(n, 5)}`;
    }
    return '';
};


const formatCurrencyUSD = (val?: string | number | null): string => {
    if (val === undefined || val === null || val === '') return '$0';
    const num = typeof val === 'number' ? val : parseFloat(String(val).replace(/[^\d.]/g, ''));
    if (isNaN(num)) return String(val);
    return new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 }).format(num);
};

const parsePackageNumber = (val?: string | number | null): number => {
    if (!val) return 0;
    const num = typeof val === 'number' ? val : parseFloat(String(val).replace(/[^\d.]/g, ''));
    return isNaN(num) ? 0 : num;
};

/* Payment and content progress are the same control measuring two different
   things, so they are one component with two call sites rather than two
   near-identical blocks that drift apart on the next edit.

   Three states, and none of them is carried by hue alone:

     not started   empty track, figure in `meta`
     in progress   blue fill, figure in blue
     complete      green fill, figure in green ink behind a check

   Blue for in-flight and green for done is the point of the split. Both states
   used to be green — `accent` at 1.79:1 against its own track and `positive`
   one step darker — so "half paid" and "paid in full" read as the same row at a
   glance. Blue `info` sits at 4.48:1 against the track, and the check mark
   means the complete state survives greyscale and colour blindness too. */
type ProgressState = 'none' | 'partial' | 'done';

const PROGRESS_TONE: Record<ProgressState, { fill: string; text: string }> = {
    // `faint` would be the natural tint for a dormant row, but it is a 2.5:1
    // divider colour and never legal for text; `meta` is the recessive step
    // that still reads.
    none:    { fill: '',                 text: 'text-[var(--tp-meta)]' },
    // Blue while it is still running, green the moment it is complete. The
    // state is legible from the colour alone, so the reader does not have to
    // go and check the percentage to find out whether this one is finished.
    partial: { fill: 'tp-fill-running',  text: 'text-[var(--tp-pen)]' },
    done:    { fill: 'tp-fill-done',     text: 'text-[var(--tp-positive)]' },
};

const ProgressMeter: React.FC<{
    percent: number;
    label: React.ReactNode;
    title: string;
    onClick: (e: React.MouseEvent) => void;
}> = ({ percent, label, title, onClick }) => {
    const state: ProgressState = percent >= 100 ? 'done' : percent > 0 ? 'partial' : 'none';
    const tone = PROGRESS_TONE[state];
    return (
        <div
            onClick={onClick}
            title={title}
            className="cursor-pointer rounded-[4px] border border-transparent p-1.5 transition-colors hover:border-[var(--tp-rule)] hover:bg-[var(--tp-surface-hover)]/80"
        >
            {/* The figure never wraps: it is shrink-0 and the amount beside it
                takes min-w-0 + truncate, so a long budget ellipsizes on its own
                line instead of pushing the percentage onto a second one and
                knocking every bar in the column out of alignment. */}
            {/* Fixed 16px band, not a baseline row: the check on a complete
                row grows the line box by 2px otherwise, and every bar in the
                column below it shifts down against its neighbours. */}
            <div className="flex h-4 items-center justify-between gap-2">
                <span className="min-w-0 truncate text-[11px] font-medium tabular-nums text-[var(--tp-ink-2)]">
                    {label}
                </span>
                <span className={`flex shrink-0 items-center gap-0.5 text-[11px] font-semibold tabular-nums ${tone.text}`}>
                    {state === 'done' && <Check className="h-3 w-3 shrink-0" strokeWidth={3} />}
                    {percent}%
                </span>
            </div>
            <div className="mt-1.5 h-2 w-full overflow-hidden rounded-full bg-[var(--tp-rule-panel)]">
                {percent > 0 && (
                    <div
                        className={`h-full rounded-full transition-[width] duration-500 ${tone.fill}`}
                        style={{ width: `${percent}%` }}
                    />
                )}
            </div>
        </div>
    );
};

const formatCompactNumber = (n: number): string => {
    if (Math.abs(n) >= 1_000_000) return `${(n / 1_000_000).toFixed(n >= 10_000_000 ? 0 : 1)}M`;
    if (Math.abs(n) >= 1_000) return `${(n / 1_000).toFixed(n >= 10_000 ? 0 : 1)}K`;
    return `${n}`;
};

// Date Formatter: YYYY-MM-DD or text -> MMM DD, YYYY
const formatDateDisplay = (dateStr?: string | null): string => {
    if (!dateStr) return 'Select Date';
    try {
        const dt = new Date(dateStr);
        if (isNaN(dt.getTime())) return dateStr;
        return dt.toLocaleDateString('en-US', { month: 'short', day: '2-digit', year: 'numeric' });
    } catch {
        return dateStr;
    }
};

// Platform Icon Auto-Detector Helper
const renderPlatformIcon = (url: string) => {
    const u = (url || '').toLowerCase();
    if (u.includes('youtube.com') || u.includes('youtu.be')) {
        return (
            <svg className="w-3.5 h-3.5 shrink-0 text-[var(--tp-faint)] fill-current" viewBox="0 0 24 24">
                <path d="M23.498 6.186a3.016 3.016 0 0 0-2.122-2.136C19.505 3.545 12 3.545 12 3.545s-7.505 0-9.377.505A3.017 3.017 0 0 0 .502 6.186C0 8.07 0 12 0 12s0 3.93.502 5.814a3.016 3.016 0 0 0 2.122 2.136c1.871.505 9.376.505 9.376.505s7.505 0 9.377-.505a3.015 3.015 0 0 0 2.122-2.136C24 15.93 24 12 24 12s0-3.93-.502-5.814zM9.545 15.568V8.432L15.818 12l-6.273 3.568z"/>
            </svg>
        );
    }
    if (u.includes('tiktok.com')) {
        return (
            <svg className="w-3.5 h-3.5 shrink-0 text-[var(--tp-ink)] fill-current" viewBox="0 0 24 24">
                <path d="M19.589 6.686a4.793 4.793 0 0 1-3.77-4.245V2h-3.445v13.672a2.896 2.896 0 0 1-5.201 1.743l-.002-.001.002.001a2.895 2.895 0 0 1 3.183-4.51v-3.5a6.329 6.329 0 0 0-5.394 2.13 6.333 6.333 0 0 0 4.148 10.458 6.333 6.333 0 0 0 6.709-6.319V8.2a8.214 8.214 0 0 0 4.77 1.526V6.28a4.8 4.8 0 0 1-1.205-.406z"/>
            </svg>
        );
    }
    if (u.includes('instagram.com')) {
        return (
            <svg className="w-3.5 h-3.5 shrink-0 text-pink-600" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <rect x="2" y="2" width="20" height="20" rx="5" ry="5"/>
                <path d="M16 11.37A4 4 0 1 1 12.63 8 4 4 0 0 1 16 11.37z"/>
                <line x1="17.5" y1="6.5" x2="17.51" y2="6.5"/>
            </svg>
        );
    }
    if (u.includes('twitter.com') || u.includes('x.com')) {
        return (
            <svg className="w-3.5 h-3.5 shrink-0 text-[var(--tp-ink)] fill-current" viewBox="0 0 24 24">
                <path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z"/>
            </svg>
        );
    }
    return <Play className="w-3.5 h-3.5 text-[var(--tp-meta)] shrink-0" />;
};

// Contract/Document Name Formatter Helper
const getContractDisplayName = (url: string, index?: number): string => {
    if (!url || !url.trim()) return index !== undefined ? `Contract #${index}` : 'View Contract';
    const trimmed = url.trim();
    try {
        const parsed = new URL(trimmed);
        const pathname = parsed.pathname;
        const lastSegment = pathname.split('/').filter(Boolean).pop();
        
        // If pathname ends with a clear document filename (e.g. .pdf, .docx, .doc, .xlsx, etc.)
        if (lastSegment && /\.(pdf|docx?|xlsx?|pages|csv)$/i.test(lastSegment)) {
            return decodeURIComponent(lastSegment);
        }
        
        // For Google Docs / Sheets / Drive or generic web links
        if (index !== undefined) {
            return `Contract #${index}`;
        }
        return 'View Contract';
    } catch {
        return index !== undefined ? `Contract #${index}` : 'View Contract';
    }
};

// Custom Single Mini Calendar Picker Component
interface MiniCalendarPickerProps {
    initialDate?: string | null;
    onSelectDate: (formattedDate: string) => void;
    onClose: () => void;
}

const MiniCalendarPicker: React.FC<MiniCalendarPickerProps> = ({ initialDate, onSelectDate, onClose }) => {
    const parseInitial = () => {
        if (!initialDate) return new Date();
        const parsed = new Date(initialDate);
        return isNaN(parsed.getTime()) ? new Date() : parsed;
    };

    const initial = parseInitial();
    const [viewDate, setViewDate] = useState<Date>(initial);
    const [selectedDate, setSelectedDate] = useState<Date>(initial);

    const year = viewDate.getFullYear();
    const month = viewDate.getMonth();

    const monthNames = [
        'January', 'February', 'March', 'April', 'May', 'June',
        'July', 'August', 'September', 'October', 'November', 'December'
    ];

    const daysInMonth = new Date(year, month + 1, 0).getDate();
    const firstDayIndex = new Date(year, month, 1).getDay();

    const prevMonthDays = new Date(year, month, 0).getDate();

    const handlePrevMonth = () => setViewDate(new Date(year, month - 1, 1));
    const handleNextMonth = () => setViewDate(new Date(year, month + 1, 1));
    const handlePrevYear = () => setViewDate(new Date(year - 1, month, 1));
    const handleNextYear = () => setViewDate(new Date(year + 1, month, 1));

    const handleDateClick = (day: number) => {
        const picked = new Date(year, month, day);
        setSelectedDate(picked);
        const formatted = picked.toLocaleDateString('en-US', { month: 'short', day: '2-digit', year: 'numeric' });
        onSelectDate(formatted);
        onClose();
    };

    const isSelected = (day: number) => {
        return (
            selectedDate.getDate() === day &&
            selectedDate.getMonth() === month &&
            selectedDate.getFullYear() === year
        );
    };

    const isToday = (day: number) => {
        const today = new Date();
        return (
            today.getDate() === day &&
            today.getMonth() === month &&
            today.getFullYear() === year
        );
    };

    return (
        <div className="w-64 select-none font-sans" onClick={e => e.stopPropagation()}>
            <div className="flex items-center justify-between mb-3 pb-2 border-b border-[var(--tp-rule)]">
                <div className="flex items-center gap-1">
                    <button onClick={handlePrevYear} className="p-1 hover:bg-[var(--tp-surface-hover)] rounded text-[var(--tp-muted)] hover:text-[var(--tp-ink)]" title="Previous Year">
                        <ChevronsLeft className="w-3.5 h-3.5" />
                    </button>
                    <button onClick={handlePrevMonth} className="p-1 hover:bg-[var(--tp-surface-hover)] rounded text-[var(--tp-muted)] hover:text-[var(--tp-ink)]" title="Previous Month">
                        <ChevronLeft className="w-3.5 h-3.5" />
                    </button>
                </div>
                <div className="text-xs font-semibold text-[var(--tp-ink)]">
                    {monthNames[month]} {year}
                </div>
                <div className="flex items-center gap-1">
                    <button onClick={handleNextMonth} className="p-1 hover:bg-[var(--tp-surface-hover)] rounded text-[var(--tp-muted)] hover:text-[var(--tp-ink)]" title="Next Month">
                        <ChevronRight className="w-3.5 h-3.5" />
                    </button>
                    <button onClick={handleNextYear} className="p-1 hover:bg-[var(--tp-surface-hover)] rounded text-[var(--tp-muted)] hover:text-[var(--tp-ink)]" title="Next Year">
                        <ChevronsRight className="w-3.5 h-3.5" />
                    </button>
                </div>
            </div>

            <div className="grid grid-cols-7 gap-1 text-center mb-1">
                {['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'].map((d, i) => (
                    <div key={i} className="text-[11px] font-semibold text-[var(--tp-meta)] uppercase py-0.5">
                        {d}
                    </div>
                ))}
            </div>

            <div className="grid grid-cols-7 gap-1 text-center text-xs">
                {Array.from({ length: firstDayIndex }).map((_, i) => {
                    const prevDay = prevMonthDays - firstDayIndex + i + 1;
                    return (
                        <div key={`prev-${i}`} className="py-1 text-[var(--tp-faint)] text-[11px]">
                            {prevDay}
                        </div>
                    );
                })}

                {Array.from({ length: daysInMonth }).map((_, i) => {
                    const day = i + 1;
                    const selected = isSelected(day);
                    const today = isToday(day);

                    return (
                        <button
                            key={day}
                            type="button"
                            onClick={() => handleDateClick(day)}
                            className={`py-1 text-xs rounded-[4px] transition-all font-medium ${
                                selected
                                    ? 'bg-[var(--accent-color)] text-[var(--tp-on-accent)] font-semibold'
                                    : today
                                    ? 'bg-[var(--tp-accent-soft)] text-[var(--tp-accent-ink)] font-semibold border border-[var(--tp-accent-rule)]'
                                    : 'hover:bg-[var(--tp-surface-hover)] text-[var(--tp-ink-2)]'
                            }`}
                        >
                            {day}
                        </button>
                    );
                })}
            </div>

            <div className="mt-3 pt-2 border-t border-[var(--tp-rule)] flex items-center justify-between text-xs">
                <button
                    type="button"
                    onClick={() => {
                        const now = new Date();
                        setSelectedDate(now);
                        setViewDate(now);
                        const formatted = now.toLocaleDateString('en-US', { month: 'short', day: '2-digit', year: 'numeric' });
                        onSelectDate(formatted);
                        onClose();
                    }}
                    className="text-[11px] font-medium text-[var(--tp-accent-ink)] hover:text-[var(--tp-accent-ink)] hover:underline"
                >
                    Today
                </button>
                <button
                    type="button"
                    onClick={onClose}
                    className="text-[11px] font-medium text-[var(--tp-meta)] hover:text-[var(--tp-muted)]"
                >
                    Close
                </button>
            </div>
        </div>
    );
};

const InfluencerProgress: React.FC = () => {
    const [collaborations, setCollaborations] = useState<CollaborationRow[]>([]);
    const [allKols, setAllKols] = useState<KolData[]>([]);
    const [loading, setLoading] = useState(true);

    // Custom Tag Options list persisted in localStorage
    const [tagOptions, setTagOptions] = useState<string[]>(() => {
        try {
            const saved = localStorage.getItem('tp_custom_progress_tags_v2');
            if (saved) {
                const parsed = JSON.parse(saved);
                if (Array.isArray(parsed) && parsed.length > 0) return parsed;
            }
        } catch (e) {
            console.error('Failed to load tagOptions from localStorage:', e);
        }
        return SYSTEM_DEFAULT_PROGRESS_TAGS;
    });

    const updateTagOptionsState = (newTags: string[]) => {
        setTagOptions(newTags);
        try {
            localStorage.setItem('tp_custom_progress_tags_v2', JSON.stringify(newTags));
            localStorage.removeItem('tp_custom_progress_tags');
        } catch (e) {
            console.error('Failed to save tagOptions to localStorage:', e);
        }
    };
    const [newCustomTagInput, setNewCustomTagInput] = useState('');
    const [editingTagIdx, setEditingTagIdx] = useState<number | null>(null);
    const [editingTagVal, setEditingTagVal] = useState('');

    // Video editing & collapse state
    const [editingUrlIdx, setEditingUrlIdx] = useState<number | null>(null);
    const [editingUrlVal, setEditingUrlVal] = useState('');
    const [expandedVideoRows, setExpandedVideoRows] = useState<Record<string, boolean>>({});

    // Agreement Documents editing state
    const [agreementUrlsList, setAgreementUrlsList] = useState<string[]>([]);
    const [newAgreementUrlInput, setNewAgreementUrlInput] = useState('');
    const [editingAgreementIdx, setEditingAgreementIdx] = useState<number | null>(null);
    const [editingAgreementVal, setEditingAgreementVal] = useState('');

    const [searchQuery, setSearchQuery] = useState('');
    /* Empty means every status, and that is the right default now that the
       ladder has more rungs than the old three. Defaulting to a subset meant
       a deal silently left the table the moment someone reported its first
       video — the row had not gone anywhere, but the filter no longer
       matched its new status, which is the opposite of what reporting a
       video should do. */
    const [selectedStatuses, setSelectedStatuses] = useState<string[]>([]);
    const [showStatusFilterPopover, setShowStatusFilterPopover] = useState(false);
    /* Same contract as the status filter: empty means every product, so a
       deal cannot leave the table because its product was never ticked. */
    const [selectedProducts, setSelectedProducts] = useState<string[]>([]);
    const [showProductFilterPopover, setShowProductFilterPopover] = useState(false);
    const [sortField, setSortField] = useState<SortField>('start_month');
    const [sortDirection, setSortDirection] = useState<'asc' | 'desc'>('desc');

    // The ladder is the whole vocabulary. Nothing is collected from stored
    // values, so a legacy string can never reappear as a filter option.
    const allAvailableTags = useMemo(() => {
        const maxAgreed = collaborations.reduce((m, c) => Math.max(m, c.content_count || 1), 1);
        return statusLadder(maxAgreed);
    }, [collaborations]);

    // Delete deal confirmation modal state
    const [deleteConfirmCollab, setDeleteConfirmCollab] = useState<CollaborationRow | null>(null);

    // Sticky Popover states: anchored to specific row and cell type
    const [activePopover, setActivePopover] = useState<{
        rowId: string;
        type: 'date' | 'product' | 'progress' | 'payment' | 'videos' | 'package' | 'count' | 'agreement';
        anchorRect?: DOMRect;
    } | null>(null);

    // Popover input values
    const [spentInputVal, setSpentInputVal] = useState<string>('0');
    const [pkgInputVal, setPkgInputVal] = useState<string>('');
    const [countInputVal, setCountInputVal] = useState<number>(1);
    const [videoUrlsList, setVideoUrlsList] = useState<string[]>([]);
    const [newVideoUrlInput, setNewVideoUrlInput] = useState('');

    // Modal state for adding new deal
    const [showAddModal, setShowAddModal] = useState(false);
    const [kolSourceMode, setKolSourceMode] = useState<'existing' | 'new_yt'>('existing');
    const [newKolId, setNewKolId] = useState('');
    const [ytChannelUrlInput, setYtChannelUrlInput] = useState('');
    const [fetchingYt, setFetchingYt] = useState(false);
    const [fetchedKolData, setFetchedKolData] = useState<KolData | null>(null);

    const [newProduct, setNewProduct] = useState<string>(DEFAULT_PRODUCT);
    const [newStartMonth, setNewStartMonth] = useState('');
    const [newPackage, setNewPackage] = useState('');
    const [showModalCalendar, setShowModalCalendar] = useState(false);

    const popoverRef = useRef<HTMLDivElement>(null);
    const statusFilterRef = useRef<HTMLDivElement>(null);
    const productFilterRef = useRef<HTMLDivElement>(null);
    const tableContainerRef = useRef<HTMLDivElement>(null);

    const fetchData = async () => {
        setLoading(true);
        try {
            const { data: collabData, error: collabErr } = await supabaseClient
                .from('collaborations')
                .select(`
                    *,
                    kols (*)
                `)
                .order('created_at', { ascending: false });

            if (collabErr) throw collabErr;

            const { data: kolData, error: kolErr } = await supabaseClient
                .from('kols')
                .select('*')
                .order('name', { ascending: true });

            if (kolErr) throw kolErr;
            setAllKols(kolData || []);

            const { data: vidData, error: vidErr } = await supabaseClient
                .from('videos')
                .select('*');

            if (vidErr) {
                console.error('Error fetching videos:', vidErr);
            }

            // Map collaboration rows: ONLY include videos explicitly listed in row.report_links for each deal
            const mappedRows: CollaborationRow[] = (collabData || []).map(row => {
                const manualUrls: string[] = (row.report_links || '').match(/(https?:\/\/[^\s,]+)/g) || [];
                
                const dealVideos: VideoRecord[] = manualUrls.map((mUrl: string, idx: number) => {
                    const trimmed = mUrl.trim();
                    const ytId = getYouTubeVideoId(trimmed);

                    const matchedVid = (vidData || []).find(v => {
                        if (v.video_url && v.video_url.trim() === trimmed) return true;
                        if (ytId) {
                            if (v.new_id === `yt_${ytId}`) return true;
                            const vYtId = getYouTubeVideoId(v.video_url || '');
                            if (vYtId === ytId) return true;
                        }
                        return false;
                    });

                    if (matchedVid) {
                        return {
                            id: matchedVid.id || `manual_${row.id}_${idx}`,
                            video_url: trimmed,
                            title: matchedVid.title || null,
                            released_date: matchedVid.released_date || null,
                            current_views: matchedVid.current_views || null
                        };
                    }

                    return {
                        id: `manual_${row.id}_${idx}`,
                        video_url: trimmed,
                        title: null,
                        released_date: null,
                        current_views: null
                    };
                });

                // Auto-sort reported videos latest (top) to oldest (bottom)
                dealVideos.sort((a, b) => {
                    const timeA = a.released_date ? (Date.parse(a.released_date) || 0) : 0;
                    const timeB = b.released_date ? (Date.parse(b.released_date) || 0) : 0;
                    if (timeA === 0 && timeB === 0) return 0;
                    if (timeA === 0) return 1;
                    if (timeB === 0) return -1;
                    return timeB - timeA;
                });

                // Derived every time, from the two fields the team maintains.
                // `row.progress_status` and `row.is_custom_status` are no
                // longer consulted: that is what let two undeletable tags
                // survive in the data.
                const effectiveProgressStatus = deriveProgressStatus({
                    airedCount: dealVideos.length,
                    agreedCount: row.content_count || 1,
                    spent: row.actual_spent || 0,
                    packageTotal: parsePackageNumber(row.total_package),
                });

                // Payment Status percentage auto calculation
                const pkgNum = parsePackageNumber(row.total_package);
                const spent = row.actual_spent || 0;
                let autoPaymentStatus = '0%';
                if (pkgNum > 0) {
                    const percent = Math.min(100, Math.round((spent / pkgNum) * 100));
                    autoPaymentStatus = `${percent}%`;
                }

                // Find newest release date
                const latestDate = dealVideos.map(v => v.released_date).filter(Boolean)[0] || row.released_date || null;

                return {
                    ...row,
                    progress_status: effectiveProgressStatus,
                    payment_status: autoPaymentStatus,
                    released_date: latestDate,
                    videosList: dealVideos
                };
            });

            setCollaborations(mappedRows);

            // Trigger async YouTube video details fetch for missing titles
            const missingDetailsList: { collabId: string; vidIndex: number; video_url: string }[] = [];
            mappedRows.forEach(c => {
                (c.videosList || []).forEach((vid, idx) => {
                    if (!vid.title && vid.video_url) {
                        missingDetailsList.push({ collabId: c.id, vidIndex: idx, video_url: vid.video_url });
                    }
                });
            });

            if (missingDetailsList.length > 0) {
                (async () => {
                    for (const item of missingDetailsList.slice(0, 10)) {
                        try {
                            const ytId = getYouTubeVideoId(item.video_url);
                            if (!ytId) continue;
                            const details = await fetchYouTubeVideoDetails(item.video_url);
                            if (details && details.title) {
                                setCollaborations(prev => prev.map(c => {
                                    if (c.id !== item.collabId) return c;
                                    const nextVids = (c.videosList || []).map(v => {
                                        if (v.video_url === item.video_url || (ytId && getYouTubeVideoId(v.video_url) === ytId)) {
                                            return {
                                                ...v,
                                                title: details.title,
                                                released_date: details.publishedAt || v.released_date
                                            };
                                        }
                                        return v;
                                    });
                                    nextVids.sort((a, b) => {
                                        const timeA = a.released_date ? (Date.parse(a.released_date) || 0) : 0;
                                        const timeB = b.released_date ? (Date.parse(b.released_date) || 0) : 0;
                                        if (timeA === 0 && timeB === 0) return 0;
                                        if (timeA === 0) return 1;
                                        if (timeB === 0) return -1;
                                        return timeB - timeA;
                                    });
                                    const latestRel = nextVids.map(v => v.released_date).filter(Boolean)[0] || c.released_date;
                                    return {
                                        ...c,
                                        released_date: latestRel,
                                        videosList: nextVids
                                    };
                                }));
                                await supabaseClient.from('videos').upsert({
                                    new_id: `yt_${ytId}`,
                                    video_url: item.video_url,
                                    title: details.title,
                                    released_date: details.publishedAt || null,
                                    status: 'HEALTHY'
                                }, { onConflict: 'new_id' });
                            }
                        } catch (e) {
                            console.error('Error fetching YouTube video details:', e);
                        }
                    }
                })();
            }

        } catch (e) {
            console.error('Error fetching progress data:', e);
        } finally {
            setLoading(false);
        }
    };

    useEffect(() => {
        fetchData();
    }, []);

    // Close popovers ONLY on explicit click outside container
    useEffect(() => {
        const handleClickOutside = (e: MouseEvent) => {
            if (popoverRef.current && !popoverRef.current.contains(e.target as Node)) {
                setActivePopover(null);
            }
            if (statusFilterRef.current && !statusFilterRef.current.contains(e.target as Node)) {
                setShowStatusFilterPopover(false);
            }
            if (productFilterRef.current && !productFilterRef.current.contains(e.target as Node)) {
                setShowProductFilterPopover(false);
            }
        };
        document.addEventListener('mousedown', handleClickOutside);
        return () => {
            document.removeEventListener('mousedown', handleClickOutside);
        };
    }, []);

    // Update cell value in local state & Supabase
    const updateCollaborationField = async (rowId: string, field: keyof CollaborationRow, value: any) => {
        if (field === 'progress_status') {
            setCollaborations(prev => prev.map(c => c.id === rowId ? { 
                ...c, 
                progress_status: value, 
                is_custom_status: true, 
                custom_status: value 
            } : c));
            setActivePopover(null);

            try {
                const { error } = await supabaseClient
                    .from('collaborations')
                    .update({ 
                        progress_status: value, 
                        is_custom_status: true, 
                        custom_status: value, 
                        updated_at: new Date().toISOString() 
                    })
                    .eq('id', rowId);
                if (error) throw error;
            } catch (e) {
                console.error(`Failed to update progress_status:`, e);
                fetchData();
            }
            return;
        }

        setCollaborations(prev => prev.map(c => c.id === rowId ? { ...c, [field]: value } : c));
        setActivePopover(null);

        try {
            const { error } = await supabaseClient
                .from('collaborations')
                .update({ [field]: value, updated_at: new Date().toISOString() })
                .eq('id', rowId);
            if (error) throw error;
        } catch (e) {
            console.error(`Failed to update ${field}:`, e);
            fetchData();
        }
    };

    const handleResetToAutoStatus = async (rowId: string, sysStatus?: string) => {
        const resetStatus = sysStatus || 'Not Started';
        setCollaborations(prev => prev.map(c => c.id === rowId ? { 
            ...c, 
            progress_status: resetStatus, 
            is_custom_status: false, 
            custom_status: null 
        } : c));
        setActivePopover(null);

        try {
            const { error } = await supabaseClient
                .from('collaborations')
                .update({ 
                    progress_status: resetStatus, 
                    is_custom_status: false, 
                    custom_status: null, 
                    updated_at: new Date().toISOString() 
                })
                .eq('id', rowId);
            if (error) throw error;
        } catch (e) {
            console.error(`Failed to reset status to automatic:`, e);
            fetchData();
        }
    };

    // Open Sticky Cell Popover
    const openPopover = (
        e: React.MouseEvent, 
        row: CollaborationRow, 
        type: 'date' | 'product' | 'progress' | 'payment' | 'videos' | 'package' | 'count' | 'agreement'
    ) => {
        e.stopPropagation();
        const targetElement = e.currentTarget as HTMLElement;
        const rect = targetElement.getBoundingClientRect();

        setEditingTagIdx(null);
        setEditingUrlIdx(null);
        setEditingAgreementIdx(null);

        if (type === 'payment') {
            setSpentInputVal(String(row.actual_spent || 0));
        } else if (type === 'videos') {
            const urls = row.videosList && row.videosList.length > 0
                ? row.videosList.map(v => v.video_url)
                : ((row.report_links || '').match(/(https?:\/\/[^\s,]+)/g) || []);
            setVideoUrlsList(urls);
            setNewVideoUrlInput('');
        } else if (type === 'agreement') {
            const urls = (row.agreement_link || '').match(/(https?:\/\/[^\s,]+)/g) || [];
            setAgreementUrlsList(urls.length > 0 ? urls : (row.agreement_link ? [row.agreement_link] : []));
            setNewAgreementUrlInput('');
        } else if (type === 'package') {
            setPkgInputVal(row.total_package || '');
        } else if (type === 'count') {
            setCountInputVal(row.content_count || 1);
        }

        setActivePopover({
            rowId: row.id,
            type,
            anchorRect: rect
        });
    };

    // Video manager: Add / Edit / Remove link
    const handleSaveVideosPopover = async (rowId: string) => {
        let finalUrls = [...videoUrlsList];
        if (newVideoUrlInput.trim()) {
            finalUrls.push(newVideoUrlInput.trim());
        }
        const updatedLinksText = finalUrls.join('\n');
        await updateCollaborationField(rowId, 'report_links', updatedLinksText);

        const targetCollab = collaborations.find(c => c.id === rowId);
        if (targetCollab && targetCollab.kol_id) {
            for (const url of finalUrls) {
                const matchId = url.match(/(?:v=|\/|embed\/|youtu\.be\/)([\w-]{11})(?=&|\?|$)/);
                if (matchId) {
                    const ytId = matchId[1];
                    const newId = `yt_${ytId}`;
                    await supabaseClient.from('videos').upsert({
                        new_id: newId,
                        kol_id: targetCollab.kol_id,
                        video_url: url,
                        status: 'HEALTHY'
                    }, { onConflict: 'new_id' });
                }
            }
        }
        setActivePopover(null);
        fetchData();
    };

    // Agreement Documents manager: Add / Edit / Remove document URL
    const handleSaveAgreementPopover = async (rowId: string) => {
        let finalUrls = [...agreementUrlsList];
        if (newAgreementUrlInput.trim()) {
            finalUrls.push(newAgreementUrlInput.trim());
        }
        const updatedLinksText = finalUrls.join('\n');
        await updateCollaborationField(rowId, 'agreement_link', updatedLinksText);
        setActivePopover(null);
    };

    // Add new custom progress tag
    const handleAddCustomTag = () => {
        if (!newCustomTagInput.trim()) return;
        const tag = newCustomTagInput.trim();
        if (!tagOptions.some(t => t.toLowerCase() === tag.toLowerCase())) {
            const nextTags = [...tagOptions, tag];
            updateTagOptionsState(nextTags);
            setSelectedStatuses(prev => [...prev, tag]);
        }
        if (activePopover?.rowId) {
            updateCollaborationField(activePopover.rowId, 'progress_status', tag);
        }
        setNewCustomTagInput('');
    };

    // Save edited tag option name & BULK UPDATE database records
    const handleSaveEditTag = async (idx: number) => {
        if (!editingTagVal.trim()) return;
        const oldTag = tagOptions[idx];
        const newTag = editingTagVal.trim();
        
        const nextTags = tagOptions.map((t, i) => i === idx ? newTag : t);
        updateTagOptionsState(nextTags);
        setEditingTagIdx(null);

        setSelectedStatuses(prev => prev.map(s => s === oldTag ? newTag : s));

        try {
            await supabaseClient
                .from('collaborations')
                .update({ progress_status: newTag, updated_at: new Date().toISOString() })
                .eq('progress_status', oldTag);

            setCollaborations(prev => prev.map(c => c.progress_status === oldTag ? { ...c, progress_status: newTag } : c));
        } catch (err) {
            console.error('Failed to bulk update tag name:', err);
        }
    };

    // Delete tag option & BULK UPDATE database records to null so it never resurrects
    const handleDeleteTag = async (idx: number) => {
        const tagToDelete = tagOptions[idx];
        if (!tagToDelete) return;
        const nextTags = tagOptions.filter((_, i) => i !== idx);
        updateTagOptionsState(nextTags);

        // Update local state immediately for all rows having this tag
        setCollaborations(prev => prev.map(c => {
            const currentTag = (c.progress_status || '').trim().toLowerCase();
            const deletedTag = tagToDelete.trim().toLowerCase();
            if (currentTag === deletedTag || (c.custom_status || '').trim().toLowerCase() === deletedTag) {
                return { ...c, progress_status: null, custom_status: null, is_custom_status: false };
            }
            return c;
        }));
        setSelectedStatuses(prev => prev.filter(s => s.trim().toLowerCase() !== tagToDelete.trim().toLowerCase()));

        // Bulk update database to clear this tag from all collaborations in Supabase
        try {
            await supabaseClient
                .from('collaborations')
                .update({ progress_status: null, custom_status: null, is_custom_status: false, updated_at: new Date().toISOString() })
                .eq('progress_status', tagToDelete);

            await supabaseClient
                .from('collaborations')
                .update({ progress_status: null, custom_status: null, is_custom_status: false, updated_at: new Date().toISOString() })
                .eq('custom_status', tagToDelete);
        } catch (err) {
            console.error('Failed to bulk delete status tag in DB:', err);
        }
    };

    const handleDeleteCollaboration = async (collabId: string) => {
        setCollaborations(prev => prev.filter(c => c.id !== collabId));
        setDeleteConfirmCollab(null);

        try {
            const { error } = await supabaseClient
                .from('collaborations')
                .delete()
                .eq('id', collabId);
            if (error) throw error;
        } catch (err) {
            console.error('Failed to delete deal record:', err);
            fetchData();
        }
    };

    // Fetch YouTube Channel Details for Add Modal
    const handleFetchYtChannel = async () => {
        if (!ytChannelUrlInput.trim()) return;
        setFetchingYt(true);
        try {
            const info = await fetchYouTubeChannelDetails(ytChannelUrlInput.trim());
            if (info) {
                setFetchedKolData({
                    name: info.title,
                    avatar_url: info.avatarUrl,
                    subscriber_count: info.subscriberCount,
                    country: info.country || 'United States',
                    channel_link: info.channelLink
                });
            } else {
                alert('Could not fetch YouTube channel. Please check the URL/handle.');
            }
        } catch (e) {
            console.error('Error fetching channel:', e);
        } finally {
            setFetchingYt(false);
        }
    };

    // Create New Collaboration Record
    const handleCreateCollaboration = async (e: React.FormEvent) => {
        e.preventDefault();
        try {
            let kolIdToUse = '';

            if (kolSourceMode === 'existing') {
                kolIdToUse = newKolId;
            } else {
                if (!fetchedKolData || !fetchedKolData.name) {
                    alert('Please fetch or enter a YouTube channel URL first.');
                    return;
                }

                // Upsert new fetched KOL into Supabase
                const { data: newKol, error: kolErr } = await supabaseClient
                    .from('kols')
                    .upsert({
                        name: fetchedKolData.name,
                        avatar_url: fetchedKolData.avatar_url,
                        subscriber_count: fetchedKolData.subscriber_count,
                        country: fetchedKolData.country || 'United States',
                        channel_link: fetchedKolData.channel_link
                    }, { onConflict: 'name' })
                    .select()
                    .single();
                
                if (kolErr) throw kolErr;
                kolIdToUse = newKol.id;
            }

            if (!kolIdToUse) {
                alert('Please select or fetch a valid KOL.');
                return;
            }

            const { error } = await supabaseClient
                .from('collaborations')
                .insert({
                    kol_id: kolIdToUse,
                    product: newProduct,
                    start_month: newStartMonth || formatDateDisplay(new Date().toISOString()),
                    total_package: newPackage,
                    progress_status: 'Not Started',
                    custom_status: 'Not Started',
                    is_custom_status: true,
                    payment_status: '0%',
                    content_count: 1,
                    actual_spent: 0
                });

            if (error) throw error;
            setShowAddModal(false);
            setNewKolId('');
            setYtChannelUrlInput('');
            setFetchedKolData(null);
            setNewProduct(DEFAULT_PRODUCT);
            setNewStartMonth('');
            setNewPackage('');
            fetchData();
        } catch (e) {
            console.error('Error creating deal:', e);
            alert('Failed to create deal.');
        }
    };

    /* Sort handler.

       The parameter used to be `keyof CollaborationRow | 'kol_name' |
       'payment_percent'`, which is wider than the five fields the table can
       actually sort by — so it did not type-check against `sortField`, and
       nothing stopped a caller passing a column that has no sort. Naming the
       sortable set once, as `SortField`, closes both. */
    const handleSort = (field: SortField) => {
        if (sortField === field) {
            setSortDirection(prev => prev === 'asc' ? 'desc' : 'asc');
        } else {
            setSortField(field);
            setSortDirection('desc');
        }
    };

    // Filter & Chronological Sort Logic
    const processedCollaborations = collaborations
        .filter(c => {
            const kolName = (c.kols?.name || '').toLowerCase();
            const tag = (c.progress_status || 'Not Started').trim().toLowerCase();
            const product = c.product || DEFAULT_PRODUCT;

            const matchesSearch = !searchQuery || kolName.includes(searchQuery.toLowerCase());
            const matchesStatus = selectedStatuses.length === 0 || selectedStatuses.some(s => s.trim().toLowerCase() === tag);
            const matchesProduct = selectedProducts.length === 0 || selectedProducts.includes(product);

            return matchesSearch && matchesStatus && matchesProduct;
        })
        .sort((a, b) => {
            let valA: any = a[sortField as keyof CollaborationRow];
            let valB: any = b[sortField as keyof CollaborationRow];

            if (sortField === 'start_month') {
                valA = a.start_month ? (Date.parse(a.start_month) || 0) : 0;
                valB = b.start_month ? (Date.parse(b.start_month) || 0) : 0;
            } else if (sortField === 'kol_name') {
                valA = a.kols?.name || '';
                valB = b.kols?.name || '';
            } else if (sortField === 'payment_percent') {
                const pkgA = parsePackageNumber(a.total_package);
                const pkgB = parsePackageNumber(b.total_package);
                valA = pkgA > 0 ? ((a.actual_spent || 0) / pkgA) * 100 : 0;
                valB = pkgB > 0 ? ((b.actual_spent || 0) / pkgB) * 100 : 0;
            } else if (sortField === 'total_package') {
                valA = parsePackageNumber(a.total_package);
                valB = parsePackageNumber(b.total_package);
            }

            if (valA < valB) return sortDirection === 'asc' ? -1 : 1;
            if (valA > valB) return sortDirection === 'asc' ? 1 : -1;
            return 0;
        });

    // Selected KOL object for modal preview
    const selectedExistingKol = allKols.find(k => k.id === newKolId);

    return (
        <div className="workspace-page influencer-progress">
            {/* Top Toolbar (Search, Filter & Add Deal) */}
            <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-3">
                    <div className="relative min-w-[240px]">
                        <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--tp-faint)]" />
                        <input 
                            type="text"
                            value={searchQuery}
                            onChange={e => setSearchQuery(e.target.value)}
                            placeholder="Search KOL name"
                            className="h-10 w-full pl-9 pr-3 text-[13px]"
                        />
                    </div>

                    {/* Status filter.

                        It used to be a Filter icon beside the words "Default
                        Statuses" and a checklist of plain text. Two things were
                        wrong with that: the trigger never showed WHICH statuses
                        were on, so "Default Statuses" was a label you had to
                        open the menu to decode, and the list rendered each
                        status as grey text when the table renders it as a
                        coloured chip, so the two did not look like the same
                        thing.

                        Now the trigger carries the chips themselves and the
                        menu shows each status exactly as the table draws it,
                        with the number of deals currently in it. */}
                    {(() => {
                        const allActiveStatuses = allAvailableTags;
                        const countFor = (t: string) =>
                            collaborations.filter(c => (c.progress_status || '') === t).length;
                        const isAll = selectedStatuses.length === 0 || selectedStatuses.length === allActiveStatuses.length;
                        const shown = selectedStatuses.slice(0, 2);

                        return (
                            <div className="relative" ref={statusFilterRef}>
                                <button
                                    type="button"
                                    onClick={() => setShowStatusFilterPopover(!showStatusFilterPopover)}
                                    aria-expanded={showStatusFilterPopover}
                                    className="tp-filter-trigger flex items-center gap-2 text-[13px]"
                                >
                                    <span className="text-[var(--tp-muted)]">Status</span>
                                    {isAll ? (
                                        <span className="font-medium text-[var(--tp-ink)]">All</span>
                                    ) : (
                                        <span className="flex items-center gap-1">
                                            {shown.map(t => (
                                                <span key={t} className={`tp-chip ${getProgressTagStyle(t)} !h-[20px] !text-[11px]`}>
                                                    {t}
                                                </span>
                                            ))}
                                            {selectedStatuses.length > shown.length && (
                                                <span className="tp-num text-[11.5px] text-[var(--tp-muted)]">
                                                    +{selectedStatuses.length - shown.length}
                                                </span>
                                            )}
                                        </span>
                                    )}
                                    <ChevronRight className={`h-3.5 w-3.5 shrink-0 text-[var(--tp-faint)] transition-transform ${showStatusFilterPopover ? 'rotate-90' : ''}`} />
                                </button>

                                {showStatusFilterPopover && (
                                    <div className="tp-filter-menu absolute left-0 top-full z-50 mt-1 w-[280px] p-2">
                                        <div className="flex items-center justify-between gap-2 px-1 pb-2">
                                            <span className="text-[11px] font-semibold text-[var(--tp-muted)]">Show deals in</span>
                                            <div className="flex items-center gap-2">
                                                <button
                                                    type="button"
                                                    onClick={() => setSelectedStatuses([...allActiveStatuses])}
                                                    className="text-[11px] font-medium text-[var(--tp-pen)] hover:underline"
                                                >
                                                    Select all
                                                </button>
                                                <button
                                                    type="button"
                                                    onClick={() => setSelectedStatuses([])}
                                                    className="text-[11px] font-medium text-[var(--tp-muted)] hover:underline"
                                                >
                                                    Clear
                                                </button>
                                            </div>
                                        </div>

                                        <div className="max-h-64 space-y-0.5 overflow-y-auto border-t border-[var(--tp-rule)] pt-2">
                                            {allActiveStatuses.map(t => {
                                                const on = selectedStatuses.includes(t);
                                                const n = countFor(t);
                                                return (
                                                    <label
                                                        key={t}
                                                        className={`flex cursor-pointer items-center justify-between gap-2 rounded-[3px] px-1.5 py-1 transition-colors ${on ? 'bg-[var(--tp-pen-wash)]' : 'hover:bg-[var(--tp-surface-hover)]'}`}
                                                    >
                                                        <span className="flex min-w-0 items-center gap-2">
                                                            <input
                                                                type="checkbox"
                                                                checked={on}
                                                                onChange={() => setSelectedStatuses(
                                                                    on ? selectedStatuses.filter(x => x !== t) : [...selectedStatuses, t]
                                                                )}
                                                                className="h-3.5 w-3.5 shrink-0 accent-[var(--tp-pen)]"
                                                            />
                                                            <span className={`tp-chip ${getProgressTagStyle(t)} !h-[20px] !text-[11px]`}>{t}</span>
                                                        </span>
                                                        <span className={`tp-num shrink-0 text-[11.5px] ${n > 0 ? 'text-[var(--tp-muted)]' : 'text-[var(--tp-faint)]'}`}>
                                                            {n}
                                                        </span>
                                                    </label>
                                                );
                                            })}
                                        </div>

                                        <p className="mt-2 border-t border-[var(--tp-rule)] px-1 pt-2 text-[11px] leading-snug text-[var(--tp-meta)]">
                                            Status is set automatically from the reported videos and the payment progress.
                                        </p>
                                    </div>
                                )}
                            </div>
                        );
                    })()}

                    {/* Product filter.

                        Same shape as the status filter beside it: a trigger
                        that says what is on without being opened, and a menu
                        that draws each product exactly as the table draws it,
                        with the number of deals currently in it. Two controls
                        doing the same job should not be two different
                        controls. */}
                    {(() => {
                        const countFor = (prod: string) =>
                            collaborations.filter(c => (c.product || DEFAULT_PRODUCT) === prod).length;
                        const isAll = selectedProducts.length === 0 || selectedProducts.length === PRODUCTS.length;

                        return (
                            <div className="relative" ref={productFilterRef}>
                                <button
                                    type="button"
                                    onClick={() => setShowProductFilterPopover(!showProductFilterPopover)}
                                    aria-expanded={showProductFilterPopover}
                                    className="tp-filter-trigger flex items-center gap-2 text-[13px]"
                                >
                                    <span className="text-[var(--tp-muted)]">Product</span>
                                    {isAll ? (
                                        <span className="font-medium text-[var(--tp-ink)]">All</span>
                                    ) : (
                                        <span className="flex items-center gap-1">
                                            {selectedProducts.map(prod => (
                                                <span key={prod} className="tp-chip !h-[20px] !text-[11px]">{prod}</span>
                                            ))}
                                        </span>
                                    )}
                                    <ChevronRight className={`h-3.5 w-3.5 shrink-0 text-[var(--tp-faint)] transition-transform ${showProductFilterPopover ? 'rotate-90' : ''}`} />
                                </button>

                                {showProductFilterPopover && (
                                    <div className="tp-filter-menu absolute left-0 top-full z-50 mt-1 w-[240px] p-2">
                                        <div className="flex items-center justify-between gap-2 px-1 pb-2">
                                            <span className="text-[11px] font-semibold text-[var(--tp-muted)]">Show deals for</span>
                                            <button
                                                type="button"
                                                onClick={() => setSelectedProducts([])}
                                                className="text-[11px] font-medium text-[var(--tp-muted)] hover:underline"
                                            >
                                                Clear
                                            </button>
                                        </div>

                                        <div className="space-y-0.5 border-t border-[var(--tp-rule)] pt-2">
                                            {PRODUCTS.map(prod => {
                                                const on = selectedProducts.includes(prod);
                                                const n = countFor(prod);
                                                return (
                                                    <label
                                                        key={prod}
                                                        className={`flex cursor-pointer items-center justify-between gap-2 rounded-[3px] px-1.5 py-1 transition-colors ${on ? 'bg-[var(--tp-pen-wash)]' : 'hover:bg-[var(--tp-surface-hover)]'}`}
                                                    >
                                                        <span className="flex min-w-0 items-center gap-2">
                                                            <input
                                                                type="checkbox"
                                                                checked={on}
                                                                onChange={() => setSelectedProducts(
                                                                    on ? selectedProducts.filter(x => x !== prod) : [...selectedProducts, prod]
                                                                )}
                                                                className="h-3.5 w-3.5 shrink-0 accent-[var(--tp-pen)]"
                                                            />
                                                            <span className="tp-chip !h-[20px] !text-[11px]">{prod}</span>
                                                        </span>
                                                        <span className={`tp-num shrink-0 text-[11.5px] ${n > 0 ? 'text-[var(--tp-muted)]' : 'text-[var(--tp-faint)]'}`}>
                                                            {n}
                                                        </span>
                                                    </label>
                                                );
                                            })}
                                        </div>
                                    </div>
                                )}
                            </div>
                        );
                    })()}
                </div>

                <button 
                    onClick={() => {
                        setShowAddModal(true);
                        setNewStartMonth(formatDateDisplay(new Date().toISOString()));
                    }}
                    className="primary-btn flex h-10 w-fit shrink-0 items-center justify-center gap-1.5 rounded-[3px] bg-[var(--accent-color)] px-5 text-[13px] font-semibold text-[var(--tp-on-accent)]"
                >
                    <Plus className="w-4 h-4" />
                    <span>Add new deal</span>
                </button>
            </div>

            {/* Table Layout */}
            <div ref={tableContainerRef} className="card tp-sheet-flush tp-table-scroll">
                <table className="w-full text-left text-sm">
                    <thead className="select-none">
                        <tr>
                            <th onClick={() => handleSort('start_month')} className="min-w-[140px] cursor-pointer hover:text-[var(--tp-ink)]">
                                <div className="flex items-center gap-1">
                                    <span>Collab started</span>
                                    <ArrowUpDown className="h-3 w-3 shrink-0 text-[var(--tp-faint)]" />
                                </div>
                            </th>
                            <th onClick={() => handleSort('kol_name')} className="min-w-[200px] cursor-pointer hover:text-[var(--tp-ink)]">
                                <div className="flex items-center gap-1">
                                    <span>KOL</span>
                                    <ArrowUpDown className="h-3 w-3 shrink-0 text-[var(--tp-faint)]" />
                                </div>
                            </th>
                            <th className="min-w-[120px]">Product</th>
                            <th onClick={() => handleSort('progress_status')} className="min-w-[160px] cursor-pointer hover:text-[var(--tp-ink)]">
                                <div className="flex items-center gap-1">
                                    <span>Status</span>
                                    <ArrowUpDown className="h-3 w-3 shrink-0 text-[var(--tp-faint)]" />
                                </div>
                            </th>
                            <th onClick={() => handleSort('total_package')} className="min-w-[110px] cursor-pointer text-right hover:text-[var(--tp-ink)]">
                                <div className="flex items-center justify-end gap-1">
                                    <span>Package (USD)</span>
                                    <ArrowUpDown className="h-3 w-3 shrink-0 text-[var(--tp-faint)]" />
                                </div>
                            </th>
                            <th onClick={() => handleSort('payment_percent')} className="min-w-[180px] cursor-pointer hover:text-[var(--tp-ink)]">
                                <div className="flex items-center gap-1">
                                    <span>Payment progress</span>
                                    <ArrowUpDown className="h-3 w-3 shrink-0 text-[var(--tp-faint)]" />
                                </div>
                            </th>
                            <th className="min-w-[150px]">Content progress</th>
                            <th className="min-w-[240px]">Reported videos</th>
                            <th className="min-w-[120px]">Released date</th>
                            <th className="min-w-[110px] text-right">Latest views</th>
                            <th className="min-w-[140px]">Contract</th>
                            <th className="min-w-[80px] text-center">Action</th>
                        </tr>
                    </thead>
                    <tbody>
                        {loading ? (
                            <tr><td colSpan={12}><div className="tp-empty"><span className="tp-skeleton h-3.5 w-48" /></div></td></tr>
                        ) : processedCollaborations.length === 0 ? (
                            <tr><td colSpan={12}><div className="tp-empty"><p className="tp-empty-title">No deals match this view</p><p className="tp-empty-body">Clear the search, or widen the product or status filter, to see the rest of the collaborations.</p></div></td></tr>
                        ) : (
                            processedCollaborations.map(c => {
                                const totalPkgNum = parsePackageNumber(c.total_package);
                                const actualSpent = c.actual_spent || 0;
                                const paymentPercent = totalPkgNum > 0 ? Math.min(100, Math.round((actualSpent / totalPkgNum) * 100)) : 0;

                                const isExpanded = !!expandedVideoRows[c.id];
                                const allVids = c.videosList || [];
                                const displayedVids = isExpanded ? allVids : allVids.slice(0, 4);

                                return (
                                    <tr key={c.id} className="align-top">
                                        {/* 1. Collab Started */}
                                        <td className="px-4 py-3 whitespace-nowrap text-xs font-normal text-[var(--tp-ink-2)]">
                                            <button 
                                                onClick={e => openPopover(e, c, 'date')}
                                                className="hover:bg-[var(--tp-surface-hover)] px-2 py-1 rounded transition-colors text-left inline-block border border-transparent hover:border-[var(--tp-rule)]"
                                                title="Click to edit Collab Started date"
                                            >
                                                <span>{formatDateDisplay(c.start_month)}</span>
                                            </button>
                                        </td>

                                        {/* 2. KOL Column */}
                                        <td className="px-4 py-3">
                                            <KOLCell kol={c.kols} />
                                        </td>

                                        {/* 3. Product Column
                                            A product is a category, not a state, so it takes the
                                            neutral chip — the same one a platform name takes.
                                            Giving each product a hue would spend a semantic colour
                                            on something that carries no judgement. */}
                                        <td className="px-4 py-3 whitespace-nowrap">
                                            <button
                                                onClick={e => openPopover(e, c, 'product')}
                                                title="Click to change which product this deal is for"
                                                className="rounded-[3px] border border-transparent p-0.5 transition-colors hover:border-[var(--tp-rule)] hover:bg-[var(--tp-surface-hover)]"
                                            >
                                                <span className="tp-chip">{c.product || DEFAULT_PRODUCT}</span>
                                            </button>
                                        </td>

                                        {/* 4. Progress Status Column */}
                                        <td className="px-4 py-3 whitespace-nowrap">
                                            <span
                                                className={`tp-chip ${getProgressTagStyle(c.progress_status)}`}
                                                title="Set automatically from the reported videos and the payment progress"
                                            >
                                                {c.progress_status}
                                            </span>
                                        </td>

                                        {/* 5. Package Column (Moved to LEFT of Payment Progress) */}
                                        <td className="px-4 py-3 text-right font-medium text-[var(--tp-ink)] whitespace-nowrap">
                                            <button 
                                                onClick={e => openPopover(e, c, 'package')}
                                                className="hover:bg-[var(--tp-surface-hover)] px-2 py-1 rounded transition-colors text-right inline-block text-[var(--tp-ink)] font-medium border border-transparent hover:border-[var(--tp-rule)]"
                                                title="Click to edit package amount"
                                            >
                                                {formatCurrencyUSD(c.total_package)}
                                            </button>
                                        </td>

                                        {/* 6. Payment Progress Column
                                            The denominator is deliberately absent: Package sits in the
                                            very next column to the left, so "$8,500 / $10,000 paid"
                                            printed the same figure twice and was what overflowed the
                                            cell on large budgets. The full sentence is in the title. */}
                                        <td className="px-4 py-3 min-w-[180px]">
                                            <ProgressMeter
                                                percent={paymentPercent}
                                                label={<>{formatCurrencyUSD(actualSpent)} paid</>}
                                                title={`${formatCurrencyUSD(actualSpent)} of ${formatCurrencyUSD(c.total_package)} paid — click to update actual budget spent`}
                                                onClick={e => openPopover(e, c, 'payment')}
                                            />
                                        </td>

                                        {/* 7. Content Progress Column */}
                                        <td className="px-4 py-3 min-w-[150px]">
                                            {(() => {
                                                const recordedCount = c.videosList?.length || 0;
                                                const agreedCount = c.content_count || 1;
                                                const percent = Math.min(100, Math.round((recordedCount / agreedCount) * 100));

                                                return (
                                                    <ProgressMeter
                                                        percent={percent}
                                                        label={<>{recordedCount} / {agreedCount} <span className="font-normal text-[var(--tp-muted)]">vids</span></>}
                                                        title={`${recordedCount} of ${agreedCount} agreed videos reported — click to edit the agreed content count`}
                                                        onClick={e => openPopover(e, c, 'count')}
                                                    />
                                                );
                                            })()}
                                        </td>

                                        {/* 8. Reported Videos Column (Shrink to 4 links max + "+XX more ▼" toggle)
                                            Its row metrics — the 8px box inset, the 24px rows, the 6px
                                            gaps — are mirrored by the Released date column next door, so
                                            each date sits on the same baseline as the video it belongs to.
                                            Change one and you must change the other. */}
                                        <td className="tp-cell-rows px-4 py-3 max-w-[260px]">
                                            <div 
                                                onClick={e => openPopover(e, c, 'videos')}
                                                className="cursor-pointer hover:bg-[var(--tp-surface-hover)]/80 p-2 rounded-[4px] border border-transparent hover:border-[var(--tp-rule)] transition-all min-h-[42px]"
                                                title="Click to manage videos & links"
                                            >
                                                {allVids.length > 0 ? (
                                                    <div className="space-y-1.5">
                                                        {displayedVids.map((vid, idx) => {
                                                            const displayTitle = vid.title || (vid.video_url ? vid.video_url.replace(/^https?:\/\/(www\.)?/, '') : `Video #${idx + 1}`);
                                                            return (
                                                                <div key={idx} className="h-6 flex items-center text-xs">
                                                                    <a 
                                                                        href={vid.video_url} 
                                                                        target="_blank" 
                                                                        rel="noopener noreferrer" 
                                                                        onClick={e => e.stopPropagation()}
                                                                        className="font-medium text-[var(--tp-info)] hover:text-[var(--tp-accent-ink)] hover:underline flex items-center gap-1.5 truncate max-w-[240px]"
                                                                        title={vid.video_url}
                                                                    >
                                                                        {renderPlatformIcon(vid.video_url)}
                                                                        <span className="truncate">{displayTitle}</span>
                                                                    </a>
                                                                </div>
                                                            );
                                                        })}
                                                        {allVids.length > 4 && (
                                                            <button
                                                                type="button"
                                                                onClick={e => {
                                                                    e.stopPropagation();
                                                                    setExpandedVideoRows(prev => ({ ...prev, [c.id]: !prev[c.id] }));
                                                                }}
                                                                className="text-[11px] font-semibold text-[var(--tp-accent-ink)] hover:text-[var(--tp-accent-ink)] pt-1 block"
                                                            >
                                                                {isExpanded ? '▲ Show less' : `▼ +${allVids.length - 4} more video${allVids.length - 4 > 1 ? 's' : ''}`}
                                                            </button>
                                                        )}
                                                    </div>
                                                ) : (
                                                    <span className="text-xs text-[var(--tp-meta)] italic flex items-center gap-1">
                                                        <Plus className="w-3.5 h-3.5" /> Add videos...
                                                    </span>
                                                )}
                                            </div>
                                        </td>

                                        {/* 9. Released Date Column — one date per reported video.
                                            It used to print c.released_date, which is only the newest
                                            date rolled up onto the row, so a deal with five videos showed
                                            one date and gave no way to tell which video it belonged to. */}
                                        <td className="tp-cell-rows px-4 py-3 whitespace-nowrap text-xs font-normal text-[var(--tp-muted)]">
                                            {/* Mirrors the videos cell's box so the rows register. */}
                                            <div className="p-2 border border-transparent min-h-[42px]">
                                                {allVids.length > 0 ? (
                                                    <div className="space-y-1.5">
                                                        {displayedVids.map((vid, idx) => (
                                                            <div
                                                                key={vid.id || idx}
                                                                className="h-6 flex items-center text-xs tabular-nums"
                                                                title={vid.title || vid.video_url}
                                                            >
                                                                {vid.released_date
                                                                    ? formatDateDisplay(vid.released_date)
                                                                    : <span className="text-[var(--tp-meta)]">Not released yet</span>}
                                                            </div>
                                                        ))}
                                                    </div>
                                                ) : (
                                                    <span className="h-6 flex items-center text-xs text-[var(--tp-meta)]">—</span>
                                                )}
                                            </div>
                                        </td>

                                        {/* 10. Latest views — one figure per reported video, on the
                                            same row metrics as the two columns before it so a video,
                                            its release date and its view count sit on one line. The
                                            number is whatever the view-count worker last recorded;
                                            no new storage was needed for it. */}
                                        <td className="tp-cell-rows px-4 py-3 whitespace-nowrap text-right">
                                            <div className="p-2 border border-transparent min-h-[42px]">
                                                {allVids.length > 0 ? (
                                                    <div className="space-y-1.5">
                                                        {displayedVids.map((vid, idx) => (
                                                            <div
                                                                key={vid.id || idx}
                                                                className="h-6 flex items-center justify-end text-xs"
                                                                title={vid.title || vid.video_url}
                                                            >
                                                                {typeof vid.current_views === 'number'
                                                                    ? <span className="tp-num font-medium text-[var(--tp-ink)]">{formatCompactNumber(vid.current_views)}</span>
                                                                    : <span className="text-[var(--tp-meta)]">—</span>}
                                                            </div>
                                                        ))}
                                                    </div>
                                                ) : (
                                                    <span className="h-6 flex items-center justify-end text-xs text-[var(--tp-meta)]">—</span>
                                                )}
                                            </div>
                                        </td>

                                        {/* 10. Agreement / Contract Documents Column */}
                                        <td className="px-4 py-3 max-w-[180px]">
                                            <div 
                                                onClick={e => openPopover(e, c, 'agreement')}
                                                className="cursor-pointer hover:bg-[var(--tp-surface-hover)]/80 p-2 rounded-[4px] border border-transparent hover:border-[var(--tp-rule)] transition-all min-h-[42px]"
                                                title="Click to manage agreement documents"
                                            >
                                                {(() => {
                                                    const urls: string[] = (c.agreement_link || '').match(/(https?:\/\/[^\s,]+)/g) || [];
                                                    if (urls.length === 0 && c.agreement_link && c.agreement_link.trim()) urls.push(c.agreement_link.trim());

                                                    if (urls.length > 0) {
                                                        return (
                                                            <div className="space-y-1">
                                                                {urls.map((url, idx) => {
                                                                    const docName = getContractDisplayName(url, urls.length > 1 ? idx + 1 : undefined);
                                                                    return (
                                                                        <div key={idx} className="h-6 flex items-center text-xs">
                                                                            <a
                                                                                href={url}
                                                                                target="_blank"
                                                                                rel="noopener noreferrer"
                                                                                onClick={e => e.stopPropagation()}
                                                                                className="font-medium text-[var(--tp-accent-ink)] hover:text-[var(--tp-accent-ink)] hover:underline flex items-center gap-1.5 truncate max-w-[160px]"
                                                                                title={url}
                                                                            >
                                                                                <FileText className="w-3.5 h-3.5 text-[var(--tp-accent-ink)] shrink-0" />
                                                                                <span className="truncate">{docName.length > 20 ? `${docName.substring(0, 18)}...` : docName}</span>
                                                                            </a>
                                                                        </div>
                                                                    );
                                                                })}
                                                            </div>
                                                        );
                                                    }
                                                    return (
                                                        <span className="text-xs text-[var(--tp-meta)] italic flex items-center gap-1">
                                                            <Plus className="w-3.5 h-3.5" /> Add doc...
                                                        </span>
                                                    );
                                                })()}
                                            </div>
                                        </td>

                                        {/* 10. Action Column: Delete Deal Record */}
                                        <td className="px-4 py-3 text-center whitespace-nowrap">
                                            <button 
                                                onClick={() => setDeleteConfirmCollab(c)}
                                                className="p-1.5 text-[var(--tp-meta)] hover:text-[var(--tp-danger)] hover:bg-[var(--tp-danger-soft)] rounded-[3px] transition-colors"
                                                title="Delete Deal"
                                            >
                                                <Trash2 className="w-4 h-4" />
                                            </button>
                                        </td>
                                    </tr>
                                );
                            })
                        )}
                    </tbody>
                </table>
            </div>

            {/* STICKY CELL-ANCHORED POPOVERS — Clean theme, no heavy shadows */}
            {activePopover && activePopover.anchorRect && createPortal(
                <div 
                    ref={popoverRef}
                    onClick={e => e.stopPropagation()}
                    style={calcPopoverPosition(activePopover.anchorRect, 320, 360)}
                    className="bg-white rounded-[4px] border border-[var(--tp-rule-panel)]/80 shadow-lg p-4 w-80 font-sans"
                >
                    {/* 1. Date Single Mini Calendar Popover */}
                    {activePopover.type === 'date' && (
                        <MiniCalendarPicker 
                            initialDate={collaborations.find(c => c.id === activePopover.rowId)?.start_month}
                            onSelectDate={(formattedDate) => updateCollaborationField(activePopover.rowId, 'start_month', formattedDate)}
                            onClose={() => setActivePopover(null)}
                        />
                    )}

                    {/* 2. Product Popover

                        Two products, no free text and nothing to add: unlike
                        the status tags below, the vocabulary is fixed by a
                        check constraint in the database, so a picker that
                        could invent a third value would only invent a value
                        the insert would reject. */}
                    {activePopover.type === 'product' && (
                        <div className="space-y-3" onClick={e => e.stopPropagation()}>
                            <div className="flex justify-between items-center pb-2 border-b border-[var(--tp-rule)]">
                                <span className="font-semibold text-xs text-[var(--tp-ink)]">Product</span>
                                <button onClick={() => setActivePopover(null)} className="text-[var(--tp-meta)] hover:text-[var(--tp-muted)]"><X className="w-4 h-4" /></button>
                            </div>

                            <div className="space-y-1.5">
                                {PRODUCTS.map(prod => {
                                    const current = (collaborations.find(c => c.id === activePopover.rowId)?.product || DEFAULT_PRODUCT) === prod;
                                    return (
                                        <button
                                            key={prod}
                                            onClick={() => updateCollaborationField(activePopover.rowId, 'product', prod)}
                                            className={`flex w-full items-center justify-between gap-2 rounded-[4px] p-1 transition-colors ${current ? 'bg-[var(--tp-pen-wash)]' : 'hover:bg-[var(--tp-surface-sunken)]'}`}
                                        >
                                            <span className="tp-chip">{prod}</span>
                                            {current && <Check className="mr-1 h-3.5 w-3.5 shrink-0 text-[var(--tp-pen)]" />}
                                        </button>
                                    );
                                })}
                            </div>

                            <p className="border-t border-[var(--tp-rule)] pt-2 text-[11px] leading-snug text-[var(--tp-meta)]">
                                A deal is for one product. A creator working on both holds one deal for each.
                            </p>
                        </div>
                    )}

                    {/* 3. Status Tag Popover (With Hover Edit/Delete Action Icons) */}
                    {activePopover.type === 'progress' && (
                        <div className="space-y-3" onClick={e => e.stopPropagation()}>
                            <div className="flex justify-between items-center pb-2 border-b border-[var(--tp-rule)]">
                                <span className="font-semibold text-xs text-[var(--tp-ink)]">Status Tag</span>
                                <button onClick={() => setActivePopover(null)} className="text-[var(--tp-meta)] hover:text-[var(--tp-muted)]"><X className="w-4 h-4" /></button>
                            </div>

                            {/* Tag Options List */}
                            <div className="space-y-1.5 max-h-52 overflow-y-auto pr-1">
                                {allAvailableTags.map((t, idx) => {
                                    const isSystem = SYSTEM_DEFAULT_PROGRESS_TAGS.includes(t);
                                    if (editingTagIdx === idx) {
                                        return (
                                            <div key={idx} className="flex items-center gap-1.5 p-1 bg-[var(--tp-surface-sunken)] rounded-[4px] border border-[var(--tp-rule-strong)]">
                                                <input 
                                                    type="text" 
                                                    autoFocus 
                                                    value={editingTagVal}
                                                    onChange={e => setEditingTagVal(e.target.value)}
                                                    onKeyDown={e => {
                                                        if (e.key === 'Enter') handleSaveEditTag(idx);
                                                    }}
                                                    className="w-full text-xs p-1 border border-[var(--tp-rule)] rounded-[4px] outline-none focus:ring-1 focus:ring-[var(--accent-color)] bg-white font-medium"
                                                />
                                                <button 
                                                    onClick={() => handleSaveEditTag(idx)} 
                                                    className="p-1 text-[var(--tp-accent-ink)] hover:bg-[var(--tp-accent-soft)] rounded-[4px] shrink-0"
                                                    title="Save name"
                                                >
                                                    <Check className="w-3.5 h-3.5" />
                                                </button>
                                            </div>
                                        );
                                    }

                                    return (
                                        <div key={t} className="group/tag flex items-center justify-between p-1 rounded-[4px] hover:bg-[var(--tp-surface-sunken)] transition-colors">
                                            <button
                                                onClick={() => updateCollaborationField(activePopover.rowId, 'progress_status', t)}
                                                className={`tp-chip flex-1 justify-start ${getProgressTagStyle(t)}`}
                                            >
                                                <span>{t}</span>
                                            </button>
                                            {!isSystem && (
                                                <div className="opacity-0 group-hover/tag:opacity-100 flex items-center gap-0.5 ml-1 transition-opacity">
                                                    <button 
                                                        onClick={e => { e.stopPropagation(); setEditingTagIdx(idx); setEditingTagVal(t); }} 
                                                        className="p-1 text-[var(--tp-meta)] hover:text-[var(--tp-ink-2)] hover:bg-[var(--tp-surface-active)]/80 rounded-[3px]"
                                                        title="Rename tag"
                                                    >
                                                        <Edit2 className="w-3.5 h-3.5" />
                                                    </button>
                                                    <button 
                                                        onClick={e => { e.stopPropagation(); handleDeleteTag(idx); }} 
                                                        className="p-1 text-[var(--tp-meta)] hover:text-[var(--tp-danger)] hover:bg-[var(--tp-danger-soft)] rounded-[3px]"
                                                        title="Delete tag option"
                                                    >
                                                        <Trash2 className="w-3.5 h-3.5" />
                                                    </button>
                                                </div>
                                            )}
                                        </div>
                                    );
                                })}
                            </div>

                            {/* Add Custom Tag Form */}
                            <div className="pt-2 border-t border-[var(--tp-rule)] flex gap-1.5">
                                <input 
                                    type="text" 
                                    value={newCustomTagInput} 
                                    onChange={e => setNewCustomTagInput(e.target.value)} 
                                    placeholder="Add custom status tag..." 
                                    className="w-full p-1.5 border border-[var(--tp-rule-strong)] rounded-[4px] text-xs outline-none focus:ring-1 focus:ring-[var(--accent-color)] font-normal"
                                    onKeyDown={e => { if (e.key === 'Enter') handleAddCustomTag(); }}
                                />
                                <button 
                                    onClick={handleAddCustomTag}
                                    className="px-3 py-1.5 text-xs font-medium text-white bg-[var(--tp-ink)] hover:bg-[var(--tp-ink-2)] rounded-[4px] shrink-0"
                                >
                                    Add
                                </button>
                            </div>

                            {/* Reset to Auto Status helper */}
                            <div className="pt-1 text-center">
                                <button
                                    onClick={() => handleResetToAutoStatus(activePopover.rowId)}
                                    className="text-[11px] text-[var(--tp-meta)] hover:text-[var(--tp-muted)] flex items-center justify-center gap-1 w-full"
                                >
                                    <RotateCcw className="w-3 h-3" />
                                    <span>Reset to auto status</span>
                                </button>
                            </div>
                        </div>
                    )}

                    {/* 4. Actual Spent (Payment) Popover */}
                    {activePopover.type === 'payment' && (
                        <div className="space-y-3">
                            <div className="flex justify-between items-center pb-2 border-b border-[var(--tp-rule)]">
                                <span className="font-semibold text-xs text-[var(--tp-ink)]">Update Budget Spent</span>
                                <button onClick={() => setActivePopover(null)} className="text-[var(--tp-meta)] hover:text-[var(--tp-muted)]"><X className="w-4 h-4" /></button>
                            </div>
                            <div className="space-y-1.5">
                                <label className="block text-xs font-semibold text-[var(--tp-muted)]">Actual Spent ($)</label>
                                <input 
                                    type="number" 
                                    value={spentInputVal} 
                                    onChange={e => setSpentInputVal(e.target.value)}
                                    className="w-full p-2 border border-[var(--tp-rule-strong)] rounded-[4px] text-xs outline-none focus:ring-2 focus:ring-[var(--accent-color)] font-medium"
                                    placeholder="0"
                                    autoFocus
                                    onKeyDown={e => {
                                        if (e.key === 'Enter') {
                                            updateCollaborationField(activePopover.rowId, 'actual_spent', parseFloat(spentInputVal) || 0);
                                        }
                                    }}
                                />
                            </div>
                            <div className="flex justify-end gap-2 pt-1">
                                <button onClick={() => setActivePopover(null)} className="px-3 py-1.5 text-xs text-[var(--tp-muted)] hover:bg-[var(--tp-surface-hover)] rounded-[4px]">Cancel</button>
                                <button 
                                    onClick={() => updateCollaborationField(activePopover.rowId, 'actual_spent', parseFloat(spentInputVal) || 0)} 
                                    className="px-4 py-1.5 text-xs font-medium text-[var(--tp-on-accent)] bg-[var(--accent-color)] hover:bg-[var(--tp-accent-strong)] rounded-[4px]"
                                >
                                    Save
                                </button>
                            </div>
                        </div>
                    )}

                    {/* 5. Package Amount Popover */}
                    {activePopover.type === 'package' && (
                        <div className="space-y-3">
                            <div className="flex justify-between items-center pb-2 border-b border-[var(--tp-rule)]">
                                <span className="font-semibold text-xs text-[var(--tp-ink)]">Update Package Amount</span>
                                <button onClick={() => setActivePopover(null)} className="text-[var(--tp-meta)] hover:text-[var(--tp-muted)]"><X className="w-4 h-4" /></button>
                            </div>
                            <div className="space-y-1.5">
                                <label className="block text-xs font-semibold text-[var(--tp-muted)]">Package Amount ($)</label>
                                <input 
                                    type="text" 
                                    value={pkgInputVal} 
                                    onChange={e => setPkgInputVal(e.target.value)}
                                    className="w-full p-2 border border-[var(--tp-rule-strong)] rounded-[4px] text-xs outline-none focus:ring-2 focus:ring-[var(--accent-color)] font-medium"
                                    placeholder="$5,000"
                                    autoFocus
                                    onKeyDown={e => {
                                        if (e.key === 'Enter') {
                                            updateCollaborationField(activePopover.rowId, 'total_package', pkgInputVal);
                                        }
                                    }}
                                />
                            </div>
                            <div className="flex justify-end gap-2 pt-1">
                                <button onClick={() => setActivePopover(null)} className="px-3 py-1.5 text-xs text-[var(--tp-muted)] hover:bg-[var(--tp-surface-hover)] rounded-[4px]">Cancel</button>
                                <button 
                                    onClick={() => updateCollaborationField(activePopover.rowId, 'total_package', pkgInputVal)} 
                                    className="px-4 py-1.5 text-xs font-medium text-[var(--tp-on-accent)] bg-[var(--accent-color)] hover:bg-[var(--tp-accent-strong)] rounded-[4px]"
                                >
                                    Save
                                </button>
                            </div>
                        </div>
                    )}

                    {/* 6. Agreed Content Count Popover */}
                    {activePopover.type === 'count' && (
                        <div className="space-y-3">
                            <div className="flex justify-between items-center pb-2 border-b border-[var(--tp-rule)]">
                                <span className="font-semibold text-xs text-[var(--tp-ink)]">Agreed Videos Count</span>
                                <button onClick={() => setActivePopover(null)} className="text-[var(--tp-meta)] hover:text-[var(--tp-muted)]"><X className="w-4 h-4" /></button>
                            </div>
                            <div className="space-y-1.5">
                                <label className="block text-xs font-semibold text-[var(--tp-muted)]">Expected Total Videos</label>
                                <input 
                                    type="number" 
                                    min="1"
                                    value={countInputVal} 
                                    onChange={e => setCountInputVal(parseInt(e.target.value) || 1)}
                                    className="w-full p-2 border border-[var(--tp-rule-strong)] rounded-[4px] text-xs outline-none focus:ring-2 focus:ring-[var(--accent-color)] font-medium"
                                    autoFocus
                                    onKeyDown={e => {
                                        if (e.key === 'Enter') {
                                            updateCollaborationField(activePopover.rowId, 'content_count', countInputVal);
                                        }
                                    }}
                                />
                            </div>
                            <div className="flex justify-end gap-2 pt-1">
                                <button onClick={() => setActivePopover(null)} className="px-3 py-1.5 text-xs text-[var(--tp-muted)] hover:bg-[var(--tp-surface-hover)] rounded-[4px]">Cancel</button>
                                <button 
                                    onClick={() => updateCollaborationField(activePopover.rowId, 'content_count', countInputVal)} 
                                    className="px-4 py-1.5 text-xs font-medium text-[var(--tp-on-accent)] bg-[var(--accent-color)] hover:bg-[var(--tp-accent-strong)] rounded-[4px]"
                                >
                                    Save
                                </button>
                            </div>
                        </div>
                    )}

                    {/* 7. Videos Manager Popover */}
                    {activePopover.type === 'videos' && (
                        <div className="space-y-3">
                            <div className="flex justify-between items-center pb-2 border-b border-[var(--tp-rule)]">
                                <span className="font-semibold text-xs text-[var(--tp-ink)]">Reported videos</span>
                                <button onClick={() => setActivePopover(null)} className="text-[var(--tp-meta)] hover:text-[var(--tp-muted)]"><X className="w-4 h-4" /></button>
                            </div>

                            {/* Existing Video URLs List */}
                            <div className="space-y-2 max-h-48 overflow-y-auto pr-1">
                                {videoUrlsList.map((url, idx) => {
                                    if (editingUrlIdx === idx) {
                                        return (
                                            <div key={idx} className="flex items-center gap-1 p-1 bg-[var(--tp-surface-sunken)] rounded-[4px] border border-[var(--tp-rule)]">
                                                <input 
                                                    type="text" 
                                                    autoFocus
                                                    value={editingUrlVal} 
                                                    onChange={e => setEditingUrlVal(e.target.value)}
                                                    className="w-full text-xs p-1 border border-[var(--tp-rule)] rounded-[4px] outline-none focus:ring-1 focus:ring-[var(--accent-color)] bg-white font-normal"
                                                />
                                                <button 
                                                    onClick={() => {
                                                        const copy = [...videoUrlsList];
                                                        copy[idx] = editingUrlVal.trim();
                                                        setVideoUrlsList(copy);
                                                        setEditingUrlIdx(null);
                                                    }} 
                                                    className="p-1 text-[var(--tp-accent-ink)] hover:bg-[var(--tp-accent-soft)] rounded-[4px] shrink-0"
                                                    title="Save URL"
                                                >
                                                    <Check className="w-3.5 h-3.5" />
                                                </button>
                                            </div>
                                        );
                                    }

                                    return (
                                        <div key={idx} className="flex items-center justify-between gap-2 p-1.5 bg-[var(--tp-surface-sunken)] rounded-[4px] border border-[var(--tp-rule)] group/vlink">
                                            <div className="flex items-center gap-1.5 truncate max-w-[190px]">
                                                {renderPlatformIcon(url)}
                                                <span className="text-[11px] font-normal text-[var(--tp-ink-2)] truncate">{url}</span>
                                            </div>
                                            <div className="flex items-center gap-0.5">
                                                <button 
                                                    onClick={() => { setEditingUrlIdx(idx); setEditingUrlVal(url); }} 
                                                    className="text-[var(--tp-meta)] hover:text-[var(--tp-ink-2)] p-1 rounded-[3px]"
                                                    title="Edit video URL"
                                                >
                                                    <Edit2 className="w-3.5 h-3.5" />
                                                </button>
                                                <button 
                                                    onClick={() => setVideoUrlsList(prev => prev.filter((_, i) => i !== idx))} 
                                                    className="text-[var(--tp-meta)] hover:text-[var(--tp-danger)] p-1 rounded-[3px]"
                                                    title="Delete video"
                                                >
                                                    <Trash2 className="w-3.5 h-3.5" />
                                                </button>
                                            </div>
                                        </div>
                                    );
                                })}
                            </div>

                            {/* Add New Video Link Input */}
                            <div className="pt-2 border-t border-[var(--tp-rule)] space-y-2">
                                <label className="tp-field-label">Add Video Link</label>
                                <input 
                                    type="text" 
                                    value={newVideoUrlInput} 
                                    onChange={e => setNewVideoUrlInput(e.target.value)} 
                                    placeholder="https://www.youtube.com/watch?v=..."
                                    className="w-full p-2 border border-[var(--tp-rule-strong)] rounded-[4px] text-xs outline-none focus:ring-2 focus:ring-[var(--accent-color)] font-normal"
                                    onKeyDown={e => { if (e.key === 'Enter') handleSaveVideosPopover(activePopover.rowId); }}
                                />
                            </div>

                            <div className="flex justify-end gap-2 pt-2">
                                <button onClick={() => setActivePopover(null)} className="px-3 py-1.5 text-xs text-[var(--tp-muted)] hover:bg-[var(--tp-surface-hover)] rounded-[4px]">Cancel</button>
                                <button 
                                    onClick={() => handleSaveVideosPopover(activePopover.rowId)} 
                                    className="px-4 py-1.5 text-xs font-medium text-[var(--tp-on-accent)] bg-[var(--accent-color)] hover:bg-[var(--tp-accent-strong)] rounded-[4px]"
                                >
                                    Save Videos
                                </button>
                            </div>
                        </div>
                    )}

                    {/* 8. Agreement Documents Popover */}
                    {activePopover.type === 'agreement' && (
                        <div className="space-y-3">
                            <div className="flex justify-between items-center pb-2 border-b border-[var(--tp-rule)]">
                                <span className="font-semibold text-xs text-[var(--tp-ink)]">Agreement &amp; Contracts</span>
                                <button onClick={() => setActivePopover(null)} className="text-[var(--tp-meta)] hover:text-[var(--tp-muted)]"><X className="w-4 h-4" /></button>
                            </div>

                            {/* Existing Documents URLs List */}
                            <div className="space-y-2 max-h-48 overflow-y-auto pr-1">
                                {agreementUrlsList.map((url, idx) => {
                                    if (editingAgreementIdx === idx) {
                                        return (
                                            <div key={idx} className="flex items-center gap-1 p-1 bg-[var(--tp-surface-sunken)] rounded-[4px] border border-[var(--tp-rule)]">
                                                <input 
                                                    type="text" 
                                                    autoFocus
                                                    value={editingAgreementVal} 
                                                    onChange={e => setEditingAgreementVal(e.target.value)}
                                                    className="w-full text-xs p-1 border border-[var(--tp-rule)] rounded-[4px] outline-none focus:ring-1 focus:ring-[var(--accent-color)] bg-white font-normal"
                                                />
                                                <button 
                                                    onClick={() => {
                                                        const copy = [...agreementUrlsList];
                                                        copy[idx] = editingAgreementVal.trim();
                                                        setAgreementUrlsList(copy);
                                                        setEditingAgreementIdx(null);
                                                    }} 
                                                    className="p-1 text-[var(--tp-accent-ink)] hover:bg-[var(--tp-accent-soft)] rounded-[4px] shrink-0"
                                                    title="Save URL link"
                                                >
                                                    <Check className="w-3.5 h-3.5" />
                                                </button>
                                            </div>
                                        );
                                    }

                                    return (
                                        <div key={idx} className="flex items-center justify-between gap-2 p-1.5 bg-[var(--tp-surface-sunken)] rounded-[4px] border border-[var(--tp-rule)] group/alink">
                                            <div className="flex items-center gap-1.5 truncate max-w-[190px]">
                                                <FileText className="w-3.5 h-3.5 text-[var(--tp-muted)] shrink-0" />
                                                <span className="text-[11px] font-normal text-[var(--tp-ink-2)] truncate">{url}</span>
                                            </div>
                                            <div className="flex items-center gap-0.5">
                                                <button 
                                                    onClick={() => { setEditingAgreementIdx(idx); setEditingAgreementVal(url); }}
                                                    className="text-[var(--tp-meta)] hover:text-[var(--tp-ink-2)] p-1 rounded-[3px]"
                                                    title="Edit document URL"
                                                >
                                                    <Edit2 className="w-3.5 h-3.5" />
                                                </button>
                                                <button 
                                                    onClick={() => setAgreementUrlsList(prev => prev.filter((_, i) => i !== idx))} 
                                                    className="text-[var(--tp-meta)] hover:text-[var(--tp-danger)] p-1 rounded-[3px]"
                                                    title="Delete document link"
                                                >
                                                    <Trash2 className="w-3.5 h-3.5" />
                                                </button>
                                            </div>
                                        </div>
                                    );
                                })}
                            </div>

                            {/* Add New Document Link Input */}
                            <div className="pt-2 border-t border-[var(--tp-rule)] space-y-2">
                                <label className="tp-field-label">Add New Document URL</label>
                                <input 
                                    type="text" 
                                    value={newAgreementUrlInput} 
                                    onChange={e => setNewAgreementUrlInput(e.target.value)} 
                                    placeholder="https://..."
                                    className="w-full p-2 border border-[var(--tp-rule-strong)] rounded-[4px] text-xs outline-none focus:ring-2 focus:ring-[var(--accent-color)] font-normal"
                                    onKeyDown={e => { if (e.key === 'Enter') handleSaveAgreementPopover(activePopover.rowId); }}
                                />
                            </div>

                            <div className="flex justify-end gap-2 pt-2">
                                <button onClick={() => setActivePopover(null)} className="px-3 py-1.5 text-xs text-[var(--tp-muted)] hover:bg-[var(--tp-surface-hover)] rounded-[4px]">Cancel</button>
                                <button 
                                    onClick={() => handleSaveAgreementPopover(activePopover.rowId)} 
                                    className="px-4 py-1.5 text-xs font-medium text-[var(--tp-on-accent)] bg-[var(--accent-color)] hover:bg-[var(--tp-accent-strong)] rounded-[4px]"
                                >
                                    Save Documents
                                </button>
                            </div>
                        </div>
                    )}
                </div>,
                document.body
            )}

            {/* ENHANCED ADD NEW DEAL MODAL — Rendered via Portal to escape parent container scroll */}
            {showAddModal && createPortal(
                <div className="fixed inset-0 bg-[rgba(15,21,36,0.5)] backdrop-blur-xs z-[99999] flex items-center justify-center p-4 overflow-y-auto">
                    <div className="bg-white rounded-[4px] shadow-xl w-full max-w-lg overflow-visible animate-in fade-in zoom-in-95 duration-200 my-auto border border-[var(--tp-rule)]">
                        <div className="p-5 border-b border-[var(--tp-rule)] flex justify-between items-center bg-[var(--tp-surface-sunken)]/80 rounded-t-2xl">
                            <h3 className="text-base font-semibold text-[var(--tp-ink)] flex items-center gap-2">
                                <span>Add New Influencer Deal</span>
                            </h3>
                            <button onClick={() => setShowAddModal(false)} className="text-[var(--tp-meta)] hover:text-[var(--tp-muted)]"><X className="w-5 h-5" /></button>
                        </div>

                        <form onSubmit={handleCreateCollaboration} className="p-6 space-y-5">
                            
                            {/* Mode Tabs: Select Existing vs Add New YouTube Channel */}
                            <div className="flex rounded-[4px] bg-[var(--tp-surface-hover)] p-1">
                                <button
                                    type="button"
                                    onClick={() => setKolSourceMode('existing')}
                                    className={`flex-1 py-1.5 text-xs font-medium rounded-[4px] transition-all ${
                                        kolSourceMode === 'existing'
                                            ? 'bg-white text-[var(--tp-ink)]'
                                            : 'text-[var(--tp-muted)] hover:text-[var(--tp-ink)]'
                                    }`}
                                >
                                    Existing KOL List
                                </button>
                                <button
                                    type="button"
                                    onClick={() => setKolSourceMode('new_yt')}
                                    className={`flex-1 py-1.5 text-xs font-medium rounded-[4px] transition-all flex items-center justify-center gap-1.5 ${
                                        kolSourceMode === 'new_yt'
                                            ? 'bg-white text-[var(--tp-ink)]'
                                            : 'text-[var(--tp-muted)] hover:text-[var(--tp-ink)]'
                                    }`}
                                >
                                    <Youtube className="w-3.5 h-3.5 text-[var(--tp-faint)]" />
                                    <span>New YouTube Channel</span>
                                </button>
                            </div>

                            {/* Mode 1: Select Existing KOL */}
                            {kolSourceMode === 'existing' && (
                                <div className="space-y-1.5">
                                    <label className="block text-xs font-semibold text-[var(--tp-ink-2)]">
                                        Select Creator
                                    </label>
                                    <div className="relative">
                                        <select 
                                            value={newKolId}
                                            onChange={e => setNewKolId(e.target.value)}
                                            className="w-full p-2.5 pr-8 border border-[var(--tp-rule-strong)] rounded-[4px] focus:ring-2 focus:ring-[var(--accent-color)] outline-none bg-white text-xs font-medium text-[var(--tp-ink)] appearance-none cursor-pointer"
                                        >
                                            <option value="">Choose creator from existing KOLs...</option>
                                            {allKols.map(k => (
                                                <option key={k.id} value={k.id}>{k.name} ({k.country || 'United States'})</option>
                                            ))}
                                        </select>
                                        <div className="absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none text-[var(--tp-meta)]">
                                            <ChevronRight className="w-4 h-4 rotate-90" />
                                        </div>
                                    </div>
                                </div>
                            )}

                            {/* Mode 2: Fetch New YouTube Channel URL */}
                            {kolSourceMode === 'new_yt' && (
                                <div className="space-y-1.5">
                                    <label className="block text-xs font-semibold text-[var(--tp-ink-2)]">
                                        YouTube Channel URL / Handle
                                    </label>
                                    <div className="flex gap-2">
                                        <div className="relative flex-1">
                                            <Youtube className="w-4 h-4 text-[var(--tp-meta)] absolute left-3 top-2.5" />
                                            <input 
                                                type="text" 
                                                value={ytChannelUrlInput}
                                                onChange={e => setYtChannelUrlInput(e.target.value)}
                                                placeholder="https://www.youtube.com/@Taysthetic"
                                                className="w-full pl-9 pr-3 py-2 border border-[var(--tp-rule-strong)] rounded-[4px] focus:ring-2 focus:ring-[var(--accent-color)] outline-none text-xs font-normal"
                                                onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); handleFetchYtChannel(); } }}
                                            />
                                        </div>
                                        <button
                                            type="button"
                                            onClick={handleFetchYtChannel}
                                            disabled={fetchingYt || !ytChannelUrlInput.trim()}
                                            className="px-4 py-2 bg-[var(--tp-ink)] hover:bg-[var(--tp-ink-2)] text-white rounded-[4px] text-xs font-medium transition-colors disabled:opacity-50 flex items-center gap-1.5 shrink-0"
                                        >
                                            {fetchingYt ? (
                                                <>
                                                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                                    <span>Fetching...</span>
                                                </>
                                            ) : (
                                                <span>Fetch Details</span>
                                            )}
                                        </button>
                                    </div>
                                </div>
                            )}

                            {/* LIVE KOL PREVIEW CARD */}
                            {((kolSourceMode === 'existing' && selectedExistingKol) || (kolSourceMode === 'new_yt' && fetchedKolData)) && (
                                <div className="p-3 bg-[var(--tp-surface-sunken)] rounded-[4px] border border-[var(--tp-rule)]">
                                    <div className="text-[11px] font-semibold text-[var(--tp-meta)] mb-1.5">
                                        Creator Live Preview
                                    </div>
                                    <KOLCell 
                                        kol={kolSourceMode === 'existing' ? selectedExistingKol : fetchedKolData} 
                                    />
                                </div>
                            )}

                            {/* Product.

                                Asked at creation rather than defaulted and
                                corrected later: the package and the agreed
                                content count entered on this form are the
                                terms of a deal for one specific product. */}
                            <div className="space-y-1.5">
                                <label className="block text-xs font-semibold text-[var(--tp-ink-2)]">
                                    Product
                                </label>
                                <div className="flex rounded-[4px] bg-[var(--tp-surface-hover)] p-1">
                                    {PRODUCTS.map(prod => (
                                        <button
                                            key={prod}
                                            type="button"
                                            onClick={() => setNewProduct(prod)}
                                            className={`flex-1 rounded-[4px] py-1.5 text-xs font-medium transition-all ${
                                                newProduct === prod
                                                    ? 'bg-white text-[var(--tp-ink)]'
                                                    : 'text-[var(--tp-muted)] hover:text-[var(--tp-ink)]'
                                            }`}
                                        >
                                            {prod}
                                        </button>
                                    ))}
                                </div>
                            </div>

                            {/* Collab Started Date & Package Amount Inputs */}
                            <div className="grid grid-cols-2 gap-4">
                                <div className="space-y-1.5 relative">
                                    <label className="block text-xs font-semibold text-[var(--tp-ink-2)]">
                                        Collab Started Date
                                    </label>
                                    <button 
                                        type="button"
                                        onClick={() => setShowModalCalendar(!showModalCalendar)}
                                        className="w-full p-2.5 border border-[var(--tp-rule-strong)] rounded-[4px] focus:ring-2 focus:ring-[var(--accent-color)] outline-none bg-white text-xs text-left font-medium flex items-center justify-between"
                                    >
                                        <div className="flex items-center gap-1.5 text-[var(--tp-ink)]">
                                            <Calendar className="w-4 h-4 text-[var(--tp-meta)]" />
                                            <span>{newStartMonth || 'Select Date'}</span>
                                        </div>
                                    </button>

                                    {/* Modal Single Calendar Picker Popover */}
                                    {showModalCalendar && (
                                        <div className="absolute top-full left-0 mt-1 bg-white rounded-[4px] border border-[var(--tp-rule)] shadow-xl p-3 w-72 z-50">
                                            <MiniCalendarPicker 
                                                initialDate={newStartMonth}
                                                onSelectDate={(dt) => {
                                                    setNewStartMonth(dt);
                                                    setShowModalCalendar(false);
                                                }}
                                                onClose={() => setShowModalCalendar(false)}
                                            />
                                        </div>
                                    )}
                                </div>

                                <div className="space-y-1.5">
                                    <label className="block text-xs font-semibold text-[var(--tp-ink-2)]">
                                        Contract Package ($)
                                    </label>
                                    <input 
                                        type="text" 
                                        value={newPackage}
                                        onChange={e => {
                                            const raw = e.target.value.replace(/[^\d]/g, '');
                                            if (!raw) {
                                                setNewPackage('');
                                            } else {
                                                const num = parseInt(raw, 10);
                                                setNewPackage(`$${num.toLocaleString('en-US')}`);
                                            }
                                        }}
                                        placeholder="$5,000"
                                        className="w-full p-2.5 border border-[var(--tp-rule-strong)] rounded-[4px] focus:ring-2 focus:ring-[var(--accent-color)] outline-none text-xs font-medium"
                                    />
                                </div>
                            </div>

                            {/* Modal Action Buttons */}
                            <div className="flex justify-end gap-3 pt-4 border-t border-[var(--tp-rule)]">
                                <button 
                                    type="button" 
                                    onClick={() => setShowAddModal(false)} 
                                    className="px-5 py-2.5 rounded-[3px] font-medium text-[var(--tp-muted)] hover:bg-[var(--tp-surface-hover)] transition-colors text-sm"
                                >
                                    Cancel
                                </button>
                                <button 
                                    type="submit" 
                                    className="px-6 py-2.5 rounded-[3px] font-medium text-[var(--tp-on-accent)] bg-[var(--accent-color)] hover:bg-[var(--tp-accent-strong)] transition-colors text-sm"
                                >
                                    Create Deal
                                </button>
                            </div>
                        </form>
                    </div>
                </div>,
                document.body
            )}
            {/* DELETE DEAL CONFIRMATION MODAL */}
            {deleteConfirmCollab && (
                <div className="fixed inset-0 bg-[rgba(15,21,36,0.4)] backdrop-blur-xs flex items-center justify-center z-50 p-4 animate-in fade-in duration-200">
                    <div className="bg-white rounded-3xl p-6 max-w-md w-full shadow-2xl border border-[var(--tp-rule)] space-y-4">
                        <div className="flex items-center gap-3 text-[var(--tp-warning)]">
                            <div className="p-3 bg-[var(--tp-warning-soft)] rounded-[4px]">
                                <Trash2 className="w-6 h-6" />
                            </div>
                            <h3 className="text-lg font-semibold text-[var(--tp-ink)]">Remove Deal Record</h3>
                        </div>
                        <p className="text-sm text-[var(--tp-muted)] leading-relaxed">
                            Are you sure you want to remove this deal record for <strong className="text-[var(--tp-ink)]">{deleteConfirmCollab.kols?.name || 'this influencer'}</strong>? This action cannot be undone.
                        </p>
                        <div className="flex justify-end gap-3 pt-2">
                            <button
                                onClick={() => setDeleteConfirmCollab(null)}
                                className="px-5 py-2.5 text-xs font-semibold text-[var(--tp-muted)] hover:bg-[var(--tp-surface-hover)] rounded-[4px] transition-colors"
                            >
                                Cancel
                            </button>
                            <button
                                onClick={() => handleDeleteCollaboration(deleteConfirmCollab.id)}
                                className="px-5 py-2.5 text-xs font-semibold text-white bg-[var(--tp-danger)] hover:brightness-90 rounded-[4px] transition-colors"
                            >
                                Yes, Remove Deal
                            </button>
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
};

export default InfluencerProgress;
