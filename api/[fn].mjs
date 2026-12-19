import { randomUUID } from 'node:crypto';
import { dispatchApiRequest } from './_dispatch.mjs';

export default async function handler(req, res) {
  if (req.method === 'OPTIONS') {
    res.status(200).json({ ok: true });
    return;
  }
  const rawFn = req.query?.fn;
  const fnName = Array.isArray(rawFn) ? rawFn[0] : rawFn ?? '';
  let body = {};
  try {
    body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : req.body ?? {};
  } catch {
    res.status(400).json({ ok: false, error: { code: 'BAD_INPUT', message: 'Invalid JSON body.' } });
    return;
  }
  const requestId = req.headers?.['x-request-id'] || randomUUID();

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
