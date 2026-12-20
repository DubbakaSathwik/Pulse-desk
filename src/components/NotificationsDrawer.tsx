import React, { useEffect } from 'react';
import { createPortal } from 'react-dom';
import { X, Bell, Clock, AlertTriangle, Check, Calendar, Trash2 } from 'lucide-react';
import type { AppPage, DynamicNotification, LifecycleStatus } from '../types';

interface NotificationsDrawerProps {
  open: boolean;
  onClose: () => void;
  notifications: DynamicNotification[];
  onNotificationAction: (id: string, state: 'snoozed' | 'dismissed' | 'done') => void;
  onEventStatusChange: (eventId: string, status: LifecycleStatus) => void;
  onNavigate: (page: AppPage) => void;
  eventMorningTime: string;
  eventEveningTime: string;
}

export const NotificationsDrawer: React.FC<NotificationsDrawerProps> = ({
  open,
  onClose,
  notifications,
  onNotificationAction,
  onEventStatusChange,
  onNavigate,
  eventMorningTime,
  eventEveningTime,
}) => {
  useEffect(() => {
    if (!open) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', onKey);
    };
  }, [open, onClose]);

  if (!open) return null;

  const active = notifications.filter((n) => n.state === 'active');
  const resolved = notifications.filter((n) => n.state !== 'active');

  const getTypeLabel = (type: DynamicNotification['type']): string => {
    switch (type) {
      case 'morning_5am':
        return 'Morning Brief';
      case 'evening_5pm':
        return 'Evening Check-in';
      case 'lead_5d':
        return '5-Day Heads-Up';
      case 'lead_3d':
        return '3-Day Countdown';
      case 'conflict':
        return 'Time Conflict';
      case 'status_prompt':
        return 'Status Needed';
      case 'cleanup_ready':
        return 'Inbox Cleanup';
      default:
        return 'Reminder';
    }
  };

  return createPortal(
    <div
      className="animate-backdrop-in fixed inset-0 z-[70] flex justify-end bg-slate-950/35 backdrop-blur-[1px]"
      onClick={onClose}
    >
      <div
        className="animate-drawer-in flex h-full w-full max-w-md flex-col border-l border-slate-200 bg-white shadow-2xl"
        role="dialog"
        aria-modal="true"
        aria-label="Dynamic reminders and notifications"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between border-b border-slate-100 px-5 py-4">
          <div>
            <h2 className="text-lg font-semibold text-slate-900">Dynamic Reminders</h2>
            <p className="text-xs text-slate-500">
              Auto-tuned for {eventMorningTime} &amp; {eventEveningTime} · 5d / 3d / status changes
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="flex h-10 w-10 items-center justify-center rounded-xl text-slate-500 hover:bg-slate-100 hover:text-slate-900"
            aria-label="Close notifications"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-3">
          {active.length === 0 ? (
            <div className="rounded-2xl border border-slate-200 bg-slate-50 p-6 text-center">
              <Bell className="mx-auto h-6 w-6 text-slate-400" />
              <p className="mt-2 text-sm font-medium text-slate-700">All caught up</p>
              <p className="mt-1 text-xs text-slate-500">
                Completed and skipped events automatically mute future reminders.
              </p>
            </div>
          ) : (
            active.map((n) => (
              <div
                key={n.id}
                className={`rounded-2xl border p-4 transition-colors ${
                  n.type === 'conflict'
                    ? 'border-red-200 bg-red-50/50'
                    : n.type === 'morning_5am' || n.type === 'evening_5pm'
                      ? 'border-[#FFD758] bg-[#FEF8DF]/75'
                      : 'border-slate-200 bg-white'
                }`}
              >
                <div className="flex items-center justify-between gap-2 text-xs text-slate-500">
                  <span className="flex items-center gap-1.5 font-medium text-slate-700">
                    {n.type === 'conflict' ? (
                      <AlertTriangle className="h-3.5 w-3.5 text-red-700" />
                    ) : n.type === 'cleanup_ready' ? (
                      <Trash2 className="h-3.5 w-3.5 text-[#166B87]" />
                    ) : n.type === 'lead_3d' || n.type === 'lead_5d' ? (
                      <Calendar className="h-3.5 w-3.5 text-[#166B87]" />
                    ) : (
                      <Clock className="h-3.5 w-3.5 text-[#166B87]" />
                    )}
                    {getTypeLabel(n.type)}
                  </span>
                  <span className="font-mono tabular-nums">{n.dueLabel}</span>
                </div>

                <h3 className="mt-1.5 text-sm font-semibold text-slate-900">{n.title}</h3>
                <p className="mt-1 text-xs leading-relaxed text-slate-600">{n.body}</p>

                <div className="mt-3 flex flex-wrap items-center gap-2">
                  {n.eventId && (
                    <>
                      <button
                        type="button"
                        onClick={() => onEventStatusChange(n.eventId!, 'read')}
                        className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                      >
                        Mark Read
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          onEventStatusChange(n.eventId!, 'going');
                          onNotificationAction(n.id, 'done');
                        }}
                        className="rounded-lg bg-[#166B87] px-2.5 py-1.5 text-xs font-medium text-white hover:bg-[#12586F]"
                      >
                        I&apos;m Going
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          onEventStatusChange(n.eventId!, 'completed');
                          onNotificationAction(n.id, 'done');
                        }}
                        className="rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 py-1.5 text-xs font-medium text-emerald-800 hover:bg-emerald-100"
                      >
                        Done
                      </button>
                    </>
                  )}

                  {n.targetPage && (
                    <button
                      type="button"
                      onClick={() => {
                        onNavigate(n.targetPage!);
                        onClose();
                      }}
                      className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-[#166B87] hover:bg-[#E6F7FB]"
                    >
                      Open
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={() => onNotificationAction(n.id, 'snoozed')}
                    className="rounded-lg px-2 py-1.5 text-xs font-medium text-slate-500 hover:bg-slate-100 hover:text-slate-900"
                  >
                    Snooze
                  </button>
                  <button
                    type="button"
                    onClick={() => onNotificationAction(n.id, 'dismissed')}
                    className="rounded-lg px-2 py-1.5 text-xs font-medium text-slate-500 hover:bg-slate-100 hover:text-slate-900"
                    aria-label="Dismiss reminder"
                  >
                    <Check className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            ))
          )}

          {resolved.length > 0 && (
            <div className="pt-4">
              <p className="mb-2 text-xs font-medium text-slate-500">
                Snoozed / Dismissed ({resolved.length})
              </p>
              <div className="space-y-2">
                {resolved.map((n) => (
                  <div
                    key={n.id}
                    className="flex items-center justify-between rounded-xl border border-slate-100 bg-slate-50 px-3 py-2 text-xs text-slate-500"
                  >
                    <span className="truncate pr-2">{n.title}</span>
                    <span className="shrink-0 capitalize">{n.state}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>,
    document.body
  );
};
