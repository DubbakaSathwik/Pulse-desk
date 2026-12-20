export type AccountLabel = 'school' | 'personal';

export type AccountFilter = 'all' | 'school' | 'personal';

export type EmailCategory =
  | 'important'
  | 'event'
  | 'offer'
  | 'promotion'
  | 'general'
  | 'spam';

export type EventSource =
  | 'google_calendar'
  | 'school_mail'
  | 'personal_mail'
  | 'whatsapp';

export type LifecycleStatus =
  | 'new'
  | 'read'
  | 'attending'
  | 'going'
  | 'doing'
  | 'completed'
  | 'skipped';

export type AppPage =
  | 'briefing'
  | 'calendar'
  | 'capture'
  | 'events'
  | 'inbox'
  | 'settings';

export interface MailAccount {
  id: string;
  email: string;
  label: AccountLabel;
  displayName: string;
  lastScanAt: string;
  lastWindow: 'morning' | 'evening' | 'manual';
  connected: boolean;
}

export interface EmailAiExtraction {
  summary: string;
  keyPoints: string[];
  actionItems: string[];
  datesMentioned: string[];
  links: Array<{ label: string; url: string }>;
  sentiment: string;
  cleanupRecommendation: string;
  poweredByAi: boolean;
}

export interface EmailNote {
  id: string;
  accountId: string;
  accountLabel: AccountLabel;
  sender: string;
  senderEmail: string;
  senderDomain: string;
  subject: string;
  snippet: string;
  fullBody?: string;
  receivedAt: string;
  category: EmailCategory;
  summary: string;
  riskFlag: string;
  isImportant: boolean;
  isClearedToDelete: boolean;
  status: 'active' | 'trashed' | 'rescued' | 'deleted';
  gmailUrl: string;
  aiExtraction?: EmailAiExtraction;
  aiAnalyzedAt?: string;
  isRead?: boolean;
  gmailSyncPending?: 'star' | 'unstar' | 'rescue_spam' | 'trash' | 'mark_read' | 'mark_unread' | null;
}

export interface EventLink {
  label: string;
  url: string;
  verified: boolean;
}

export interface ActionStep {
  id: string;
  text: string;
  done: boolean;
}

export interface DayPlanSlot {
  time: string;
  activity: string;
}

export interface ReminderSettings {
  morning5am: boolean;
  evening5pm: boolean;
  fiveDaysBefore: boolean;
  threeDaysBefore: boolean;
  daily: boolean;
}

export interface UnifiedEvent {
  id: string;
  source: EventSource;
  accountLabel?: AccountLabel;
  googleEventId?: string;
  sourceMessageId?: string;
  title: string;
  organizer?: string;
  startIso: string;
  endIso: string;
  allDay?: boolean;
  location: string;
  fee?: string;
  deadline?: string;
  eligibility?: string;
  summary: string;
  revisedDetails?: string;
  originalMessage?: string;
  links: EventLink[];
  dayPlan?: DayPlanSlot[];
  actionSteps: ActionStep[];
  lifecycleStatus: LifecycleStatus;
  reminders: ReminderSettings;
  syncedToGoogle: boolean;
  updatedAt: string;
}

export interface SenderRule {
  id: string;
  accountLabel: AccountLabel | 'all';
  senderDomain: string;
  action: 'always_important' | 'suggest_delete';
  updatedAt: string;
}

export interface CleanupLog {
  id: string;
  accountLabel: AccountLabel;
  executedAt: string;
  type: 'promotions_trash' | 'spam_clear' | 'spam_rescue' | 'calendar_sync';
  count: number;
  summaryText: string;
}

export interface DynamicNotification {
  id: string;
  eventId?: string;
  type:
    | 'morning_5am'
    | 'evening_5pm'
    | 'lead_5d'
    | 'lead_3d'
    | 'daily'
    | 'conflict'
    | 'status_prompt'
    | 'cleanup_ready';
  title: string;
  body: string;
  dueLabel: string;
  priority: 'high' | 'medium' | 'low';
  state: 'active' | 'snoozed' | 'dismissed' | 'done';
  targetPage?: AppPage;
}

export interface AppSettings {
  mode: 'demo' | 'live';
  gmailMorningTime: string;
  gmailEveningTime: string;
  eventMorningTime: string;
  eventEveningTime: string;
  lookbackHours: number;
  analyzeBatchSize?: number;
  autoGoogleCalendarReminders: boolean;
  browserNotificationsEnabled: boolean;
  defaultLead5Days: boolean;
  defaultLead3Days: boolean;
  defaultDailyReminder: boolean;
  lastBriefText: string;
  lastScanAt: string;
  googleCalendarLastSync: string;
}

export interface DeleteRecap {
  headline: string;
  groupedSummary: Array<{ group: string; count: number; note: string }>;
  warnings: string[];
  safeToDelete: boolean;
  poweredByAi: boolean;
}

export interface DiagnosticCheck {
  id: string;
  name: string;
  status: 'ok' | 'warn' | 'error' | 'idle' | 'checking';
  summary: string;
  detail: string;
  latencyMs?: number;
}

export interface AppState {
  accounts: MailAccount[];
  emails: EmailNote[];
  events: UnifiedEvent[];
  senderRules: SenderRule[];
  cleanupLogs: CleanupLog[];
  notificationOverrides: Record<string, 'snoozed' | 'dismissed' | 'done'>;
  settings: AppSettings;
}
