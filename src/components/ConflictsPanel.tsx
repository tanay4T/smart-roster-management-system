import { AlertCircle, AlertTriangle, ChevronLeft, ChevronRight, Info, ShieldAlert, Sparkles } from 'lucide-react';
import { useMemo, useState } from 'react';
import { weekStart, type Issue } from '../engine';
import { invokeEdgeFunction } from '../lib/api';
import type { RosterSnapshotData } from '../lib/roster-api';
import { Badge, Button } from './ui';

type PanelTab = 'ERRORS' | 'WARNINGS' | 'COVERS' | 'ALL';
type GroupMode = 'CAUSE' | 'DATE' | 'BRAND' | 'FLAT';

function extractCauseKey(snapshot: RosterSnapshotData, iss: Issue): { key: string; title: string } {
  if (iss.code === 'COVERAGE_GAP' && iss.processId && iss.date) {
    const proc = snapshot.dataset.processes.find(p => p.id === iss.processId);
    const assigned = snapshot.dataset.assignments
      .filter(a => a.processId === iss.processId)
      .map(a => a.employeeId);
    const offPeople = assigned.filter(eid => snapshot.roster.entries[eid]?.[iss.date!] !== 'WORK');
    if (offPeople.length) {
      const names = offPeople
        .map(eid => {
          const e = snapshot.dataset.employees.find(x => x.id === eid);
          return `${e?.name ?? eid} (${snapshot.roster.entries[eid]?.[iss.date!]})`;
        })
        .join(', ');
      return { key: `cause:${offPeople.join(',')}`, title: names };
    }
    return { key: `brand:${proc?.brandId ?? iss.processId}`, title: proc ? `${snapshot.dataset.brands.find(b => b.id === proc.brandId)?.name ?? proc.brandId}` : iss.code };
  }
  if (iss.employeeId) {
    const e = snapshot.dataset.employees.find(x => x.id === iss.employeeId);
    return { key: `emp:${iss.employeeId}`, title: e?.name ?? iss.employeeId };
  }
  if (iss.processId) {
    const p = snapshot.coverageByProc.get(iss.processId);
    return { key: `proc:${iss.processId}`, title: p?.label ?? iss.processId };
  }
  return { key: `code:${iss.code}`, title: iss.code };
}

export function ConflictsPanel({
  snapshot,
  selectedIssueId,
  selectedCell,
  onJumpToIssue,
  onApplySuggestion,
  applying,
}: {
  snapshot: RosterSnapshotData;
  selectedIssueId: string | null;
  selectedCell: string | null;
  onJumpToIssue: (iss: Issue) => void;
  onApplySuggestion?: (suggestionId: string) => void;
  applying?: boolean;
}) {
  const [collapsed, setCollapsed] = useState(false);
  const [tab, setTab] = useState<PanelTab>('ERRORS');
  const [groupMode, setGroupMode] = useState<GroupMode>('CAUSE');
  const [explanations, setExplanations] = useState<Record<string, { text: string; ai: boolean }>>({});
  const [explainingId, setExplainingId] = useState<string | null>(null);

  async function handleExplain(iss: Issue) {
    setExplainingId(iss.id);
    try {
      const res = await invokeEdgeFunction<{ explanation: string; aiGenerated: boolean }>('explain', {
        rosterId: snapshot.rosterId,
        version: snapshot.version,
        issueId: iss.id,
      });
      if (res.ok && res.data?.explanation) {
        setExplanations(prev => ({ ...prev, [iss.id]: { text: res.data!.explanation, ai: res.data!.aiGenerated } }));
        return;
      }
    } catch {
      // Deterministic fallback when Edge Function / Anthropic key is unavailable
    } finally {
      setExplainingId(null);
    }
    const fallbackText =
      iss.message + (iss.suggestions?.[0] ? ` Recommended first step: ${iss.suggestions[0].label}.` : '');
    setExplanations(prev => ({ ...prev, [iss.id]: { text: fallbackText, ai: false } }));
  }

  const errors = useMemo(() => snapshot.issues.filter(i => i.severity === 'ERROR'), [snapshot.issues]);
  const warnings = useMemo(() => snapshot.issues.filter(i => i.severity === 'WARNING'), [snapshot.issues]);
  const coverInfos = useMemo(() => snapshot.issues.filter(i => i.code === 'COVER_USED'), [snapshot.issues]);
  const otherInfos = useMemo(() => snapshot.issues.filter(i => i.severity === 'INFO' && i.code !== 'COVER_USED'), [snapshot.issues]);

  const empById = useMemo(() => new Map(snapshot.dataset.employees.map(e => [e.id, e])), [snapshot.dataset.employees]);

  const activeList = useMemo(() => {
    if (tab === 'ERRORS') return errors;
    if (tab === 'WARNINGS') return warnings;
    if (tab === 'ALL') return [...errors, ...warnings, ...otherInfos];
    return coverInfos;
  }, [tab, errors, warnings, otherInfos, coverInfos]);

  const grouped = useMemo(() => {
    if (tab === 'COVERS' || groupMode === 'FLAT') {
      return [{ key: 'flat', title: '', items: activeList }];
    }
    const m = new Map<string, { key: string; title: string; items: Issue[] }>();
    for (const iss of activeList) {
      let gk = 'other';
      let title = 'Other';
      if (groupMode === 'CAUSE') {
        const c = extractCauseKey(snapshot, iss);
        gk = c.key;
        title = c.title;
      } else if (groupMode === 'DATE') {
        gk = iss.date ?? 'general';
        title = iss.date ?? 'Month-wide';
      } else if (groupMode === 'BRAND') {
        const p = iss.processId ? snapshot.coverageByProc.get(iss.processId) : undefined;
        gk = p?.brandId ?? 'general';
        title = p?.brandName ?? 'General / Employee-level';
      }
      if (!m.has(gk)) m.set(gk, { key: gk, title, items: [] });
      m.get(gk)!.items.push(iss);
    }
    return [...m.values()];
  }, [activeList, groupMode, snapshot, tab]);

  const coversByPerson = useMemo(() => {
    const out: { employeeId: string; name: string; count: number }[] = [];
    for (const [eid, cnt] of snapshot.coverTotalsByEmp.entries()) {
      out.push({ employeeId: eid, name: empById.get(eid)?.name ?? eid, count: cnt });
    }
    return out.sort((a, b) => b.count - a.count);
  }, [snapshot.coverTotalsByEmp, empById]);

  const cellMatchesIssue = (iss: Issue): boolean => {
    if (!selectedCell) return false;
    const [kind, id, date] = selectedCell.split(':');
    if (kind === 'emp') return iss.employeeId === id && (!date || iss.date === date);
    if (kind === 'proc') return iss.processId === id && (!date || iss.date === date);
    return false;
  };

  if (collapsed) {
    return (
      <div className="flex shrink-0 flex-col items-center rounded-lg border border-slate-200 bg-white py-3 px-1.5">
        <button onClick={() => setCollapsed(false)} className="rounded p-1 hover:bg-slate-100 cursor-pointer" title="Expand conflicts panel">
          <ChevronLeft className="h-4 w-4 text-slate-600" />
        </button>
        <span className="mt-3 text-[11px] font-bold text-red-700 [writing-mode:vertical-rl]">
          {errors.length} ERR · {warnings.length} WRN
        </span>
      </div>
    );
  }

  return (
    <aside className="flex w-80 shrink-0 flex-col rounded-lg border border-slate-200 bg-white shadow-xs lg:w-[340px]">
      <div className="flex items-center justify-between border-b border-slate-200 px-3.5 py-2.5">
        <div>
          <div className="text-sm font-semibold text-slate-900">Conflicts & Review</div>
          <div className="text-[11px] text-slate-500">
            <span className={errors.length ? 'font-semibold text-red-700' : 'text-emerald-700'}>{errors.length} errors</span>
            {' · '}
            <span className="text-amber-700">{warnings.length} warnings</span>
            {' · '}
            <span className="text-teal-700">{coverInfos.length} covers</span>
          </div>
        </div>
        <button onClick={() => setCollapsed(true)} className="rounded p-1 text-slate-500 hover:bg-slate-100 cursor-pointer" title="Collapse panel">
          <ChevronRight className="h-4 w-4" />
        </button>
      </div>

      {/* Tabs */}
      <div className="grid grid-cols-4 border-b border-slate-200 bg-slate-50 text-[11px] font-medium">
        {(
          [
            ['ERRORS', `Err (${errors.length})`],
            ['WARNINGS', `Warn (${warnings.length})`],
            ['COVERS', `Covers (${coverInfos.length})`],
            ['ALL', 'All'],
          ] as const
        ).map(([k, label]) => (
          <button
            key={k}
            onClick={() => setTab(k)}
            className={`py-2 text-center transition-colors cursor-pointer ${
              tab === k ? 'border-b-2 border-slate-900 bg-white text-slate-900' : 'text-slate-500 hover:text-slate-800'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {/* Grouping toggle */}
      {tab !== 'COVERS' && (
        <div className="flex items-center gap-1 border-b border-slate-100 px-3 py-1.5 text-[11px]">
          <span className="mr-1 text-slate-400">Group:</span>
          {(['CAUSE', 'DATE', 'BRAND', 'FLAT'] as const).map(gm => (
            <button
              key={gm}
              onClick={() => setGroupMode(gm)}
              className={`rounded px-1.5 py-0.5 cursor-pointer ${
                groupMode === gm ? 'bg-slate-900 text-white' : 'text-slate-600 hover:bg-slate-100'
              }`}
            >
              {gm === 'CAUSE' ? 'Cause' : gm === 'DATE' ? 'Date' : gm === 'BRAND' ? 'Brand' : 'Flat'}
            </button>
          ))}
        </div>
      )}

      {/* Body */}
      <div className="max-h-[68vh] flex-1 space-y-3 overflow-y-auto p-3">
        {tab === 'COVERS' ? (
          <div className="space-y-3">
            <div className="rounded-md border border-teal-200 bg-teal-50/70 p-2.5 text-xs">
              <div className="font-semibold text-teal-900">Cover Load Totals (per employee)</div>
              <div className="mt-1.5 flex flex-wrap gap-1">
                {coversByPerson.length === 0 ? (
                  <span className="text-teal-700">No backup covers assigned.</span>
                ) : (
                  coversByPerson.map(p => (
                    <Badge key={p.employeeId} tone={p.count >= 5 ? 'warning' : 'neutral'}>
                      {p.name}: {p.count}
                    </Badge>
                  ))
                )}
              </div>
            </div>
            <div className="space-y-1.5">
              {coverInfos.map(iss => (
                <button
                  key={iss.id}
                  onClick={() => onJumpToIssue(iss)}
                  className="w-full rounded border border-slate-200 bg-white p-2 text-left text-xs hover:border-teal-400 cursor-pointer"
                >
                  <div className="font-medium text-slate-800">{iss.message}</div>
                  {iss.date && <div className="mt-0.5 font-mono text-[10px] text-slate-400">{iss.date}</div>}
                </button>
              ))}
            </div>
          </div>
        ) : activeList.length === 0 ? (
          <div className="py-10 text-center text-xs text-slate-500">
            <ShieldAlert className="mx-auto mb-1.5 h-5 w-5 text-emerald-500" />
            No issues in this view.
          </div>
        ) : (
          grouped.map(group => (
            <div key={group.key} className="space-y-1.5">
              {group.title && (
                <div className="flex items-center justify-between text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                  <span className="truncate">{group.title}</span>
                  <span>{group.items.length}</span>
                </div>
              )}
              {group.items.map(iss => {
                const isSelected = selectedIssueId === iss.id || cellMatchesIssue(iss);
                return (
                  <div
                    key={iss.id}
                    className={`rounded-md border p-2.5 text-xs transition-colors ${
                      isSelected
                        ? 'border-slate-900 bg-slate-50 ring-1 ring-slate-900'
                        : iss.severity === 'ERROR'
                        ? 'border-red-200 bg-red-50/40'
                        : iss.severity === 'WARNING'
                        ? 'border-amber-200 bg-amber-50/40'
                        : 'border-slate-200 bg-white'
                    }`}
                  >
                    <button onClick={() => onJumpToIssue(iss)} className="w-full text-left cursor-pointer">
                      <div className="flex items-start gap-1.5">
                        {iss.severity === 'ERROR' ? (
                          <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-red-600" />
                        ) : iss.severity === 'WARNING' ? (
                          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-600" />
                        ) : (
                          <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-blue-600" />
                        )}
                        <div className="min-w-0 flex-1">
                          <div className="font-medium text-slate-900">{iss.message}</div>
                          <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[10px] text-slate-500">
                            {iss.date && <span className="font-mono">{iss.date}</span>}
                            <Badge tone="neutral">Open</Badge>
                          </div>
                        </div>
                      </div>
                    </button>

                    <div className="mt-1.5 flex items-center gap-2">
                      <button
                        type="button"
                        disabled={explainingId === iss.id}
                        onClick={() => handleExplain(iss)}
                        className="inline-flex items-center gap-1 text-[10px] font-medium text-indigo-700 hover:underline cursor-pointer disabled:opacity-50"
                      >
                        <Sparkles className="h-3 w-3" /> {explainingId === iss.id ? 'Explaining...' : 'Explain conflict'}
                      </button>
                    </div>
                    {explanations[iss.id] && (
                      <div className="mt-1.5 rounded border border-indigo-200 bg-indigo-50/70 p-2 text-[11px] text-indigo-950">
                        <div className="mb-0.5 text-[9px] font-semibold uppercase tracking-wide text-indigo-700">
                          {explanations[iss.id].ai ? 'AI-generated explanation (grounded)' : 'Deterministic validator explanation'}
                        </div>
                        {explanations[iss.id].text}
                      </div>
                    )}

                    {iss.suggestions && iss.suggestions.length > 0 && (
                      <div className="mt-2 space-y-1 border-t border-slate-200/70 pt-2">
                        <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">
                          Ranked Suggestions
                        </div>
                        {iss.suggestions.map(sg => {
                          const coverCand = sg.apply?.covers?.[0];
                          const wkCount = coverCand
                            ? snapshot.roster.covers.filter(
                                cv => cv.employeeId === coverCand.employeeId && weekStart(cv.date) === weekStart(coverCand.date),
                              ).length
                            : null;
                          return (
                            <div key={sg.id} className="flex items-start justify-between gap-2 rounded bg-white p-1.5 border border-slate-200">
                              <div className="min-w-0 text-[11px] text-slate-700">
                                <div>{sg.label}</div>
                                {wkCount !== null && (
                                  <div className="text-[10px] text-slate-500">
                                    Side effect: will have {wkCount + 1} cover(s) this week
                                  </div>
                                )}
                              </div>
                              <Button
                                size="sm"
                                variant={sg.apply ? 'primary' : 'secondary'}
                                disabled={!sg.apply || !onApplySuggestion || applying}
                                onClick={() => onApplySuggestion && onApplySuggestion(sg.id)}
                                title={sg.apply ? 'Apply this suggestion as a new version' : 'Requires manual manager decision'}
                              >
                                Apply
                              </Button>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          ))
        )}
      </div>
    </aside>
  );
}
