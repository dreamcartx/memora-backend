import fs from 'fs';
import { GoogleAuth } from 'google-auth-library';
import { BillingInterval, SubscriptionStatus, SubscriptionTier } from '@prisma/client';
import { env } from '../../config/env';
import { AppError } from '../../lib/errors';

export interface VerifiedPlaySubscription {
  tier: SubscriptionTier;
  billingInterval: BillingInterval;
  retentionDays: number;
  retentionHours: number;
  status: SubscriptionStatus;
  orderId: string | null;
  autoRenewing: boolean;
  expiryTime: Date | null;
  gracePeriodEndAt: Date | null;
  rawMetadata: Record<string, unknown>;
}

export interface PlayBillingVerifier {
  isConfigured(): boolean;
  verifySubscription(productId: string, purchaseToken: string): Promise<VerifiedPlaySubscription>;
}

export function mapProductIdToTier(productId: string): {
  tier: SubscriptionTier;
  interval: BillingInterval;
  retentionDays: number;
  retentionHours: number;
} {
  const lower = productId.toLowerCase();
  const interval = whenInterval(lower);
  const retentionDays = whenRetentionDays(lower);
  if (lower.includes('ret') || lower.includes('premium') || lower.includes('pro')) {
    return {
      tier: SubscriptionTier.PREMIUM,
      interval,
      retentionDays,
      retentionHours: retentionDays * 24,
    };
  }
  return { tier: SubscriptionTier.FREE, interval: BillingInterval.MONTHLY, retentionDays: 1, retentionHours: 24 };
}

function whenInterval(lower: string): BillingInterval {
  return lower.endsWith('_1w') || lower.includes('week')
    ? BillingInterval.WEEKLY
    : lower.endsWith('_3m') || lower.includes('3month')
      ? BillingInterval.THREE_MONTHS
      : lower.endsWith('_6m') || lower.includes('6month')
        ? BillingInterval.SIX_MONTHS
        : lower.endsWith('_1y') || lower.includes('year') || lower.includes('annual')
          ? BillingInterval.YEARLY
          : BillingInterval.MONTHLY;
}

function whenRetentionDays(lower: string): number {
  return lower.includes('ret30d') || lower.includes('30d') || lower.includes('1month_rec')
    ? 30
    : lower.includes('ret15d') || lower.includes('15d')
      ? 15
      : lower.includes('ret7d') || lower.includes('7d')
        ? 7
        : 3;
}

export function mapPlaySubscriptionState(state?: string): SubscriptionStatus {
  switch (state) {
    case 'SUBSCRIPTION_STATE_ACTIVE':
      return SubscriptionStatus.ACTIVE;
    case 'SUBSCRIPTION_STATE_IN_GRACE_PERIOD':
      return SubscriptionStatus.IN_GRACE_PERIOD;
    case 'SUBSCRIPTION_STATE_ON_HOLD':
      return SubscriptionStatus.ON_HOLD;
    case 'SUBSCRIPTION_STATE_PAUSED':
      return SubscriptionStatus.PAUSED;
    case 'SUBSCRIPTION_STATE_CANCELED':
      return SubscriptionStatus.CANCELLED;
    case 'SUBSCRIPTION_STATE_EXPIRED':
    default:
      return SubscriptionStatus.EXPIRED;
  }
}

export class GooglePlayApiVerifier implements PlayBillingVerifier {
  constructor(
    private readonly packageName: string = env.GOOGLE_PLAY_PACKAGE_NAME,
    private readonly serviceAccountJson: string = env.GOOGLE_PLAY_SERVICE_ACCOUNT_JSON,
    private readonly serviceAccountPath: string = env.GOOGLE_PLAY_SERVICE_ACCOUNT_PATH
  ) {}

  isConfigured(): boolean {
    if (this.serviceAccountJson && this.serviceAccountJson.trim().length > 0) return true;
    if (this.serviceAccountPath && fs.existsSync(this.serviceAccountPath)) return true;
    return false;
  }

  async verifySubscription(productId: string, purchaseToken: string): Promise<VerifiedPlaySubscription> {
    if (!this.isConfigured()) {
      throw new AppError(
        503,
        'BILLING_VERIFIER_NOT_CONFIGURED',
        'Google Play Developer API service account credentials are not configured on the backend.'
      );
    }

    const credentials = this.serviceAccountJson
      ? JSON.parse(this.serviceAccountJson)
      : JSON.parse(fs.readFileSync(this.serviceAccountPath, 'utf8'));

    const auth = new GoogleAuth({
      credentials,
      scopes: ['https://www.googleapis.com/auth/androidpublisher'],
    });
    const client = await auth.getClient();
    const tokenResponse = await client.getAccessToken();
    const accessToken = tokenResponse.token;
    if (!accessToken) {
      throw new AppError(502, 'GOOGLE_AUTH_FAILED', 'Unable to acquire Google Play Developer API access token.');
    }

    const url = `https://androidpublisher.googleapis.com/androidpublisher/v3/applications/${encodeURIComponent(
      this.packageName
    )}/purchases/subscriptionsv2/tokens/${encodeURIComponent(purchaseToken)}`;

    const res = await fetch(url, { headers: { Authorization: `Bearer ${accessToken}` } });
    if (!res.ok) {
      const detail = await res.text().catch(() => '');
      throw new AppError(400, 'PLAY_PURCHASE_VERIFICATION_FAILED', 'Google Play rejected the purchase token.', {
        status: res.status,
        detail: detail.slice(0, 300),
      });
    }

    const data = (await res.json()) as {
      subscriptionState?: string;
      latestOrderId?: string;
      lineItems?: Array<{
        productId?: string;
        expiryTime?: string;
        autoRenewingPlan?: { autoRenewEnabled?: boolean };
      }>;
    };

    const lineItem = data.lineItems?.find((i) => i.productId === productId) ?? data.lineItems?.[0];
    const resolvedProductId = lineItem?.productId ?? productId;
    const status = mapPlaySubscriptionState(data.subscriptionState);
    const expiryTime = lineItem?.expiryTime ? new Date(lineItem.expiryTime) : null;
    const mapped = mapProductIdToTier(resolvedProductId);

    return {
      tier: mapped.tier,
      billingInterval: mapped.interval,
      retentionDays: mapped.retentionDays,
      retentionHours: mapped.retentionHours,
      status,
      orderId: data.latestOrderId ?? null,
      autoRenewing: Boolean(lineItem?.autoRenewingPlan?.autoRenewEnabled),
      expiryTime,
      gracePeriodEndAt: status === SubscriptionStatus.IN_GRACE_PERIOD ? expiryTime : null,
      rawMetadata: { subscriptionState: data.subscriptionState, resolvedProductId },
    };
  }
}
