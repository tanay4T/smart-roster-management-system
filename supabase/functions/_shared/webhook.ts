export type RosterWebhookEvent =
  | 'roster.published'
  | 'roster.changed_after_publish'
  | 'leave.added'
  | 'leave.removed'
  | 'roster.coverage_gap_created';

export interface WebhookPayload {
  eventId: string;
  event: RosterWebhookEvent;
  rosterId: string;
  month: string;
  version: number;
  timestamp: string;
  actor: string;
  summary: string;
  errors: number;
  warnings: number;
  affectedBrands: string[];
  affectedDates: string[];
  link?: string;
}

/**
 * Fire-and-forget webhook delivery with 2 attempts and shared-secret header.
 * Never throws or blocks the database mutation.
 */
export async function emitWebhook(payload: WebhookPayload): Promise<{ delivered: boolean; error?: string }> {
  const url = Deno.env.get('N8N_WEBHOOK_URL');
  const secret = Deno.env.get('N8N_WEBHOOK_SECRET');
  if (!url) return { delivered: false, error: 'N8N_WEBHOOK_URL not configured' };

  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 3500);
      const resp = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(secret ? { 'x-webhook-secret': secret } : {}),
        },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });
      clearTimeout(timeout);
      if (resp.ok) return { delivered: true };
      if (attempt === 2) return { delivered: false, error: `HTTP ${resp.status}` };
    } catch (err) {
      if (attempt === 2) return { delivered: false, error: err instanceof Error ? err.message : String(err) };
      await new Promise(r => setTimeout(r, 400));
    }
  }
  return { delivered: false, error: 'Unknown delivery error' };
}
