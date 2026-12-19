import { dispatchApiRequest } from '../src/server-dispatch';

export default async function handler(req: { method?: string; query?: { fn?: string | string[] }; body?: unknown; headers?: Record<string, string | undefined> }, res: { status: (code: number) => { json: (body: unknown) => void }; end: (msg: string) => void }) {
  if (req.method === 'OPTIONS') {
    res.status(200).json({ ok: true });
    return;
  }
  const rawFn = req.query?.fn;
  const fnName = Array.isArray(rawFn) ? rawFn[0] : rawFn ?? '';
  const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : req.body ?? {};
  const requestId = req.headers?.['x-request-id'] || crypto.randomUUID();

  try {
    const result = await dispatchApiRequest(fnName, body, requestId);
    res.status(result.status).json(result.body);
  } catch (err) {
    res.status(500).json({
      ok: false,
      requestId,
      error: { code: 'INTERNAL', message: err instanceof Error ? err.message : String(err) },
    });
  }
}
