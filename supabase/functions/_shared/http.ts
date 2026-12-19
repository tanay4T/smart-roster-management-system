import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type { HandlerResult } from './api-handlers.ts';

export const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-request-id',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

export function createServiceClient(): SupabaseClient {
  const url = Deno.env.get('SUPABASE_URL')!;
  const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
  return createClient(url, key, { auth: { persistSession: false } });
}

export function createAnonClient(): SupabaseClient {
  const url = Deno.env.get('SUPABASE_URL')!;
  const key = Deno.env.get('SUPABASE_ANON_KEY')!;
  return createClient(url, key, { auth: { persistSession: false } });
}

export function serveHandler<Req, Res>(
  fnName: string,
  useReadOnlyClient: boolean,
  handler: (client: SupabaseClient, body: Req, requestId: string) => Promise<HandlerResult<Res>>,
) {
  Deno.serve(async (req: Request) => {
    if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
    const requestId = req.headers.get('x-request-id') ?? crypto.randomUUID();
    const startMs = Date.now();
    try {
      const body = (await req.json()) as Req;
      const client = useReadOnlyClient ? createAnonClient() : createServiceClient();
      const result = await handler(client, body, requestId);
      console.log(JSON.stringify({ fn: fnName, requestId, status: result.status, durationMs: Date.now() - startMs }));
      return new Response(JSON.stringify(result.body), {
        status: result.status,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error(JSON.stringify({ fn: fnName, requestId, error: msg, durationMs: Date.now() - startMs }));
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
}
