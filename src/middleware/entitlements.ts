import { BillingInterval, SubscriptionTier } from '@prisma/client';
import { env } from '../config/env';

export type RecordingRetentionTier =
  | 'RETENTION_1_DAY'
  | 'RETENTION_3_DAYS'
  | 'RETENTION_7_DAYS'
  | 'RETENTION_15_DAYS'
  | 'RETENTION_30_DAYS';

export interface RetentionOptionDef {
  key: RecordingRetentionTier;
  code: string;
  label: string;
  retentionDays: number;
  retentionHours: number;
  monthlyBaseAmount: number;
}

export interface DurationOptionDef {
  interval: BillingInterval;
  code: string;
  label: string;
  durationDays: number;
  monthEquivalent: number;
  discountPercent: number;
}

export interface CalculatedSubscriptionPlan {
  planId: string;
  googlePlayProductId: string | null;
  tier: SubscriptionTier;
  name: string;
  duration: BillingInterval | 'FREE';
  durationLabel: string;
  durationDays: number;
  retentionKey: RecordingRetentionTier;
  retentionLabel: string;
  retentionDays: number;
  audioRetentionHours: number;
  currency: string;
  amount: number;
  baseUndiscountedAmount: number;
  discountPercent: number;
  savingsAmount: number;
  perDayAmount: number;
  dailyAskAiLimit: number;
  searchHistoryDays: number;
  advancedInsights: boolean;
  advancedExport: boolean;
  features: string[];
}

export function getPaidRetentionOptions(): RetentionOptionDef[] {
  return [
    {
      key: 'RETENTION_3_DAYS',
      code: '3d',
      label: '3 Days Recording',
      retentionDays: 3,
      retentionHours: 72,
      monthlyBaseAmount: env.RETENTION_3D_MONTHLY_PRICE,
    },
    {
      key: 'RETENTION_7_DAYS',
      code: '7d',
      label: '7 Days Recording',
      retentionDays: 7,
      retentionHours: 168,
      monthlyBaseAmount: env.RETENTION_7D_MONTHLY_PRICE,
    },
    {
      key: 'RETENTION_15_DAYS',
      code: '15d',
      label: '15 Days Recording',
      retentionDays: 15,
      retentionHours: 360,
      monthlyBaseAmount: env.RETENTION_15D_MONTHLY_PRICE,
    },
    {
      key: 'RETENTION_30_DAYS',
      code: '30d',
      label: '1 Month Recording',
      retentionDays: 30,
      retentionHours: 720,
      monthlyBaseAmount: env.RETENTION_30D_MONTHLY_PRICE,
    },
  ];
}

export function getDurationOptions(): DurationOptionDef[] {
  return [
    { interval: BillingInterval.WEEKLY, code: '1w', label: '1 Week', durationDays: 7, monthEquivalent: 7 / 30, discountPercent: 0 },
    { interval: BillingInterval.MONTHLY, code: '1m', label: '1 Month', durationDays: 30, monthEquivalent: 1.0, discountPercent: 10 },
    { interval: BillingInterval.THREE_MONTHS, code: '3m', label: '3 Months', durationDays: 90, monthEquivalent: 3.0, discountPercent: 20 },
    { interval: BillingInterval.SIX_MONTHS, code: '6m', label: '6 Months', durationDays: 180, monthEquivalent: 6.0, discountPercent: 30 },
    { interval: BillingInterval.YEARLY, code: '1y', label: '1 Year', durationDays: 365, monthEquivalent: 365 / 30, discountPercent: 40 },
  ];
}

export function calculateSubscriptionPlan(
  duration: BillingInterval,
  retentionKey: Exclude<RecordingRetentionTier, 'RETENTION_1_DAY'>
): CalculatedSubscriptionPlan {
  const dur = getDurationOptions().find((d) => d.interval === duration) ?? getDurationOptions()[1];
  const ret = getPaidRetentionOptions().find((r) => r.key === retentionKey) ?? getPaidRetentionOptions()[0];

  const baseUndiscounted = Math.round(ret.monthlyBaseAmount * dur.monthEquivalent);
  const discounted = Math.round(baseUndiscounted * (1 - dur.discountPercent / 100));
  const savings = Math.max(0, baseUndiscounted - discounted);
  const perDay = Number((discounted / dur.durationDays).toFixed(2));
  const sku = `memora_ret${ret.code}_${dur.code}`;

  return {
    planId: sku,
    googlePlayProductId: sku,
    tier: SubscriptionTier.PREMIUM,
    name: `${dur.label} • ${ret.label}`,
    duration: dur.interval,
    durationLabel: dur.label,
    durationDays: dur.durationDays,
    retentionKey: ret.key,
    retentionLabel: ret.label,
    retentionDays: ret.retentionDays,
    audioRetentionHours: ret.retentionHours,
    currency: env.SUBSCRIPTION_CURRENCY,
    amount: discounted,
    baseUndiscountedAmount: baseUndiscounted,
    discountPercent: dur.discountPercent,
    savingsAmount: savings,
    perDayAmount: perDay,
    dailyAskAiLimit: env.PREMIUM_DAILY_ASK_AI_LIMIT,
    searchHistoryDays: Math.max(env.PREMIUM_SEARCH_DAYS_LIMIT, ret.retentionDays),
    advancedInsights: true,
    advancedExport: true,
    features: [
      `${ret.label} (${ret.retentionHours}h audio history)`,
      `${dur.label} subscription validity`,
      'Advanced AI insights, decisions, commitments & priorities',
      `Extended memory search (${Math.max(env.PREMIUM_SEARCH_DAYS_LIMIT, ret.retentionDays)} days) & ${env.PREMIUM_DAILY_ASK_AI_LIMIT} Ask AI/day`,
      'Advanced JSON & Markdown exports',
    ],
  };
}

export function getFreePlan(): CalculatedSubscriptionPlan {
  return {
    planId: 'free_1d',
    googlePlayProductId: null,
    tier: SubscriptionTier.FREE,
    name: 'Free • 1 Day Recording',
    duration: 'FREE',
    durationLabel: 'Free Forever',
    durationDays: 0,
    retentionKey: 'RETENTION_1_DAY',
    retentionLabel: '1 Day (24h)',
    retentionDays: 1,
    audioRetentionHours: env.FREE_RETENTION_HOURS,
    currency: env.SUBSCRIPTION_CURRENCY,
    amount: 0,
    baseUndiscountedAmount: 0,
    discountPercent: 0,
    savingsAmount: 0,
    perDayAmount: 0,
    dailyAskAiLimit: env.FREE_DAILY_ASK_AI_LIMIT,
    searchHistoryDays: env.FREE_SEARCH_DAYS_LIMIT,
    advancedInsights: false,
    advancedExport: false,
    features: [
      `1 Day (${env.FREE_RETENTION_HOURS}h) audio recording history`,
      'On-device Whisper Speech-to-Text & local recording',
      'Daily AI summary & basic insights',
      `Ask AI (${env.FREE_DAILY_ASK_AI_LIMIT}/day) & basic export`,
    ],
  };
}

export function getFullSubscriptionCatalog(): {
  freePlan: CalculatedSubscriptionPlan;
  paidMatrix: CalculatedSubscriptionPlan[];
  durations: DurationOptionDef[];
  retentionTiers: RetentionOptionDef[];
  currency: string;
} {
  const durations = getDurationOptions();
  const retentionTiers = getPaidRetentionOptions();
  const paidMatrix: CalculatedSubscriptionPlan[] = [];

  for (const ret of retentionTiers) {
    for (const dur of durations) {
      paidMatrix.push(calculateSubscriptionPlan(dur.interval, ret.key as Exclude<RecordingRetentionTier, 'RETENTION_1_DAY'>));
    }
  }

  return {
    freePlan: getFreePlan(),
    paidMatrix,
    durations,
    retentionTiers,
    currency: env.SUBSCRIPTION_CURRENCY,
  };
}

export function getEntitlementDefaultsForTier(tier: SubscriptionTier, retentionHoursOverride?: number) {
  if (tier === SubscriptionTier.PREMIUM) {
    const hours = retentionHoursOverride ?? env.PREMIUM_RETENTION_HOURS;
    return {
      audioRetentionHours: hours,
      dailyAskAiLimit: env.PREMIUM_DAILY_ASK_AI_LIMIT,
      searchHistoryDays: Math.max(env.PREMIUM_SEARCH_DAYS_LIMIT, Math.ceil(hours / 24)),
      advancedInsights: true,
      advancedExport: true,
    };
  }
  return {
    audioRetentionHours: env.FREE_RETENTION_HOURS,
    dailyAskAiLimit: env.FREE_DAILY_ASK_AI_LIMIT,
    searchHistoryDays: env.FREE_SEARCH_DAYS_LIMIT,
    advancedInsights: false,
    advancedExport: false,
  };
}
