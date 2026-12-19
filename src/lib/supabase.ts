import { createClient } from '@supabase/supabase-js';

const url = import.meta.env.VITE_SUPABASE_URL as string | undefined;
const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined;

export const isSupabaseConfigured = Boolean(url && anonKey);
// Use explicit VITE_FUNCTIONS_URL (Supabase Edge Functions) when set; otherwise route to /api/* (Vite dev middleware or Vercel Serverless Functions)
export const FUNCTIONS_URL =
  (import.meta.env.VITE_FUNCTIONS_URL as string | undefined)?.replace(/\/$/, '') || '/api';

export const supabase = createClient(
  url || 'https://placeholder.supabase.co',
  anonKey || 'placeholder-anon-key',
  { auth: { persistSession: false } },
);

export async function pingSupabase(): Promise<{ ok: boolean; error?: string }> {
  if (!isSupabaseConfigured) {
    return { ok: false, error: 'Missing VITE_SUPABASE_URL or VITE_SUPABASE_ANON_KEY in environment.' };
  }
  try {
    const { error } = await supabase.from('settings').select('key').limit(1);
    if (error) return { ok: false, error: error.message };
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Unable to reach Supabase.' };
  }
}
