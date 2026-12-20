import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Search,
  Star,
  Trash2,
  ShieldCheck,
  RotateCcw,
  ExternalLink,
  AlertTriangle,
  Sparkles,
  SlidersHorizontal,
  X,
  Maximize2,
  Calendar,
  CheckCircle2,
  Link2,
  Check,
  MailOpen,
  Mail,
} from 'lucide-react';
import type {
  DeleteRecap,
  EmailAiExtraction,
  EmailCategory,
  EmailNote,
  SenderRule,
} from '../types';
import {
  buildLocalDeleteRecap,
  buildLocalEmailExtraction,
  formatDateShort,
  formatTimeShort,
} from '../lib/store';
import { apiFetch } from '../lib/firebase';
import { ConfirmModal } from './ConfirmModal';

interface InboxCleanupViewProps {
  emails: EmailNote[];
  senderRules: SenderRule[];
  onToggleImportant: (emailId: string) => void;
  onToggleClearDelete: (emailId: string) => void;
  onBulkQueuePromotions: () => void;
  onConfirmTrashEmails: (emailIds: string[], recapText: string) => void;
  onRescueSpam: (emailId: string) => void;
  onConfirmDiscardSpam: (emailIds: string[]) => void;
  onAddSenderRule: (domain: string, action: 'always_important' | 'suggest_delete') => void;
  analyzingRemaining: boolean;
  batchSize: number;
  lastBriefText: string;
  onAnalyzeRemaining: () => Promise<void>;
  onSaveEmailExtraction: (emailId: string, extraction: EmailAiExtraction) => void;
  onToggleRead: (emailId: string, nextRead: boolean) => void;
  onMarkAllRead: (emailIds: string[]) => void;
}

export const InboxCleanupView: React.FC<InboxCleanupViewProps> = ({
  emails,
  senderRules,
  onToggleImportant,
  onToggleClearDelete,
  onBulkQueuePromotions,
  onConfirmTrashEmails,
  onRescueSpam,
  onConfirmDiscardSpam,
  onAddSenderRule,
  analyzingRemaining,
  batchSize,
  lastBriefText,
  onAnalyzeRemaining,
  onSaveEmailExtraction,
  onToggleRead,
  onMarkAllRead,
}) => {
  const [section, setSection] = useState<'new' | 'inbox' | 'cleanup'>('new');
  const [categoryFilter, setCategoryFilter] = useState<'all' | Exclude<EmailCategory, 'spam'>>('all');
  const [query, setQuery] = useState('');
  const [filterPopoverOpen, setFilterPopoverOpen] = useState(false);

  const [readerEmailId, setReaderEmailId] = useState<string | null>(null);
  const [extractionMap, setExtractionMap] = useState<Record<string, EmailAiExtraction>>({});
  const [extractLoadingId, setExtractLoadingId] = useState<string | null>(null);
  const popupBackdropRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!readerEmailId) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    if (popupBackdropRef.current) {
      popupBackdropRef.current.scrollTop = 0;
    }
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setReaderEmailId(null);
    };
    window.addEventListener('keydown', handleKey);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', handleKey);
    };
  }, [readerEmailId]);

  const [trashModalOpen, setTrashModalOpen] = useState(false);
  const [recapLoading, setRecapLoading] = useState(false);
  const [deleteRecap, setDeleteRecap] = useState<DeleteRecap | null>(null);

  const [spamModalOpen, setSpamModalOpen] = useState(false);

  const activeEmails = emails.filter((m) => m.status === 'active');
  const nonSpamEmails = activeEmails.filter((m) => m.category !== 'spam');
  const spamEmails = activeEmails.filter((m) => m.category === 'spam');
  const newEmails = nonSpamEmails.filter((m) => !m.aiAnalyzedAt && !m.isRead);
  const inboxEmails = nonSpamEmails.filter((m) => Boolean(m.aiAnalyzedAt) || Boolean(m.isRead));
  const analyzedEmails = activeEmails.filter((m) => Boolean(m.aiAnalyzedAt));
  const queuedEmails = nonSpamEmails.filter((m) => m.isClearedToDelete);

  const filteredInbox = inboxEmails.filter((m) => {
    if (categoryFilter === 'important') {
      if (!m.isImportant && m.category !== 'important') return false;
    } else if (categoryFilter !== 'all' && m.category !== categoryFilter) {
      return false;
    }
    if (query.trim()) {
      const q = query.toLowerCase();
      return (
        m.subject.toLowerCase().includes(q) ||
        m.sender.toLowerCase().includes(q) ||
        m.summary.toLowerCase().includes(q) ||
        m.senderDomain.toLowerCase().includes(q)
      );
    }
    return true;
  });

  const remainingUnanalyzedCount = newEmails.length;

  const categoryCounts: Record<EmailCategory, number> = {
    important: 0,
    event: 0,
    offer: 0,
    promotion: 0,
    general: 0,
    spam: 0,
  };
  for (const m of analyzedEmails) {
    categoryCounts[m.category] = (categoryCounts[m.category] || 0) + 1;
  }

  const flaggedAnalyzedCount = analyzedEmails.filter(
    (m) => m.isImportant || m.category === 'important' || Boolean(m.riskFlag)
  ).length;
  const cleanupReadyCount = queuedEmails.length + spamEmails.length;

  const fallbackSummaryText = (() => {
    if (analyzedEmails.length === 0) {
      return newEmails.length > 0
        ? `${newEmails.length} new email(s) are waiting for AI analysis. Tap Analyze to categorize them, highlight important items, and move them into Inbox.`
        : 'Your inbox is empty right now. Sync Gmail to pull the latest messages.';
    }
    const typeParts = (
      [
        ['important', categoryCounts.important],
        ['event', categoryCounts.event],
        ['offer', categoryCounts.offer],
        ['promotion', categoryCounts.promotion],
        ['general', categoryCounts.general],
        ['spam', categoryCounts.spam],
      ] as const
    )
      .filter(([, count]) => count > 0)
      .map(([label, count]) => `${count} ${label}`);
    const typesPhrase = typeParts.length > 0 ? typeParts.join(', ') : 'no categorized mail yet';
    return `You have ${activeEmails.length} active email(s) (${analyzedEmails.length} analyzed): ${typesPhrase}. ${flaggedAnalyzedCount} flagged/important, ${cleanupReadyCount} ready for cleanup, and ${newEmails.length} new email(s) awaiting review.`;
  })();

  const displayedSummaryText = lastBriefText?.trim() || fallbackSummaryText;

  const readerEmail = emails.find((e) => e.id === readerEmailId) || null;
  const activeExtraction = readerEmail
    ? readerEmail.aiExtraction || extractionMap[readerEmail.id] || buildLocalEmailExtraction(readerEmail)
    : null;

  const runAiExtraction = async (mail: EmailNote) => {
    setExtractLoadingId(mail.id);
    try {
      const res = await apiFetch('/api/extract-email', {
        method: 'POST',
        body: JSON.stringify({
          sender: mail.sender,
          subject: mail.subject,
          category: mail.category,
          body: mail.fullBody || mail.snippet,
        }),
      });
      if (!res.ok) throw new Error('Unavailable');
      const data = (await res.json()) as EmailAiExtraction;
      setExtractionMap((prev) => ({ ...prev, [mail.id]: data }));
      onSaveEmailExtraction(mail.id, data);
    } catch {
      const fallback = buildLocalEmailExtraction(mail);
      setExtractionMap((prev) => ({
        ...prev,
        [mail.id]: fallback,
      }));
    } finally {
      setExtractLoadingId(null);
    }
  };

  const openEmailReader = (mail: EmailNote) => {
    setReaderEmailId(mail.id);
    // Never re-analyze an email that already has a persisted or cached AI extraction
    if (!mail.aiExtraction && !extractionMap[mail.id]) {
      void runAiExtraction(mail);
    }
  };

  const handleOpenDeleteSummary = async () => {
    if (queuedEmails.length === 0) return;
    setTrashModalOpen(true);
    setRecapLoading(true);
    setDeleteRecap(null);

    try {
      const res = await apiFetch('/api/summarize-delete', {
        method: 'POST',
        body: JSON.stringify({
          emails: queuedEmails.map((e) => ({
            sender: e.sender,
            subject: e.subject,
            category: e.category,
            riskFlag: e.riskFlag,
          })),
        }),
      });
      if (!res.ok) throw new Error('AI summary unavailable');
      const data = await res.json();
      setDeleteRecap({ ...data, poweredByAi: true });
    } catch {
      setDeleteRecap(buildLocalDeleteRecap(queuedEmails));
    } finally {
      setRecapLoading(false);
    }
  };

  const hasRule = (domain: string) => senderRules.find((r) => r.senderDomain === domain);

  return (
    <div className="animate-page-in space-y-4 sm:space-y-5">
      {/* Header & Section Toggle */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div className="min-w-0">
          <h1 className="text-lg font-bold tracking-tight text-slate-900 sm:text-2xl">
            Inbox &amp; Cleanup
          </h1>
          <p className="mt-0.5 text-xs text-slate-600 sm:text-sm">
            Tap any email to open full content with AI extraction below.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 sm:flex-nowrap">
          <div className="grid w-full shrink-0 grid-cols-3 items-center gap-1 rounded-xl bg-slate-100 p-1 sm:flex sm:w-auto">
            <button
              type="button"
              onClick={() => setSection('new')}
              className={`h-8 rounded-lg px-2.5 text-xs font-medium whitespace-nowrap transition-colors sm:px-3 ${
                section === 'new'
                  ? 'bg-white text-[#166B87] shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              New ({newEmails.length})
            </button>
            <button
              type="button"
              onClick={() => setSection('inbox')}
              className={`h-8 rounded-lg px-2.5 text-xs font-medium whitespace-nowrap transition-colors sm:px-3 ${
                section === 'inbox'
                  ? 'bg-white text-[#166B87] shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Inbox ({inboxEmails.length})
            </button>
            <button
              type="button"
              onClick={() => setSection('cleanup')}
              className={`h-8 rounded-lg px-2.5 text-xs font-medium whitespace-nowrap transition-colors sm:px-3 ${
                section === 'cleanup'
                  ? 'bg-white text-[#166B87] shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Cleanup ({cleanupReadyCount})
            </button>
          </div>
        </div>
      </div>

      {section === 'new' ? (
        <div className="space-y-3 sm:space-y-4">
          {/* Top AI Analyze & Live Summary Card */}
          <section className="rounded-2xl border border-[#2BBBD7]/50 bg-gradient-to-br from-[#E6F7FB]/80 via-white to-[#FEF8DF]/60 p-4 sm:p-5">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
              <div className="flex items-start gap-2.5">
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-white text-[#166B87] shadow-sm ring-1 ring-[#2BBBD7]/30">
                  <Sparkles className={`h-4 w-4 ${analyzingRemaining ? 'animate-spin' : ''}`} />
                </div>
                <div className="min-w-0">
                  <h2 className="text-sm font-bold text-slate-900 sm:text-base">
                    AI Analyze &amp; Summary
                  </h2>
                  <p className="mt-0.5 text-[11px] text-slate-600 sm:text-xs">
                    Overview across all {analyzedEmails.length} analyzed message(s) and{' '}
                    {newEmails.length} awaiting triage.
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2 sm:shrink-0 sm:flex-nowrap">
                {newEmails.length > 0 && (
                  <button
                    type="button"
                    onClick={() => onMarkAllRead(newEmails.map((m) => m.id))}
                    className="flex h-9 shrink-0 items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3 text-xs font-medium text-slate-700 whitespace-nowrap hover:bg-slate-50"
                  >
                    <MailOpen className="h-3.5 w-3.5 shrink-0" />
                    Mark all read
                  </button>
                )}

                <button
                  type="button"
                  disabled={analyzingRemaining || remainingUnanalyzedCount === 0}
                  onClick={() => void onAnalyzeRemaining()}
                  title={
                    remainingUnanalyzedCount === 0
                      ? 'Every new email has already been analyzed or read'
                      : `Processes ${batchSize} email(s) per request until all new mail is done`
                  }
                  className={`flex h-9 shrink-0 items-center gap-1.5 rounded-xl px-3.5 text-xs font-semibold whitespace-nowrap transition-colors ${
                    remainingUnanalyzedCount === 0
                      ? 'border border-emerald-200 bg-emerald-50 text-emerald-800'
                      : 'bg-[#166B87] text-white shadow-sm hover:bg-[#12586F] disabled:opacity-60'
                  }`}
                >
                  {remainingUnanalyzedCount === 0 ? (
                    <>
                      <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                      All Analyzed
                    </>
                  ) : (
                    <>
                      <Sparkles
                        className={`h-3.5 w-3.5 shrink-0 ${analyzingRemaining ? 'animate-spin' : ''}`}
                      />
                      {analyzingRemaining
                        ? `Analyzing (${remainingUnanalyzedCount} left)...`
                        : `Analyze (${remainingUnanalyzedCount}) · ${batchSize}/batch`}
                    </>
                  )}
                </button>
              </div>
            </div>

            {/* Key Counts Grid */}
            <div className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-5">
              <div className="rounded-xl border border-slate-200/80 bg-white/90 px-3 py-2">
                <p className="text-[11px] font-medium text-slate-500">Total Received</p>
                <p className="mt-0.5 font-mono text-base font-bold tabular-nums text-slate-900">
                  {activeEmails.length}
                </p>
              </div>
              <div className="rounded-xl border border-[#2BBBD7]/40 bg-white/90 px-3 py-2">
                <p className="text-[11px] font-medium text-[#166B87]">New Pending</p>
                <p className="mt-0.5 font-mono text-base font-bold tabular-nums text-[#166B87]">
                  {newEmails.length}
                </p>
              </div>
              <div className="rounded-xl border border-emerald-200/80 bg-white/90 px-3 py-2">
                <p className="text-[11px] font-medium text-emerald-700">AI Analyzed</p>
                <p className="mt-0.5 font-mono text-base font-bold tabular-nums text-emerald-800">
                  {analyzedEmails.length}
                </p>
              </div>
              <div className="rounded-xl border border-amber-200/80 bg-white/90 px-3 py-2">
                <p className="text-[11px] font-medium text-amber-800">Flagged / Important</p>
                <p className="mt-0.5 font-mono text-base font-bold tabular-nums text-amber-900">
                  {flaggedAnalyzedCount}
                </p>
              </div>
              <div className="col-span-2 rounded-xl border border-slate-200/80 bg-white/90 px-3 py-2 sm:col-span-1">
                <p className="text-[11px] font-medium text-slate-500">Cleanup Ready</p>
                <p className="mt-0.5 font-mono text-base font-bold tabular-nums text-slate-900">
                  {cleanupReadyCount}
                </p>
              </div>
            </div>

            {/* Category Breakdown */}
            <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1.5 border-t border-slate-200/70 pt-3 text-[11px] sm:text-xs">
              <span className="font-semibold text-slate-500">Analyzed types:</span>
              <span className="font-medium text-amber-900">
                Important <strong className="font-mono tabular-nums">{categoryCounts.important}</strong>
              </span>
              <span aria-hidden="true" className="text-slate-300">·</span>
              <span className="font-medium text-[#166B87]">
                Event <strong className="font-mono tabular-nums">{categoryCounts.event}</strong>
              </span>
              <span aria-hidden="true" className="text-slate-300">·</span>
              <span className="font-medium text-slate-700">
                Offer <strong className="font-mono tabular-nums">{categoryCounts.offer}</strong>
              </span>
              <span aria-hidden="true" className="text-slate-300">·</span>
              <span className="font-medium text-slate-700">
                Promotion <strong className="font-mono tabular-nums">{categoryCounts.promotion}</strong>
              </span>
              <span aria-hidden="true" className="text-slate-300">·</span>
              <span className="font-medium text-slate-700">
                General <strong className="font-mono tabular-nums">{categoryCounts.general}</strong>
              </span>
              <span aria-hidden="true" className="text-slate-300">·</span>
              <span className="font-medium text-red-700">
                Spam <strong className="font-mono tabular-nums">{categoryCounts.spam}</strong>
              </span>
            </div>

            {/* Plain-English AI Brief */}
            <div className="mt-3 rounded-xl border border-slate-200/80 bg-white/90 px-3.5 py-2.5 text-xs leading-relaxed text-slate-700">
              {displayedSummaryText}
            </div>
          </section>

          {/* New Unanalyzed Email List */}
          <div className="divide-y divide-slate-100 overflow-hidden rounded-2xl border border-slate-200 bg-white">
            {newEmails.length === 0 ? (
              <div className="px-6 py-12 text-center">
                <CheckCircle2 className="mx-auto h-7 w-7 text-emerald-700" />
                <p className="mt-2.5 text-sm font-semibold text-slate-900">
                  All new emails are caught up
                </p>
                <p className="mt-1 text-xs text-slate-500">
                  Unanalyzed and unread Gmail messages will appear here as they arrive.
                </p>
                <button
                  type="button"
                  onClick={() => setSection('inbox')}
                  className="mt-4 inline-flex h-9 items-center gap-1.5 rounded-xl border border-[#218DAE]/40 bg-[#E6F7FB] px-4 text-xs font-semibold text-[#166B87] hover:bg-[#d5f0f7]"
                >
                  View Inbox ({inboxEmails.length})
                </button>
              </div>
            ) : (
              newEmails.map((mail, idx) => (
                <div
                  key={mail.id}
                  style={{ animationDelay: `${Math.min(idx * 28, 220)}ms` }}
                  className="animate-fade-up transition-colors hover:bg-slate-50/70"
                >
                  <div className="flex flex-col gap-2.5 px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between sm:px-5">
                    <button
                      type="button"
                      onClick={() => openEmailReader(mail)}
                      className="min-w-0 flex-1 text-left"
                    >
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-slate-500 sm:text-xs">
                        <span className="h-2 w-2 shrink-0 rounded-full bg-[#218DAE]" aria-hidden="true" />
                        <span className="font-semibold text-slate-900">{mail.sender}</span>
                        <span aria-hidden="true">·</span>
                        <span className="capitalize">{mail.accountLabel}</span>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono tabular-nums">
                          {formatTimeShort(mail.receivedAt)}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span className="font-medium text-[#166B87]">Not analyzed</span>
                        {mail.riskFlag && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="font-medium text-amber-800">{mail.riskFlag}</span>
                          </>
                        )}
                      </div>
                      <p className="mt-0.5 text-sm font-semibold text-slate-900">{mail.subject}</p>
                      <p className="mt-0.5 line-clamp-1 text-xs text-slate-600">{mail.summary}</p>
                    </button>

                    <div className="flex shrink-0 flex-wrap items-center gap-1.5 sm:flex-nowrap">
                      <button
                        type="button"
                        onClick={() => onToggleRead(mail.id, true)}
                        className="flex h-8 items-center gap-1 rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 text-[11px] font-semibold text-emerald-800 whitespace-nowrap hover:bg-emerald-100"
                        title="Mark as read and move to Inbox"
                      >
                        <Check className="h-3.5 w-3.5" />
                        Mark as Read
                      </button>

                      <button
                        type="button"
                        onClick={() => onToggleImportant(mail.id)}
                        className={`flex h-8 items-center gap-1 rounded-lg border px-2.5 text-[11px] font-medium whitespace-nowrap ${
                          mail.isImportant
                            ? 'border-[#FFD758] bg-[#FEF8DF] text-slate-900'
                            : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
                        }`}
                      >
                        <Star
                          className={`h-3.5 w-3.5 ${
                            mail.isImportant ? 'fill-[#FFD758] text-amber-700' : ''
                          }`}
                        />
                        {mail.isImportant ? 'Starred' : 'Star'}
                      </button>

                      <button
                        type="button"
                        onClick={() => onToggleClearDelete(mail.id)}
                        className={`flex h-8 items-center gap-1 rounded-lg border px-2.5 text-[11px] font-medium whitespace-nowrap ${
                          mail.isClearedToDelete
                            ? 'border-red-200 bg-red-50 text-red-700'
                            : 'border-slate-200 bg-white text-slate-600 hover:border-red-200 hover:text-red-700'
                        }`}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        {mail.isClearedToDelete ? 'Keep' : 'Delete'}
                      </button>

                      <button
                        type="button"
                        onClick={() => openEmailReader(mail)}
                        className="flex h-8 w-8 items-center justify-center rounded-lg border border-slate-200 text-slate-500 hover:bg-[#E6F7FB] hover:text-[#166B87]"
                        aria-label="Open full email and AI extraction"
                        title="Read full email & AI extraction"
                      >
                        <Maximize2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      ) : section === 'inbox' ? (
        <div className="space-y-3">
          {/* Search + Mobile Filter Button / Desktop Single-Line Filter Tabs */}
          <div className="space-y-2 rounded-2xl border border-slate-200 bg-white p-3 lg:flex lg:items-center lg:justify-between lg:gap-3 lg:space-y-0">
            <div className="flex items-center gap-2 lg:flex-1 lg:max-w-sm">
              <div className="relative min-w-0 flex-1">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                <input
                  type="text"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Search sender, subject..."
                  className="h-9 w-full rounded-xl border border-slate-200 bg-slate-50 pl-8 pr-3 text-xs text-slate-900 placeholder:text-slate-400 focus:border-[#218DAE] focus:bg-white focus:outline-none"
                />
              </div>

              {/* Mobile Filter Button next to Search */}
              <button
                type="button"
                onClick={() => setFilterPopoverOpen((v) => !v)}
                className={`flex h-9 shrink-0 items-center gap-1.5 rounded-xl border px-3 text-xs font-medium whitespace-nowrap lg:hidden ${
                  filterPopoverOpen || categoryFilter !== 'all'
                    ? 'border-[#218DAE] bg-[#E6F7FB] text-[#166B87]'
                    : 'border-slate-200 bg-white text-slate-700'
                }`}
              >
                <SlidersHorizontal className="h-3.5 w-3.5" />
                <span>{categoryFilter === 'all' ? 'Filter' : categoryFilter}</span>
              </button>
            </div>

            {/* Mobile collapsible single-line scrollable filter strip */}
            {filterPopoverOpen && (
              <div className="animate-modal-in flex flex-nowrap items-center gap-1 overflow-x-auto rounded-xl bg-slate-100 p-1 lg:hidden">
                {(['all', 'important', 'event', 'offer', 'promotion', 'general'] as const).map(
                  (cat) => (
                    <button
                      key={cat}
                      type="button"
                      onClick={() => {
                        setCategoryFilter(cat);
                        setFilterPopoverOpen(false);
                      }}
                      className={`shrink-0 rounded-lg px-2.5 py-1.5 text-[11px] font-medium capitalize whitespace-nowrap ${
                        categoryFilter === cat
                          ? 'bg-white text-[#166B87] shadow-sm'
                          : 'text-slate-600'
                      }`}
                    >
                      {cat}
                    </button>
                  )
                )}
              </div>
            )}

            {/* Desktop single-line filter tabs */}
            <div className="hidden lg:flex lg:flex-nowrap lg:items-center lg:gap-1 lg:overflow-x-auto lg:rounded-xl lg:bg-slate-100 lg:p-1">
              {(['all', 'important', 'event', 'offer', 'promotion', 'general'] as const).map(
                (cat) => (
                  <button
                    key={cat}
                    type="button"
                    onClick={() => setCategoryFilter(cat)}
                    className={`shrink-0 rounded-lg px-3 py-1.5 text-xs font-medium capitalize whitespace-nowrap ${
                      categoryFilter === cat
                        ? 'bg-white text-[#166B87] shadow-sm'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {cat}
                  </button>
                )
              )}
            </div>
          </div>

          {/* Email List */}
          <div className="divide-y divide-slate-100 overflow-hidden rounded-2xl border border-slate-200 bg-white">
            {filteredInbox.length === 0 ? (
              <div className="px-6 py-12 text-center text-xs text-slate-500 sm:text-sm">
                No emails match your current filter.
              </div>
            ) : (
              filteredInbox.map((mail, idx) => (
                <div
                  key={mail.id}
                  style={{ animationDelay: `${Math.min(idx * 28, 220)}ms` }}
                  className="animate-fade-up transition-colors hover:bg-slate-50/70"
                >
                  <div className="flex flex-col gap-2.5 px-4 py-3.5 sm:flex-row sm:items-center sm:justify-between sm:px-5">
                    <button
                      type="button"
                      onClick={() => openEmailReader(mail)}
                      className="min-w-0 flex-1 text-left"
                    >
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-slate-500 sm:text-xs">
                        <span className="font-semibold text-slate-800">{mail.sender}</span>
                        <span aria-hidden="true">·</span>
                        <span className="capitalize">{mail.accountLabel}</span>
                        <span aria-hidden="true">·</span>
                        <span className="font-medium capitalize text-[#166B87]">
                          {mail.category}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span className="font-mono tabular-nums">
                          {formatTimeShort(mail.receivedAt)}
                        </span>
                        {mail.riskFlag && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="font-medium text-amber-800">{mail.riskFlag}</span>
                          </>
                        )}
                        {mail.aiAnalyzedAt && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="inline-flex items-center gap-0.5 font-medium text-emerald-700">
                              <CheckCircle2 className="h-3 w-3" />
                              Analyzed
                            </span>
                          </>
                        )}
                        {mail.isRead && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="inline-flex items-center gap-0.5 font-medium text-slate-600">
                              <MailOpen className="h-3 w-3" />
                              Read
                            </span>
                          </>
                        )}
                      </div>
                      <p className="mt-0.5 text-sm font-semibold text-slate-900">{mail.subject}</p>
                      <p className="mt-0.5 line-clamp-1 text-xs text-slate-600">{mail.summary}</p>
                    </button>

                    <div className="flex shrink-0 flex-wrap items-center gap-1.5 sm:flex-nowrap">
                      <button
                        type="button"
                        onClick={() => onToggleRead(mail.id, !mail.isRead)}
                        className="flex h-8 items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 text-[11px] font-medium text-slate-600 whitespace-nowrap hover:bg-slate-50"
                        title={
                          mail.isRead
                            ? 'Mark as unread (moves back to New if not analyzed)'
                            : 'Mark as read in Gmail'
                        }
                      >
                        {mail.isRead ? (
                          <>
                            <Mail className="h-3.5 w-3.5" />
                            Unread
                          </>
                        ) : (
                          <>
                            <Check className="h-3.5 w-3.5" />
                            Mark Read
                          </>
                        )}
                      </button>

                      <button
                        type="button"
                        onClick={() => onToggleImportant(mail.id)}
                        className={`flex h-8 items-center gap-1 rounded-lg border px-2.5 text-[11px] font-medium whitespace-nowrap ${
                          mail.isImportant
                            ? 'border-[#FFD758] bg-[#FEF8DF] text-slate-900'
                            : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
                        }`}
                      >
                        <Star
                          className={`h-3.5 w-3.5 ${
                            mail.isImportant ? 'fill-[#FFD758] text-amber-700' : ''
                          }`}
                        />
                        {mail.isImportant ? 'Starred' : 'Star'}
                      </button>

                      <button
                        type="button"
                        onClick={() => onToggleClearDelete(mail.id)}
                        className={`flex h-8 items-center gap-1 rounded-lg border px-2.5 text-[11px] font-medium whitespace-nowrap ${
                          mail.isClearedToDelete
                            ? 'border-red-200 bg-red-50 text-red-700'
                            : 'border-slate-200 bg-white text-slate-600 hover:border-red-200 hover:text-red-700'
                        }`}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        {mail.isClearedToDelete ? 'Keep' : 'Delete'}
                      </button>

                      <button
                        type="button"
                        onClick={() => openEmailReader(mail)}
                        className="flex h-8 w-8 items-center justify-center rounded-lg border border-slate-200 text-slate-500 hover:bg-[#E6F7FB] hover:text-[#166B87]"
                        aria-label="Open full email and AI extraction"
                        title="Read full email & AI extraction"
                      >
                        <Maximize2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      ) : (
        <div className="grid gap-4 sm:gap-6 lg:grid-cols-2">
          {/* Queued Promotions & Offers */}
          <section className="flex min-w-0 flex-col rounded-2xl border border-slate-200 bg-white">
            <div className="flex items-center justify-between gap-2 border-b border-slate-100 p-4 sm:p-5">
              <div className="min-w-0">
                <h2 className="text-sm font-semibold text-slate-900 sm:text-base">
                  Queued Promotions ({queuedEmails.length})
                </h2>
                <p className="text-[11px] text-slate-500 sm:text-xs">
                  Moves approved emails to Gmail Trash
                </p>
              </div>
              <button
                type="button"
                onClick={onBulkQueuePromotions}
                className="h-8 shrink-0 rounded-xl border border-slate-200 bg-white px-2.5 text-[11px] font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
              >
                Queue All
              </button>
            </div>

            <div className="flex-1 divide-y divide-slate-100">
              {queuedEmails.length === 0 ? (
                <div className="px-5 py-10 text-center">
                  <ShieldCheck className="mx-auto h-6 w-6 text-emerald-700" />
                  <p className="mt-2 text-sm font-medium text-slate-700">No promotions queued</p>
                </div>
              ) : (
                queuedEmails.map((m) => (
                  <div key={m.id} className="flex items-start justify-between gap-3 px-4 py-3">
                    <button
                      type="button"
                      onClick={() => openEmailReader(m)}
                      className="min-w-0 flex-1 text-left"
                    >
                      <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-slate-500">
                        <span className="font-medium text-slate-800">{m.sender}</span>
                        <span aria-hidden="true">·</span>
                        <span className="capitalize">{m.category}</span>
                      </div>
                      <p className="mt-0.5 truncate text-xs font-semibold text-slate-900 sm:text-sm">
                        {m.subject}
                      </p>
                      {m.riskFlag && (
                        <p className="mt-0.5 inline-flex items-center gap-1 text-[11px] font-medium text-amber-800">
                          <AlertTriangle className="h-3 w-3" />
                          {m.riskFlag}
                        </p>
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={() => onToggleClearDelete(m.id)}
                      className="shrink-0 rounded-lg border border-slate-200 px-2.5 py-1 text-[11px] font-medium text-slate-700 hover:bg-slate-50"
                    >
                      Keep
                    </button>
                  </div>
                ))
              )}
            </div>

            {queuedEmails.length > 0 && (
              <div className="border-t border-slate-100 p-3.5">
                <button
                  type="button"
                  onClick={handleOpenDeleteSummary}
                  className="flex h-10 w-full items-center justify-center gap-2 rounded-xl bg-red-700 px-4 text-xs font-semibold text-white hover:bg-red-800 sm:text-sm"
                >
                  <Sparkles className="h-4 w-4" />
                  Review Summary &amp; Delete ({queuedEmails.length})
                </button>
              </div>
            )}
          </section>

          {/* Spam Folder Sweeper */}
          <section className="flex min-w-0 flex-col rounded-2xl border border-slate-200 bg-white">
            <div className="border-b border-slate-100 p-4 sm:p-5">
              <h2 className="text-sm font-semibold text-slate-900 sm:text-base">
                Spam Review ({spamEmails.length})
              </h2>
              <p className="text-[11px] text-slate-500 sm:text-xs">
                Rescue false positives before discarding
              </p>
            </div>

            <div className="flex-1 divide-y divide-slate-100">
              {spamEmails.length === 0 ? (
                <div className="px-5 py-10 text-center">
                  <ShieldCheck className="mx-auto h-6 w-6 text-emerald-700" />
                  <p className="mt-2 text-sm font-medium text-slate-700">Spam is clean</p>
                </div>
              ) : (
                spamEmails.map((m) => (
                  <div key={m.id} className="flex items-start justify-between gap-3 px-4 py-3">
                    <button
                      type="button"
                      onClick={() => openEmailReader(m)}
                      className="min-w-0 flex-1 text-left"
                    >
                      <p className="text-[11px] font-medium text-slate-700">{m.sender}</p>
                      <p className="mt-0.5 truncate text-xs font-semibold text-slate-900 sm:text-sm">
                        {m.subject}
                      </p>
                      {m.riskFlag && (
                        <p className="mt-0.5 text-[11px] font-medium text-amber-800">
                          {m.riskFlag}
                        </p>
                      )}
                    </button>
                    <button
                      type="button"
                      onClick={() => onRescueSpam(m.id)}
                      className="flex shrink-0 items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 text-[11px] font-medium text-[#166B87] hover:bg-[#E6F7FB] whitespace-nowrap"
                    >
                      <RotateCcw className="h-3 w-3" />
                      Not Spam
                    </button>
                  </div>
                ))
              )}
            </div>

            {spamEmails.length > 0 && (
              <div className="border-t border-slate-100 p-3.5">
                <button
                  type="button"
                  onClick={() => setSpamModalOpen(true)}
                  className="flex h-10 w-full items-center justify-center gap-2 rounded-xl border border-red-200 bg-red-50 px-4 text-xs font-semibold text-red-800 hover:bg-red-100 sm:text-sm"
                >
                  <Trash2 className="h-4 w-4" />
                  Discard All Spam ({spamEmails.length})
                </button>
              </div>
            )}
          </section>
        </div>
      )}

      {/* Dynamic-Height Email Overview Pop-up + AI Extraction + Immediate Action Buttons */}
      {readerEmail &&
        createPortal(
          <div
            ref={popupBackdropRef}
            className="animate-backdrop-in fixed inset-0 z-[70] overflow-y-auto overscroll-contain bg-slate-950/45 backdrop-blur-[2px]"
            onClick={() => setReaderEmailId(null)}
          >
            <div className="flex min-h-full items-start justify-center p-3 py-5 sm:items-center sm:p-6">
              <div
                key={readerEmail.id}
                className="animate-popup-in relative my-auto w-full max-w-2xl overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl"
                role="dialog"
                aria-modal="true"
                aria-label="Full email viewer and AI extraction"
                onClick={(e) => e.stopPropagation()}
              >
            {/* Reader Header */}
            <div className="flex items-start justify-between gap-3 border-b border-slate-100 px-4 py-3.5 sm:px-5 sm:py-4">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-x-2 text-[11px] font-medium text-[#166B87]">
                  <span className="capitalize">{readerEmail.accountLabel} Gmail</span>
                  <span aria-hidden="true">·</span>
                  <span className="capitalize">{readerEmail.category}</span>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono tabular-nums text-slate-500">
                    {formatDateShort(readerEmail.receivedAt)} ·{' '}
                    {formatTimeShort(readerEmail.receivedAt)}
                  </span>
                </div>
                <h2 className="mt-1 text-base font-bold text-slate-900 sm:text-lg">
                  {readerEmail.subject}
                </h2>
                <p className="mt-0.5 text-xs text-slate-600">
                  From <span className="font-medium text-slate-900">{readerEmail.sender}</span>{' '}
                  &lt;{readerEmail.senderEmail}&gt;
                </p>
              </div>

              <button
                type="button"
                onClick={() => setReaderEmailId(null)}
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 hover:text-slate-900"
                aria-label="Close email reader"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {/* Dynamic Body: Full Email Overview -> AI Extraction -> Action Buttons immediately below */}
            <div className="space-y-4 px-4 py-4 sm:space-y-5 sm:px-5 sm:py-5">
              {/* Complete Email Content */}
              <article className="space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-semibold text-slate-400">
                    Full email content
                  </span>
                  <a
                    href={readerEmail.gmailUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#166B87] hover:underline"
                  >
                    Open in Gmail
                    <ExternalLink className="h-3 w-3" />
                  </a>
                </div>
                <div className="whitespace-pre-line rounded-2xl border border-slate-200 bg-slate-50/60 p-4 text-sm leading-relaxed text-slate-800">
                  {readerEmail.fullBody || readerEmail.snippet}
                </div>

                {/* Sender rule quick controls */}
                <div className="flex flex-wrap items-center gap-2 text-[11px]">
                  {hasRule(readerEmail.senderDomain) ? (
                    <span className="font-medium text-[#166B87]">
                      Rule active: @{readerEmail.senderDomain} (
                      {hasRule(readerEmail.senderDomain)?.action === 'always_important'
                        ? 'Always Important'
                        : 'Suggest Cleanup'}
                      )
                    </span>
                  ) : (
                    <>
                      <button
                        type="button"
                        onClick={() =>
                          onAddSenderRule(readerEmail.senderDomain, 'always_important')
                        }
                        className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 font-medium text-emerald-800 hover:bg-emerald-50"
                      >
                        Always keep @{readerEmail.senderDomain}
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          onAddSenderRule(readerEmail.senderDomain, 'suggest_delete')
                        }
                        className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 font-medium text-red-700 hover:bg-red-50"
                      >
                        Auto-suggest delete
                      </button>
                    </>
                  )}
                </div>
              </article>

              {/* Bottom Part: AI Extraction Panel */}
              <section className="rounded-2xl border border-[#2BBBD7]/50 bg-gradient-to-br from-[#E6F7FB]/80 via-white to-[#FEF8DF]/70 p-4 sm:p-5">
                <div className="flex items-center justify-between gap-2 border-b border-slate-200/70 pb-3">
                  <div className="flex items-center gap-2">
                    <Sparkles className="h-4 w-4 text-[#166B87]" />
                    <div>
                      <h3 className="text-sm font-bold text-slate-900">AI Extraction</h3>
                      <p className="text-[11px] text-slate-500">
                        {extractLoadingId === readerEmail.id
                          ? 'Analyzing full message with Gemini...'
                          : activeExtraction?.poweredByAi
                            ? 'Extracted with Gemini AI'
                            : 'Instant structured extraction'}
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => void runAiExtraction(readerEmail)}
                    disabled={extractLoadingId === readerEmail.id}
                    className="flex h-8 shrink-0 items-center gap-1.5 rounded-lg border border-[#218DAE]/40 bg-white px-2.5 text-[11px] font-semibold text-[#166B87] hover:bg-[#E6F7FB] disabled:opacity-60 whitespace-nowrap"
                  >
                    <Sparkles
                      className={`h-3 w-3 ${
                        extractLoadingId === readerEmail.id ? 'animate-spin' : ''
                      }`}
                    />
                    {extractLoadingId === readerEmail.id ? 'Extracting' : 'Re-extract'}
                  </button>
                </div>

                {extractLoadingId === readerEmail.id ? (
                  <div className="mt-4 space-y-2.5">
                    <div className="shimmer-bar h-4 w-3/4 rounded-md" />
                    <div className="shimmer-bar h-3 w-full rounded-md" />
                    <div className="shimmer-bar h-3 w-5/6 rounded-md" />
                    <div className="shimmer-bar h-12 w-full rounded-xl" />
                  </div>
                ) : (
                  activeExtraction && (
                    <div className="mt-4 space-y-4 text-xs">
                      <div>
                        <p className="font-semibold text-slate-700">Summary</p>
                        <p className="mt-1 leading-relaxed text-slate-800">
                          {activeExtraction.summary}
                        </p>
                      </div>

                      {activeExtraction.keyPoints.length > 0 && (
                        <div>
                          <p className="font-semibold text-slate-700">Key Points</p>
                          <ul className="mt-1 space-y-1 text-slate-700">
                            {activeExtraction.keyPoints.map((kp, i) => (
                              <li key={i} className="flex items-start gap-2">
                                <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#218DAE]" />
                                <span>{kp}</span>
                              </li>
                            ))}
                          </ul>
                        </div>
                      )}

                      {activeExtraction.actionItems.length > 0 && (
                        <div>
                          <p className="font-semibold text-slate-700">Action Items</p>
                          <ul className="mt-1 space-y-1 text-slate-700">
                            {activeExtraction.actionItems.map((act, i) => (
                              <li key={i} className="rounded-lg bg-white/80 px-2.5 py-1.5 font-medium text-slate-800">
                                {act}
                              </li>
                            ))}
                          </ul>
                        </div>
                      )}

                      {activeExtraction.datesMentioned.length > 0 && (
                        <div>
                          <p className="font-semibold text-slate-700">Dates &amp; Times Found</p>
                          <p className="mt-1 inline-flex flex-wrap items-center gap-x-2 gap-y-1 font-mono text-[11px] text-[#166B87]">
                            <Calendar className="h-3.5 w-3.5 shrink-0" />
                            {activeExtraction.datesMentioned.join(' · ')}
                          </p>
                        </div>
                      )}

                      {activeExtraction.links.length > 0 && (
                        <div>
                          <p className="mb-1.5 font-semibold text-slate-700">Links Found</p>
                          <div className="space-y-1.5">
                            {activeExtraction.links.map((lnk) => (
                              <a
                                key={lnk.url}
                                href={lnk.url}
                                target="_blank"
                                rel="noreferrer"
                                className="flex items-center justify-between rounded-xl border border-slate-200 bg-white px-3 py-2 font-medium text-[#166B87] hover:bg-[#E6F7FB]"
                              >
                                <span className="inline-flex min-w-0 items-center gap-1.5">
                                  <Link2 className="h-3.5 w-3.5 shrink-0" />
                                  <span className="truncate">{lnk.label}</span>
                                </span>
                                <ExternalLink className="ml-2 h-3.5 w-3.5 shrink-0" />
                              </a>
                            ))}
                          </div>
                        </div>
                      )}

                      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#FFD758] bg-[#FEF8DF] px-3.5 py-2.5 text-slate-900">
                        <span>
                          <strong>Recommendation:</strong> {activeExtraction.cleanupRecommendation}
                        </span>
                        <span className="text-[11px] font-medium text-slate-600">
                          Tone: {activeExtraction.sentiment}
                        </span>
                      </div>
                    </div>
                  )
                )}
              </section>

              {/* Action Buttons immediately after AI Extraction */}
              <div className="flex flex-wrap items-center gap-2 pt-1 sm:flex-nowrap">
                <button
                  type="button"
                  onClick={() => onToggleRead(readerEmail.id, !readerEmail.isRead)}
                  className={`flex h-9 flex-1 items-center justify-center gap-1.5 rounded-xl border px-3 text-xs font-semibold whitespace-nowrap ${
                    readerEmail.isRead
                      ? 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                      : 'border-emerald-200 bg-emerald-50 text-emerald-800 hover:bg-emerald-100'
                  }`}
                >
                  {readerEmail.isRead ? (
                    <>
                      <Mail className="h-3.5 w-3.5" />
                      Mark Unread
                    </>
                  ) : (
                    <>
                      <Check className="h-3.5 w-3.5" />
                      Mark as Read
                    </>
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => onToggleImportant(readerEmail.id)}
                  className={`flex h-9 flex-1 items-center justify-center gap-1.5 rounded-xl border px-3 text-xs font-semibold whitespace-nowrap ${
                    readerEmail.isImportant
                      ? 'border-[#FFD758] bg-[#FEF8DF] text-slate-900'
                      : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                  }`}
                >
                  <Star
                    className={`h-3.5 w-3.5 ${
                      readerEmail.isImportant ? 'fill-[#FFD758] text-amber-700' : ''
                    }`}
                  />
                  {readerEmail.isImportant ? 'Important' : 'Mark Important'}
                </button>
                <button
                  type="button"
                  onClick={() => onToggleClearDelete(readerEmail.id)}
                  className={`flex h-9 flex-1 items-center justify-center gap-1.5 rounded-xl px-3 text-xs font-semibold whitespace-nowrap ${
                    readerEmail.isClearedToDelete
                      ? 'border border-slate-200 bg-white text-slate-800 hover:bg-slate-50'
                      : 'bg-red-700 text-white hover:bg-red-800'
                  }`}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  {readerEmail.isClearedToDelete ? 'Keep Email' : 'Queue Delete'}
                </button>
              </div>
                </div>
              </div>
            </div>
          </div>,
          document.body
        )}

      {/* Mandatory Confirmation Modal: Promotions Delete Summary */}
      <ConfirmModal
        open={trashModalOpen}
        title={`Move ${queuedEmails.length} email(s) to Trash?`}
        description={
          recapLoading
            ? 'Generating a grouped summary of every email queued for deletion...'
            : deleteRecap?.headline || 'Review the summary below before confirming.'
        }
        warning={
          deleteRecap && deleteRecap.warnings.length > 0
            ? `Heads up: ${deleteRecap.warnings.join(' · ')}`
            : undefined
        }
        confirmLabel={`Move ${queuedEmails.length} to Trash`}
        variant="danger"
        loading={recapLoading}
        onCancel={() => setTrashModalOpen(false)}
        onConfirm={() => {
          onConfirmTrashEmails(
            queuedEmails.map((m) => m.id),
            deleteRecap?.headline || `Moved ${queuedEmails.length} promotions to Trash.`
          );
          setTrashModalOpen(false);
        }}
        details={
          deleteRecap && (
            <div className="space-y-3">
              <div className="divide-y divide-slate-100 rounded-xl border border-slate-200 bg-slate-50">
                {deleteRecap.groupedSummary.map((g) => (
                  <div
                    key={g.group}
                    className="flex items-start justify-between gap-3 px-3.5 py-2.5 text-xs"
                  >
                    <div>
                      <p className="font-semibold text-slate-900">{g.group}</p>
                      <p className="text-slate-600">{g.note}</p>
                    </div>
                    <span className="shrink-0 font-mono font-semibold tabular-nums text-slate-700">
                      {g.count}
                    </span>
                  </div>
                ))}
              </div>
              <p className="text-xs text-slate-500">
                {deleteRecap.poweredByAi
                  ? 'Summary generated with Gemini AI.'
                  : 'Summary grouped locally.'}{' '}
                In Live Gmail Mode, emails go to Trash (recoverable for 30 days).
              </p>
            </div>
          )
        }
      />

      {/* Mandatory Confirmation Modal: Spam Discard */}
      <ConfirmModal
        open={spamModalOpen}
        title={`Discard ${spamEmails.length} spam message(s)?`}
        description="These messages will be removed from your Spam folder. Make sure you rescued any legitimate emails first."
        warning={
          spamEmails.some((m) => m.riskFlag.toLowerCase().includes('false positive'))
            ? 'One or more messages in Spam look like they may be legitimate. Check before discarding.'
            : undefined
        }
        confirmLabel={`Discard ${spamEmails.length} Spam`}
        variant="danger"
        onCancel={() => setSpamModalOpen(false)}
        onConfirm={() => {
          onConfirmDiscardSpam(spamEmails.map((m) => m.id));
          setSpamModalOpen(false);
        }}
        details={
          <div className="max-h-48 divide-y divide-slate-100 overflow-y-auto rounded-xl border border-slate-200 bg-slate-50">
            {spamEmails.map((m) => (
              <div key={m.id} className="px-3.5 py-2 text-xs">
                <p className="font-semibold text-slate-900">{m.sender}</p>
                <p className="text-slate-600">{m.subject}</p>
              </div>
            ))}
          </div>
        }
      />
    </div>
  );
};
