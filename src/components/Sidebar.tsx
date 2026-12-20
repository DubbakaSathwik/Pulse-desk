import React from 'react';
import {
  Sun,
  CalendarDays,
  MessageSquarePlus,
  CheckSquare,
  Inbox,
  Settings,
  Bell,
  LogOut,
  Download,
} from 'lucide-react';
import type { AccountFilter, AppPage, MailAccount } from '../types';
import { usePWAInstall } from '../hooks/usePWAInstall';

interface SidebarProps {
  activePage: AppPage;
  onSelectPage: (page: AppPage) => void;
  accountFilter: AccountFilter;
  onAccountFilterChange: (filter: AccountFilter) => void;
  accounts: MailAccount[];
  activeNotificationCount: number;
  cleanupCount: number;
  mode: 'demo' | 'live';
  ownerEmail: string;
  onSignOut: () => void;
  onOpenNotifications: () => void;
}

const NAV_ITEMS: Array<{ id: AppPage; label: string; shortLabel: string; icon: React.ComponentType<{ className?: string }> }> = [
  { id: 'briefing', label: 'Briefing', shortLabel: 'Home', icon: Sun },
  { id: 'inbox', label: 'Inbox & Cleanup', shortLabel: 'Inbox', icon: Inbox },
  { id: 'calendar', label: 'Calendar', shortLabel: 'Calendar', icon: CalendarDays },
  { id: 'capture', label: 'Event Capture', shortLabel: 'Capture', icon: MessageSquarePlus },
  { id: 'events', label: 'Event Plans', shortLabel: 'Events', icon: CheckSquare },
  { id: 'settings', label: 'Settings', shortLabel: 'Settings', icon: Settings },
];

export const Sidebar: React.FC<SidebarProps> = ({
  activePage,
  onSelectPage,
  accountFilter,
  onAccountFilterChange,
  accounts,
  activeNotificationCount,
  cleanupCount,
  mode,
  ownerEmail,
  onSignOut,
  onOpenNotifications,
}) => {
  const { isInstallable, isInstalled, install } = usePWAInstall();

  return (
    <>
      {/* Desktop Sidebar */}
      <aside className="hidden lg:flex lg:w-[256px] lg:shrink-0 lg:flex-col lg:border-r lg:border-slate-200 lg:bg-white">
        <div className="flex h-16 items-center gap-3 border-b border-slate-100 px-5">
          <img src="/icon.svg" alt="Pulse Desk" className="h-9 w-9 shrink-0 rounded-xl" />
          <div className="min-w-0">
            <span className="block truncate font-display text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap">
              Pulse Desk
            </span>
          </div>
        </div>

        {/* Account Scope Switcher */}
        <div className="border-b border-slate-100 px-4 py-4">
          <p className="mb-2 px-1 text-xs font-medium text-slate-500">Mailbox view</p>
          <div className="grid grid-cols-3 gap-1 rounded-xl bg-slate-100 p-1">
            {(['all', 'school', 'personal'] as AccountFilter[]).map((opt) => (
              <button
                key={opt}
                type="button"
                onClick={() => onAccountFilterChange(opt)}
                className={`rounded-lg py-1.5 text-xs font-medium capitalize transition-colors whitespace-nowrap ${
                  accountFilter === opt
                    ? 'bg-white text-[#166B87] shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {opt}
              </button>
            ))}
          </div>
          <div className="mt-3 space-y-1.5 px-1">
            {accounts.map((acc) => (
              <button
                key={acc.id}
                type="button"
                onClick={() => onAccountFilterChange(acc.label)}
                className={`flex w-full items-center justify-between rounded-lg px-2 py-1.5 text-left text-xs transition-colors ${
                  accountFilter === acc.label
                    ? 'bg-[#E6F7FB] text-[#166B87] font-medium'
                    : 'text-slate-600 hover:bg-slate-50'
                }`}
              >
                <span className="truncate">{acc.email}</span>
                <span className="ml-2 shrink-0 text-[11px] capitalize text-slate-500">
                  {acc.label}
                </span>
              </button>
            ))}
          </div>
        </div>

        {/* Navigation Links */}
        <nav className="flex-1 space-y-1 px-3 py-4" aria-label="Main navigation">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = activePage === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onSelectPage(item.id)}
                className={`flex min-h-[42px] w-full items-center justify-between rounded-xl px-3 py-2 text-sm font-medium transition-colors whitespace-nowrap ${
                  active
                    ? 'bg-[#E6F7FB] text-[#166B87]'
                    : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900'
                }`}
              >
                <span className="flex items-center gap-3">
                  <Icon className="h-[18px] w-[18px] shrink-0" />
                  <span>{item.label}</span>
                </span>
                {item.id === 'inbox' && cleanupCount > 0 && (
                  <span className="font-mono text-xs font-semibold tabular-nums text-[#166B87]">
                    {cleanupCount}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        {/* Bottom Quiet Actions */}
        <div className="border-t border-slate-100 p-4 space-y-2">
          <button
            type="button"
            onClick={onOpenNotifications}
            className="flex min-h-[40px] w-full items-center justify-between rounded-xl border border-slate-200 bg-[#FEF8DF] px-3 py-2 text-xs font-semibold text-slate-900 transition-colors hover:bg-[#FCE59A]"
          >
            <span className="flex items-center gap-2 whitespace-nowrap">
              <Bell className="h-4 w-4 text-[#166B87]" />
              Reminders &amp; Alerts
            </span>
            <span className="font-mono tabular-nums text-slate-900">
              {activeNotificationCount}
            </span>
          </button>
          {!isInstalled && isInstallable && (
            <button
              type="button"
              onClick={() => void install()}
              className="flex min-h-[38px] w-full items-center justify-center gap-2 rounded-xl bg-[#166B87] px-3 py-1.5 text-xs font-semibold text-white transition-colors hover:bg-[#12586F]"
            >
              <Download className="h-3.5 w-3.5 shrink-0" />
              Install Pulse Desk
            </button>
          )}
          <div className="flex items-center justify-between gap-2 px-1 pt-1">
            <div className="min-w-0">
              <p className="truncate text-[11px] font-medium text-slate-700" title={ownerEmail}>
                {ownerEmail}
              </p>
              <p className="text-[10px] text-slate-500">
                {mode === 'demo' ? 'Demo data · Owner locked' : 'Live sync · Owner locked'}
              </p>
            </div>
            <button
              type="button"
              onClick={onSignOut}
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-slate-200 text-slate-500 hover:bg-red-50 hover:text-red-700"
              title="Sign out"
              aria-label="Sign out"
            >
              <LogOut className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      </aside>

      {/* Mobile Compact Bottom Tab Bar (56px) */}
      <nav
        className="fixed bottom-0 left-0 right-0 z-40 grid h-14 grid-cols-5 items-center border-t border-slate-200 bg-white/95 backdrop-blur-md lg:hidden"
        aria-label="Mobile navigation"
      >
        {NAV_ITEMS.filter((i) => i.id !== 'settings').map((item) => {
          const Icon = item.icon;
          const active = activePage === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onSelectPage(item.id)}
              className={`flex min-h-[44px] min-w-0 flex-col items-center justify-center gap-0.5 px-1 text-[10px] font-medium transition-colors ${
                active ? 'text-[#166B87]' : 'text-slate-500'
              }`}
            >
              <Icon className={`h-[18px] w-[18px] shrink-0 ${active ? 'text-[#218DAE]' : ''}`} />
              <span className="max-w-full truncate whitespace-nowrap">{item.shortLabel}</span>
            </button>
          );
        })}
      </nav>
    </>
  );
};
