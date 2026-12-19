import { handleApplyChange } from '../_shared/api-handlers.ts';
import type { ApplyChangeRequest, ApplyChangeResponse } from '../_shared/contracts.ts';
import { corsHeaders, createServiceClient } from '../_shared/http.ts';
import { emitWebhook, type RosterWebhookEvent } from '../_shared/webhook.ts';

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  const requestId = req.headers.get('x-request-id') ?? crypto.randomUUID();
  const startMs = Date.now();
  try {
    const body = (await req.json()) as ApplyChangeRequest;
    const client = createServiceClient();
    const result = await handleApplyChange(client, body, requestId);

    // Fire-and-forget webhook AFTER DB commit succeeds
    if (result.status === 200 && result.body.ok && !result.body.data.idempotent) {
      const data = result.body.data as ApplyChangeResponse;
      let event: RosterWebhookEvent | null = null;
      if (body.action.kind === 'PUBLISH') event = 'roster.published';
      else if (data.status === 'PUBLISHED') event = 'roster.changed_after_publish';
      else if (body.action.kind === 'ADD_LEAVE') event = 'leave.added';
      else if (body.action.kind === 'REMOVE_LEAVE') event = 'leave.removed';
      else if (data.newIssues.some(i => i.code === 'COVERAGE_GAP')) event = 'roster.coverage_gap_created';

      if (event) {
        const affectedDates = [...new Set(data.newIssues.map(i => i.date).filter((d): d is string => Boolean(d)))];
        const affectedBrands = [...new Set(data.ripple.map(r => r.brandName))];
        void emitWebhook({
          eventId: `${data.rosterId}:v${data.version}:${event}`,
          event,
          rosterId: data.rosterId,
          month: affectedDates[0]?.slice(0, 7) ?? '',
          version: data.version,
          timestamp: new Date().toISOString(),
          actor: body.actor ?? 'manager',
          summary: body.reason,
          errors: data.counts.errors,
          warnings: data.counts.warnings,
          affectedBrands,
          affectedDates,
        }).then(res => {
          if (!res.delivered) {
            console.warn(JSON.stringify({ fn: 'apply-change', webhook: 'failed', reason: res.error }));
          }
        });
      }
    }

    console.log(JSON.stringify({ fn: 'apply-change', requestId, status: result.status, durationMs: Date.now() - startMs }));
    return new Response(JSON.stringify(result.body), {
      status: result.status,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return new Response(
      JSON.stringify({
        ok: false,
        requestId,
        durationMs: Date.now() - startMs,
        error: { code: 'BAD_INPUT', message: `Invalid JSON or request error: ${msg}` },
      }),
      { status: 400, headers: { ...corsHeaders, 'Content-Type': 'application/json' } },
    );
  }
});
