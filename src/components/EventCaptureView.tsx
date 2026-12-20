import React, { useRef, useState } from 'react';
import {
  ImagePlus,
  Link2,
  Sparkles,
  ExternalLink,
  CalendarPlus,
  AlertTriangle,
  Check,
  X,
  CheckCircle2,
} from 'lucide-react';
import type { EventLink, DayPlanSlot, UnifiedEvent } from '../types';
import { SAMPLE_WHATSAPP_MESSAGES } from '../lib/demoData';
import { apiFetch } from '../lib/firebase';
import { ConfirmModal } from './ConfirmModal';

interface CapturedBrief {
  title: string;
  organizer?: string;
  startDate: string;
  startTime: string;
  endTime: string;
  location: string;
  fee?: string;
  deadline?: string;
  eligibility?: string;
  summary: string;
  revisedDetails: string;
  conflictNote: string;
  dayPlan: DayPlanSlot[];
  actionSteps: string[];
  links: EventLink[];
  researchUsedWeb?: boolean;
}

interface EventCaptureViewProps {
  existingEvents: UnifiedEvent[];
  onSaveEvent: (event: UnifiedEvent, syncGoogle: boolean) => void;
  defaultLead5Days: boolean;
  defaultLead3Days: boolean;
  defaultDailyReminder: boolean;
}

export const EventCaptureView: React.FC<EventCaptureViewProps> = ({
  existingEvents,
  onSaveEvent,
  defaultLead5Days,
  defaultLead3Days,
  defaultDailyReminder,
}) => {
  const [messageText, setMessageText] = useState('');
  const [extraLinks, setExtraLinks] = useState('');
  const [imagePreview, setImagePreview] = useState<string | null>(null);
  const [imageBase64, setImageBase64] = useState('');
  const [imageMimeType, setImageMimeType] = useState('image/jpeg');
  const [analyzing, setAnalyzing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [brief, setBrief] = useState<CapturedBrief | null>(null);
  const [savedSuccess, setSavedSuccess] = useState(false);
  const [googleConfirmOpen, setGoogleConfirmOpen] = useState(false);

  const [rem5am, setRem5am] = useState(defaultDailyReminder);
  const [rem5pm, setRem5pm] = useState(defaultDailyReminder);
  const [rem5d, setRem5d] = useState(defaultLead5Days);
  const [rem3d, setRem3d] = useState(defaultLead3Days);
  const [remDaily, setRemDaily] = useState(defaultDailyReminder);

  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const handleImagePick = (file: File | null) => {
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      setError('Please upload a PNG, JPG, or WebP screenshot/poster image.');
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      setError('Image is larger than 5 MB. Please select a smaller screenshot.');
      return;
    }
    setError(null);
    setImageMimeType(file.type);
    const reader = new FileReader();
    reader.onload = () => {
      const dataUrl = String(reader.result || '');
      setImagePreview(dataUrl);
      const commaIdx = dataUrl.indexOf(',');
      setImageBase64(commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : '');
    };
    reader.readAsDataURL(file);
  };

  const handleAnalyze = async () => {
    if (!messageText.trim() && !extraLinks.trim() && !imageBase64) {
      setError('Paste a WhatsApp event message, add a link, or upload a poster image first.');
      return;
    }
    setAnalyzing(true);
    setError(null);
    setSavedSuccess(false);

    try {
      const compactExisting = existingEvents
        .filter((e) => e.lifecycleStatus !== 'completed' && e.lifecycleStatus !== 'skipped')
        .map((e) => ({
          title: e.title,
          startIso: e.startIso,
          endIso: e.endIso,
          location: e.location,
        }));

      const res = await apiFetch('/api/capture-event', {
        method: 'POST',
        body: JSON.stringify({
          messageText,
          extraLinks,
          imageBase64,
          imageMimeType,
          existingEvents: compactExisting,
        }),
      });

      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Could not analyze event right now.');
      }
      setBrief(data as CapturedBrief);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Failed to reach the AI Event Analyzer. Check Settings > Diagnostics.'
      );
    } finally {
      setAnalyzing(false);
    }
  };

  const buildEventObject = (syncGoogle: boolean): UnifiedEvent => {
    const safeDate =
      brief?.startDate && /^\d{4}-\d{2}-\d{2}$/.test(brief.startDate)
        ? brief.startDate
        : (() => {
            const d = new Date();
            d.setDate(d.getDate() + 2);
            return d.toISOString().slice(0, 10);
          })();
    const startClock = brief?.startTime && /^\d{2}:\d{2}$/.test(brief.startTime) ? brief.startTime : '10:00';
    const endClock = brief?.endTime && /^\d{2}:\d{2}$/.test(brief.endTime) ? brief.endTime : '12:00';
    const startIso = new Date(`${safeDate}T${startClock}:00`).toISOString();
    const endIso = new Date(`${safeDate}T${endClock}:00`).toISOString();

    return {
      id: `wa-${Date.now()}`,
      source: 'whatsapp',
      title: brief?.title || 'Captured Event',
      organizer: brief?.organizer,
      startIso,
      endIso,
      location: brief?.location || 'Location TBD',
      fee: brief?.fee,
      deadline: brief?.deadline,
      eligibility: brief?.eligibility,
      summary: brief?.summary || 'Imported from WhatsApp event forward.',
      revisedDetails: brief?.revisedDetails,
      originalMessage: messageText,
      links: brief?.links || [],
      dayPlan: brief?.dayPlan || [],
      actionSteps: (brief?.actionSteps || []).map((t, i) => ({
        id: `cap-step-${Date.now()}-${i}`,
        text: t,
        done: false,
      })),
      lifecycleStatus: 'new',
      reminders: {
        morning5am: rem5am,
        evening5pm: rem5pm,
        fiveDaysBefore: rem5d,
        threeDaysBefore: rem3d,
        daily: remDaily,
      },
      syncedToGoogle: syncGoogle,
      googleEventId: syncGoogle ? `gcal-wa-${Date.now()}` : undefined,
      updatedAt: new Date().toISOString(),
    };
  };

  return (
    <div className="animate-page-in space-y-4 sm:space-y-5">
      <div className="min-w-0">
        <h1 className="text-xl font-bold tracking-tight text-slate-900 sm:text-2xl">
          AI Event Capture
        </h1>
        <p className="mt-0.5 text-xs leading-relaxed text-slate-600 sm:mt-1 sm:text-sm">
          Paste any WhatsApp event forward, drop a poster screenshot, and add links. AI reads the image, visits the links, builds clickable URLs, checks your calendar, and plans your day.
        </p>
      </div>

      {/* Quick Demo Samples */}
      <div className="flex flex-nowrap items-center gap-1.5 overflow-x-auto pb-0.5 sm:gap-2">
        <span className="shrink-0 whitespace-nowrap text-[11px] font-medium text-slate-500 sm:text-xs">
          Try samples:
        </span>
        {SAMPLE_WHATSAPP_MESSAGES.map((s) => (
          <button
            key={s.label}
            type="button"
            onClick={() => {
              setMessageText(s.text);
              setError(null);
              setSavedSuccess(false);
            }}
            className="shrink-0 whitespace-nowrap rounded-xl border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-medium text-[#166B87] transition-colors hover:bg-[#E6F7FB] sm:px-3 sm:py-1.5 sm:text-xs"
          >
            {s.label}
          </button>
        ))}
      </div>

      <div className="grid gap-4 sm:gap-6 lg:grid-cols-12">
        {/* Left: Input Form */}
        <section className="min-w-0 space-y-3.5 rounded-2xl border border-slate-200 bg-white p-4 sm:space-y-4 sm:p-5 lg:col-span-5">
          <div>
            <label htmlFor="wa-message" className="block text-xs font-semibold text-slate-700">
              WhatsApp message text
            </label>
            <textarea
              id="wa-message"
              value={messageText}
              onChange={(e) => setMessageText(e.target.value)}
              rows={7}
              placeholder="Paste the forwarded WhatsApp message here (dates, venue, links, registration info)..."
              className="mt-1.5 w-full rounded-xl border border-slate-200 bg-slate-50 p-3 text-sm text-slate-900 placeholder:text-slate-400 focus:border-[#218DAE] focus:bg-white focus:outline-none"
            />
          </div>

          <div>
            <label htmlFor="wa-links" className="flex items-center gap-1.5 text-xs font-semibold text-slate-700">
              <Link2 className="h-3.5 w-3.5 text-[#218DAE]" />
              Extra event links (optional)
            </label>
            <input
              id="wa-links"
              type="text"
              value={extraLinks}
              onChange={(e) => setExtraLinks(e.target.value)}
              placeholder="https://register.example.com https://schedule.example.com"
              className="mt-1.5 min-h-[42px] w-full rounded-xl border border-slate-200 bg-slate-50 px-3 text-sm text-slate-900 placeholder:text-slate-400 focus:border-[#218DAE] focus:bg-white focus:outline-none"
            />
          </div>

          {/* Image Upload */}
          <div>
            <span className="block text-xs font-semibold text-slate-700">
              Event poster or screenshot (optional)
            </span>
            <input
              ref={fileInputRef}
              type="file"
              accept="image/*"
              onChange={(e) => handleImagePick(e.target.files?.[0] || null)}
              className="hidden"
            />
            {imagePreview ? (
              <div className="relative mt-2 overflow-hidden rounded-xl border border-slate-200">
                <img
                  src={imagePreview}
                  alt="Uploaded event poster preview"
                  className="max-h-52 w-full object-contain bg-slate-50"
                />
                <button
                  type="button"
                  onClick={() => {
                    setImagePreview(null);
                    setImageBase64('');
                    if (fileInputRef.current) fileInputRef.current.value = '';
                  }}
                  className="absolute right-2 top-2 flex h-8 w-8 items-center justify-center rounded-lg bg-white/90 text-slate-700 shadow hover:bg-white"
                  aria-label="Remove image"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="mt-1.5 flex w-full flex-col items-center justify-center gap-1.5 rounded-xl border border-dashed border-slate-300 bg-slate-50 px-4 py-6 text-center transition-colors hover:border-[#218DAE] hover:bg-[#E6F7FB]/50"
              >
                <ImagePlus className="h-5 w-5 text-[#218DAE]" />
                <span className="text-xs font-medium text-slate-700">
                  Tap to upload poster / screenshot
                </span>
                <span className="text-[11px] text-slate-500">PNG, JPG, or WebP up to 5 MB</span>
              </button>
            )}
          </div>

          {error && (
            <div className="rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-800">
              {error}
            </div>
          )}

          <button
            type="button"
            onClick={handleAnalyze}
            disabled={analyzing}
            className="flex min-h-[46px] w-full items-center justify-center gap-2 rounded-xl bg-[#166B87] px-4 py-2.5 text-sm font-semibold text-white transition-colors hover:bg-[#12586F] disabled:opacity-60"
          >
            <Sparkles className={`h-4 w-4 ${analyzing ? 'animate-pulse' : ''}`} />
            {analyzing ? 'Reading image & researching links...' : 'Analyze Event & Links'}
          </button>
        </section>

        {/* Right: AI Revised Event Brief */}
        <section className="min-w-0 rounded-2xl border border-slate-200 bg-white p-4 sm:p-5 lg:col-span-7">
          {!brief && !analyzing && (
            <div className="flex h-full min-h-[340px] flex-col items-center justify-center text-center">
              <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-[#FEF8DF] text-[#166B87]">
                <Sparkles className="h-6 w-6" />
              </div>
              <h2 className="mt-4 text-base font-semibold text-slate-900">
                Ready to revise your next event
              </h2>
              <p className="mt-1 max-w-sm text-xs leading-relaxed text-slate-500">
                Paste a WhatsApp message (or click a sample above) and tap Analyze. Pulse Desk calls Gemini with URL lookup and web search to pull every detail and clickable link.
              </p>
            </div>
          )}

          {analyzing && (
            <div className="animate-fade-up space-y-4 py-4">
              <div className="h-1 w-full overflow-hidden rounded-full bg-[#E6F7FB]">
                <div className="animate-progress-bar h-full w-1/3 rounded-full bg-gradient-to-r from-[#218DAE] via-[#2BBBD7] to-[#FFD758]" />
              </div>
              <div className="shimmer-bar h-6 w-2/3 rounded-lg" />
              <div className="shimmer-bar h-4 w-1/2 rounded-lg" />
              <div className="shimmer-bar h-24 w-full rounded-xl" />
              <div className="shimmer-bar h-20 w-full rounded-xl" />
              <p className="text-xs font-medium text-[#166B87]">
                Extracting poster/message details, inspecting links, and checking your calendar...
              </p>
            </div>
          )}

          {brief && !analyzing && (
            <div className="animate-fade-up space-y-5">
              <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-100 pb-4">
                <div>
                  <p className="text-xs font-medium text-[#166B87]">
                    {brief.organizer || 'Event Brief'} ·{' '}
                    {brief.researchUsedWeb ? 'Web links researched' : 'Extracted from message'}
                  </p>
                  <h2 className="mt-1 text-xl font-bold text-slate-900">{brief.title}</h2>
                  <p className="mt-1 font-mono text-xs tabular-nums text-slate-600">
                    {brief.startDate || 'Date TBD'} · {brief.startTime} – {brief.endTime} ·{' '}
                    {brief.location}
                  </p>
                </div>
                {savedSuccess && (
                  <span className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-700">
                    <CheckCircle2 className="h-4 w-4" />
                    Saved to Calendar
                  </span>
                )}
              </div>

              {(brief.fee || brief.deadline || brief.eligibility) && (
                <div className="grid gap-2 rounded-xl bg-slate-50 p-3.5 text-xs sm:grid-cols-3">
                  {brief.fee && (
                    <div>
                      <p className="text-slate-500">Fee</p>
                      <p className="font-medium text-slate-900">{brief.fee}</p>
                    </div>
                  )}
                  {brief.deadline && (
                    <div>
                      <p className="text-slate-500">Deadline</p>
                      <p className="font-medium text-slate-900">{brief.deadline}</p>
                    </div>
                  )}
                  {brief.eligibility && (
                    <div>
                      <p className="text-slate-500">Eligibility</p>
                      <p className="font-medium text-slate-900">{brief.eligibility}</p>
                    </div>
                  )}
                </div>
              )}

              {brief.conflictNote && (
                <div className="flex items-start gap-2.5 rounded-xl border border-[#FFD758] bg-[#FEF8DF] px-4 py-3 text-xs text-slate-900">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-800" />
                  <p>{brief.conflictNote}</p>
                </div>
              )}

              <div>
                <h3 className="text-xs font-semibold text-slate-700">In-Detail Summary</h3>
                <p className="mt-1 text-sm leading-relaxed text-slate-700">{brief.summary}</p>
                {brief.revisedDetails && (
                  <p className="mt-2 text-xs leading-relaxed text-slate-600">
                    {brief.revisedDetails}
                  </p>
                )}
              </div>

              {/* Verified Clickable Links */}
              {brief.links.length > 0 && (
                <div>
                  <h3 className="mb-2 text-xs font-semibold text-slate-700">
                    Clickable Event Links ({brief.links.length})
                  </h3>
                  <div className="space-y-1.5">
                    {brief.links.map((l) => (
                      <a
                        key={l.url}
                        href={l.url}
                        target="_blank"
                        rel="noreferrer"
                        className="flex items-center justify-between rounded-xl border border-slate-200 bg-[#E6F7FB]/50 px-3.5 py-2.5 text-xs font-medium text-[#166B87] transition-colors hover:bg-[#E6F7FB]"
                      >
                        <span className="truncate">{l.label}</span>
                        <ExternalLink className="ml-2 h-3.5 w-3.5 shrink-0" />
                      </a>
                    ))}
                  </div>
                </div>
              )}

              {/* Day Plan Timeline */}
              {brief.dayPlan.length > 0 && (
                <div>
                  <h3 className="mb-2 text-xs font-semibold text-slate-700">Suggested Day Plan</h3>
                  <div className="divide-y divide-slate-100 rounded-xl border border-slate-200">
                    {brief.dayPlan.map((slot, idx) => (
                      <div key={idx} className="flex items-start gap-3 px-3.5 py-2.5 text-xs">
                        <span className="w-14 shrink-0 font-mono font-semibold tabular-nums text-[#166B87]">
                          {slot.time}
                        </span>
                        <span className="text-slate-700">{slot.activity}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Checklist Preview */}
              {brief.actionSteps.length > 0 && (
                <div>
                  <h3 className="mb-2 text-xs font-semibold text-slate-700">Preparation Checklist</h3>
                  <ul className="space-y-1.5 text-xs text-slate-700">
                    {brief.actionSteps.map((s, i) => (
                      <li key={i} className="flex items-center gap-2">
                        <Check className="h-3.5 w-3.5 shrink-0 text-[#218DAE]" />
                        <span>{s}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {/* Dynamic Reminder Cadence */}
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5">
                <p className="mb-2 text-xs font-semibold text-slate-700">
                  Attach Dynamic Reminders
                </p>
                <div className="flex flex-wrap gap-2 text-xs">
                  {[
                    { label: '5:00 AM Daily', val: rem5am, set: setRem5am },
                    { label: '5:00 PM Daily', val: rem5pm, set: setRem5pm },
                    { label: '5 Days Before', val: rem5d, set: setRem5d },
                    { label: '3 Days Before', val: rem3d, set: setRem3d },
                    { label: 'Countdown Active', val: remDaily, set: setRemDaily },
                  ].map((r) => (
                    <button
                      key={r.label}
                      type="button"
                      onClick={() => r.set(!r.val)}
                      className={`rounded-lg border px-2.5 py-1.5 font-medium transition-colors ${
                        r.val
                          ? 'border-[#218DAE] bg-[#E6F7FB] text-[#166B87]'
                          : 'border-slate-200 bg-white text-slate-500'
                      }`}
                    >
                      {r.label}
                    </button>
                  ))}
                </div>
              </div>

              {/* Save Actions */}
              <div className="flex flex-col gap-2 pt-1 sm:flex-row sm:items-center sm:gap-3">
                <button
                  type="button"
                  onClick={() => {
                    onSaveEvent(buildEventObject(false), false);
                    setSavedSuccess(true);
                  }}
                  className="flex min-h-[40px] w-full items-center justify-center gap-2 rounded-xl border border-[#218DAE] bg-white px-4 py-2 text-xs font-semibold text-[#166B87] hover:bg-[#E6F7FB] sm:min-h-[42px] sm:flex-1 sm:text-sm"
                >
                  Save to In-App Calendar
                </button>
                <button
                  type="button"
                  onClick={() => setGoogleConfirmOpen(true)}
                  className="flex min-h-[40px] w-full items-center justify-center gap-2 rounded-xl bg-[#166B87] px-4 py-2 text-xs font-semibold text-white hover:bg-[#12586F] sm:min-h-[42px] sm:flex-1 sm:text-sm"
                >
                  <CalendarPlus className="h-4 w-4 shrink-0" />
                  Save &amp; Add to Google Calendar
                </button>
              </div>
            </div>
          )}
        </section>
      </div>

      <ConfirmModal
        open={googleConfirmOpen}
        title="Save and add to Google Calendar?"
        description={
          brief
            ? `"${brief.title}" (${brief.startDate || 'upcoming date'} at ${brief.startTime}) will be saved in your In-App Calendar and pushed to Google Calendar with your selected 5 AM / 5 PM / 5d / 3d reminders.`
            : ''
        }
        confirmLabel="Confirm & Add Event"
        onCancel={() => setGoogleConfirmOpen(false)}
        onConfirm={() => {
          onSaveEvent(buildEventObject(true), true);
          setSavedSuccess(true);
          setGoogleConfirmOpen(false);
        }}
      />
    </div>
  );
};
