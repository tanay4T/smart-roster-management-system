import { loadCarryInHistoryFromDb, loadCompOffCredits, loadDataset, loadRoster } from '../_shared/db.ts';
import { Ctx, replayRoster, validate } from '../_shared/engine.ts';
import { corsHeaders, createAnonClient } from '../_shared/http.ts';

interface ExplainRequest {
  rosterId: string;
  version?: number;
  issueId: string;
}

const PROMPT_VERSION = 'v1';
const cache = new Map<string, { explanation: string; aiGenerated: boolean; cachedAt: string }>();
let dailyCalls = 0;
let dailyDate = '';

function checkAndBumpDailyCap(maxPerDay = 200): boolean {
  const today = new Date().toISOString().slice(0, 10);
  if (dailyDate !== today) {
    dailyDate = today;
    dailyCalls = 0;
  }
  if (dailyCalls >= maxPerDay) return false;
  dailyCalls++;
  return true;
}

/** Reject AI text if it mentions an employee name or ISO date not present in the grounded facts. */
function passesFactCheck(text: string, allowedNames: string[], allEmployeeNames: string[], allowedDates: string[]): boolean {
  const lower = text.toLowerCase();
  const allowedSet = new Set(allowedNames.map(n => n.toLowerCase()));
  for (const name of allEmployeeNames) {
    if (!allowedSet.has(name.toLowerCase()) && lower.includes(name.toLowerCase())) {
      return false;
    }
  }
  const dateMatches = text.match(/\b\d{4}-\d{2}-\d{2}\b/g) ?? [];
  const allowedDateSet = new Set(allowedDates);
  for (const d of dateMatches) {
    if (!allowedDateSet.has(d)) return false;
  }
  return true;
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  const requestId = req.headers.get('x-request-id') ?? crypto.randomUUID();
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });

  try {
    const body = (await req.json()) as ExplainRequest;
    if (!body?.rosterId || !body?.issueId) {
      return json({ ok: false, requestId, error: { code: 'BAD_INPUT', message: 'rosterId and issueId are required.' } }, 400);
    }

    const client = createAnonClient();
    const [dataset, loaded, creditLedger] = await Promise.all([
      loadDataset(client),
      loadRoster(client, body.rosterId, body.version),
      loadCompOffCredits(client),
    ]);
    if (!loaded) {
      return json({ ok: false, requestId, error: { code: 'NOT_FOUND', message: 'Roster not found.' } }, 404);
    }

    const cacheKey = `${body.rosterId}:v${loaded.activeVersion}:${body.issueId}:${PROMPT_VERSION}`;
    const hit = cache.get(cacheKey);
    if (hit) return json({ ok: true, requestId, data: { ...hit, cached: true } });

    const { history } = await loadCarryInHistoryFromDb(client, dataset, loaded.record.month);
    const replayed = replayRoster(dataset, loaded.managed, { history, creditLedger, includeSuggestions: true });
    const roster = body.version !== undefined && loaded.versionSnapshot ? loaded.versionSnapshot : replayed.roster;
    const issues = validate(dataset, roster, { history, creditLedger, includeSuggestions: true });
    const issue = issues.find(i => i.id === body.issueId);
    if (!issue) {
      return json({ ok: false, requestId, error: { code: 'NOT_FOUND', message: 'Issue not found on this roster version.' } }, 404);
    }

    const fallback = {
      explanation: issue.message + (issue.suggestions?.[0] ? ` Suggested first step: ${issue.suggestions[0].label}.` : ''),
      aiGenerated: false,
      cachedAt: new Date().toISOString(),
    };

    const apiKey = Deno.env.get('ANTHROPIC_API_KEY');
    const model = Deno.env.get('ANTHROPIC_MODEL') || 'claude-3-5-haiku-latest';
    if (!apiKey || !checkAndBumpDailyCap()) {
      return json({ ok: true, requestId, data: fallback });
    }

    const c = new Ctx(dataset);
    const assignedStaff = issue.processId
      ? (c.staffOf.get(issue.processId) ?? []).map(eid => ({
          name: c.name(eid),
          status: issue.date ? roster.entries[eid]?.[issue.date] ?? 'WORK' : 'UNKNOWN',
        }))
      : [];
    const suggestionFacts = (issue.suggestions ?? []).map(s => ({ label: s.label, type: s.type }));

    const allowedNames = [
      ...assignedStaff.map(x => x.name),
      ...(issue.employeeId ? [c.name(issue.employeeId)] : []),
      ...(issue.suggestions ?? []).flatMap(s => (s.apply?.covers ?? []).map(cv => c.name(cv.employeeId))),
    ];
    const allowedDates = issue.date ? [issue.date] : [];

    const facts = {
      code: issue.code,
      severity: issue.severity,
      date: issue.date,
      process: issue.processId ? c.label(c.procById.get(issue.processId)!) : undefined,
      validatorMessage: issue.message,
      assignedStaff,
      rankedSuggestions: suggestionFacts,
    };

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 5000);
    const resp = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      signal: controller.signal,
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model,
        max_tokens: 180,
        system:
          'You explain scheduling validation conflicts in at most 3 plain-English sentences. Use ONLY the supplied JSON facts. Do NOT invent employees, dates, rules, or suggestions not listed. If facts are incomplete, say "not enough information".',
        messages: [{ role: 'user', content: JSON.stringify(facts) }],
      }),
    });
    clearTimeout(timeout);

    if (!resp.ok) return json({ ok: true, requestId, data: fallback });
    const llm = (await resp.json()) as { content?: { type: string; text?: string }[] };
    const text = llm.content?.find(x => x.type === 'text')?.text?.trim() ?? '';
    const allEmpNames = dataset.employees.map(e => e.name);

    if (!text || !passesFactCheck(text, allowedNames, allEmpNames, allowedDates)) {
      return json({ ok: true, requestId, data: fallback });
    }

    const out = { explanation: text, aiGenerated: true, cachedAt: new Date().toISOString() };
    cache.set(cacheKey, out);
    return json({ ok: true, requestId, data: out });
  } catch {
    return json({ ok: false, requestId, error: { code: 'INTERNAL', message: 'Explanation failed; use deterministic validator message.' } }, 500);
  }
});
