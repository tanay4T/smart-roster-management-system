import { useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, CalendarPlus, ChevronLeft, ChevronRight, Download, FlaskConical, Lock, RefreshCw, Sparkles } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { ConflictsPanel } from '../components/ConflictsPanel';
import { CoverageHeatmap } from '../components/CoverageHeatmap';
import { DetailDrawer } from '../components/DetailDrawer';
import { EmployeeCalendar } from '../components/EmployeeCalendar';
import { FairnessPanel } from '../components/FairnessPanel';
import { useMonthParam } from '../components/Layout';
import { LeaveModal } from '../components/LeaveModal';
import { RosterGrid, RosterLegend, RosterSkeleton } from '../components/RosterGrid';
import { Badge, Button, Card, ConfirmDialog, Select, StateView, useToast } from '../components/ui';
import { WhatIfPanel } from '../components/WhatIfPanel';
import type { GenerateResponse } from '../contracts';
import { Ctx, type Issue, type Leave, type RosterChange, type Status } from '../engine';
import { usePreflightData, useRosterData } from '../hooks/useRosterData';
import { exportCoverageCsv, exportFairnessCsv, exportIssuesCsv, exportRosterGridCsv } from '../lib/export-csv';
import { submitRosterChange, type WhatIfSimResult } from '../lib/operations-api';
import { triggerGenerateMonth } from '../lib/roster-api';

type ViewMode = 'company' | 'pod' | 'brand' | 'process' | 'employee' | 'fairness';

function shiftMonth(month: string, delta: number): string {
  const [y, m] = month.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1 + delta, 1));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}`;
}

export function RosterPage() {
  const [month, setMonth] = useMonthParam();
  const [params, setParams] = useSearchParams();
  const qc = useQueryClient();
  const { toast } = useToast();

  const view = ((params.get('view') as ViewMode) || 'company') as ViewMode;
  const filterId = params.get('filter') ?? '';
  const selectedCell = params.get('cell');
  const selectedIssueId = params.get('issue');
  const gapsOnly = params.get('gapsOnly') === '1';

  const [highlightedCell, setHighlightedCell] = useState<string | null>(null);
  const [generating, setGenerating] = useState(false);
  const [mutating, setMutating] = useState(false);
  const [regenConfirm, setRegenConfirm] = useState(false);
  const [lastGenResult, setLastGenResult] = useState<GenerateResponse | null>(null);
  const [leaveOpen, setLeaveOpen] = useState(false);
  const [leavePrefill, setLeavePrefill] = useState<{ employeeId: string; date: string; reason?: string } | null>(null);
  const [whatIfMode, setWhatIfMode] = useState(false);
  const [whatIfResult, setWhatIfResult] = useState<WhatIfSimResult | null>(null);
  const [publishOpen, setPublishOpen] = useState(false);
  const [ackWarnings, setAckWarnings] = useState(false);
  const [density, setDensity] = useState<'compact' | 'comfortable'>(() =>
    localStorage.getItem('sr-density') === 'compact' ? 'compact' : 'comfortable',
  );

  const rosterQuery = useRosterData(month);
  const preflightQuery = usePreflightData(month);
  const snapshot = rosterQuery.data ?? null;

  function updateParam(patch: Record<string, string | null>) {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(patch)) {
      if (v === null || v === '') next.delete(k);
      else next.set(k, v);
    }
    setParams(next);
  }

  function flashCell(cellKey: string, domId: string) {
    setHighlightedCell(cellKey);
    setTimeout(() => {
      const el = document.getElementById(domId);
      el?.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'center' });
    }, 30);
    setTimeout(() => setHighlightedCell(curr => (curr === cellKey ? null : curr)), 2200);
  }

  function handleJumpToIssue(iss: Issue) {
    let cellKey: string | null = null;
    let domId = '';
    if (iss.code === 'COVERAGE_GAP' && iss.processId && iss.date) {
      cellKey = `proc:${iss.processId}:${iss.date}`;
      domId = `cell-proc-${iss.processId}-${iss.date}`;
    } else if (iss.employeeId && iss.date) {
      cellKey = `emp:${iss.employeeId}:${iss.date}`;
      domId = `cell-emp-${iss.employeeId}-${iss.date}`;
    } else if (iss.processId && iss.date) {
      cellKey = `proc:${iss.processId}:${iss.date}`;
      domId = `cell-proc-${iss.processId}-${iss.date}`;
    }
    updateParam({ issue: iss.id, cell: cellKey });
    if (cellKey && domId) flashCell(cellKey, domId);
  }

  async function runGenerate() {
    setGenerating(true);
    try {
      const res = await triggerGenerateMonth(month, { autoCover: true });
      setLastGenResult(res);
      await qc.invalidateQueries({ queryKey: ['roster-snapshot', month] });
      await qc.invalidateQueries({ queryKey: ['month-rosters', month] });
      toast(`Generated draft v${res.version} for ${month} (${res.counts.errors} errors, ${res.counts.coversUsed} covers).`);
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Generate failed', 'error');
    } finally {
      setGenerating(false);
      setRegenConfirm(false);
    }
  }

  async function refreshAfterMutation() {
    await qc.invalidateQueries({ queryKey: ['roster-snapshot', month] });
    await qc.invalidateQueries({ queryKey: ['month-rosters', month] });
    await qc.invalidateQueries({ queryKey: ['roster-history'] });
  }

  async function handleSaveManualEdit(params: {
    employeeId: string;
    editKind: 'SET_STATUS' | 'ADD_COVER' | 'REMOVE_COVER' | 'SWAP_OFF';
    date?: string;
    status?: Status;
    swap?: { from: string; to: string };
    reason: string;
  }) {
    if (!snapshot) return;
    setMutating(true);
    try {
      const res = await submitRosterChange({
        rosterId: snapshot.rosterId,
        baseVersion: snapshot.version,
        requestId: `edit-${Date.now()}`,
        reason: params.reason,
        action: { kind: 'MANUAL_EDIT', ...params },
      });
      if (!res.ok) {
        toast(res.errorMessage || 'Edit failed', 'error');
      } else {
        await refreshAfterMutation();
        toast(`v${res.data?.version} saved: ${res.data?.resolvedIssues.length ?? 0} resolved, ${res.data?.newIssues.length ?? 0} new issue(s).`);
      }
    } finally {
      setMutating(false);
    }
  }

  async function handleApplySuggestion(suggestionId: string) {
    if (!snapshot) return;
    setMutating(true);
    try {
      const res = await submitRosterChange({
        rosterId: snapshot.rosterId,
        baseVersion: snapshot.version,
        requestId: `sg-${Date.now()}`,
        reason: `Applied suggestion ${suggestionId}`,
        action: { kind: 'APPLY_SUGGESTION', suggestionId },
      });
      if (!res.ok) {
        toast(res.conflict ? 'This suggestion is no longer valid — refreshing.' : res.errorMessage || 'Apply failed', 'error');
        if (res.conflict) await refreshAfterMutation();
      } else {
        await refreshAfterMutation();
        toast(`v${res.data?.version} saved: suggestion applied (${res.data?.resolvedIssues.length ?? 0} resolved).`);
      }
    } finally {
      setMutating(false);
    }
  }

  async function handleSubmitLeave(params: { employeeId: string; date: string; leaveType: Leave['type']; reason: string }) {
    if (!snapshot) return;
    setMutating(true);
    try {
      const res = await submitRosterChange({
        rosterId: snapshot.rosterId,
        baseVersion: snapshot.version,
        requestId: `lv-${Date.now()}`,
        reason: params.reason,
        action: { kind: 'ADD_LEAVE', employeeId: params.employeeId, date: params.date, leaveType: params.leaveType },
      });
      if (!res.ok) {
        toast(res.errorMessage || 'Leave submit failed', 'error');
      } else {
        await refreshAfterMutation();
        setLeaveOpen(false);
        toast(`v${res.data?.version} saved: ${res.data?.newIssues.length ?? 0} new issue(s), ${res.data?.droppedCovers.length ?? 0} cover(s) dropped.`);
      }
    } finally {
      setMutating(false);
    }
  }

  async function handleApplyWhatIf(changes: RosterChange[]) {
    if (!snapshot) return;
    setMutating(true);
    try {
      let curVersion = snapshot.version;
      for (const ch of changes) {
        if (ch.type !== 'LEAVE') continue;
        const res = await submitRosterChange({
          rosterId: snapshot.rosterId,
          baseVersion: curVersion,
          requestId: `wi-${Date.now()}-${Math.random()}`,
          reason: ch.reason ?? 'Applied from What-If simulator',
          action: { kind: 'ADD_LEAVE', employeeId: ch.leave.employeeId, date: ch.leave.date, leaveType: ch.leave.type },
        });
        if (!res.ok || !res.data) {
          toast(res.errorMessage || 'Failed applying What-If scenario', 'error');
          return;
        }
        curVersion = res.data.version;
      }
      setWhatIfMode(false);
      setWhatIfResult(null);
      await refreshAfterMutation();
      toast(`Applied What-If scenario -> v${curVersion}`);
    } finally {
      setMutating(false);
    }
  }

  async function handlePublish() {
    if (!snapshot) return;
    setMutating(true);
    try {
      const res = await submitRosterChange({
        rosterId: snapshot.rosterId,
        baseVersion: snapshot.version,
        requestId: `pub-${Date.now()}`,
        reason: 'Published roster after reviewing warnings',
        action: { kind: 'PUBLISH' },
      });
      if (!res.ok) {
        toast(res.errorMessage || 'Publish failed', 'error');
      } else {
        setPublishOpen(false);
        setAckWarnings(false);
        await refreshAfterMutation();
        toast(`Published ${month} (v${res.data?.version}).`);
      }
    } finally {
      setMutating(false);
    }
  }

  // Filter employees and heatmap rows cleanly for all 5 views
  const filtered = useMemo(() => {
    if (!snapshot) return null;
    const ds = snapshot.dataset;
    const c = new Ctx(ds);
    const activeEmps = c.activeEmployees;
    const activePods = ds.pods.filter(p => p.active !== false);
    const activeBrands = ds.brands.filter(b => b.active !== false);
    const activeProcs = c.activeProcesses;

    const effFilter =
      view === 'pod'
        ? filterId || activePods[0]?.id || ''
        : view === 'brand'
        ? filterId || activeBrands[0]?.id || ''
        : view === 'process'
        ? filterId || activeProcs[0]?.id || ''
        : view === 'employee'
        ? filterId || activeEmps[0]?.id || ''
        : '';

    let employees = activeEmps;
    let heatRows = snapshot.coverageRows;
    const coveringIds = new Set<string>();
    let brandContextId: string | undefined;

    if (view === 'pod' && effFilter) {
      employees = activeEmps.filter(e => e.podId === effFilter);
      const empSet = new Set(employees.map(e => e.id));
      const procIds = new Set(ds.assignments.filter(a => empSet.has(a.employeeId)).map(a => a.processId));
      heatRows = snapshot.coverageRows.filter(r => procIds.has(r.processId));
    } else if (view === 'brand' && effFilter) {
      brandContextId = effFilter;
      const bProcIds = new Set(activeProcs.filter(p => p.brandId === effFilter).map(p => p.id));
      const assignedIds = new Set(ds.assignments.filter(a => bProcIds.has(a.processId)).map(a => a.employeeId));
      for (const cv of snapshot.roster.covers) {
        if (bProcIds.has(cv.processId) && !assignedIds.has(cv.employeeId)) coveringIds.add(cv.employeeId);
      }
      employees = activeEmps.filter(e => assignedIds.has(e.id) || coveringIds.has(e.id));
      heatRows = snapshot.coverageRows.filter(r => r.brandId === effFilter);
    } else if (view === 'process' && effFilter) {
      const assignedIds = new Set(ds.assignments.filter(a => a.processId === effFilter).map(a => a.employeeId));
      for (const cv of snapshot.roster.covers) {
        if (cv.processId === effFilter && !assignedIds.has(cv.employeeId)) coveringIds.add(cv.employeeId);
      }
      employees = activeEmps.filter(e => assignedIds.has(e.id) || coveringIds.has(e.id));
      heatRows = snapshot.coverageRows.filter(r => r.processId === effFilter);
    } else if (view === 'employee' && effFilter) {
      const procIds = new Set(ds.assignments.filter(a => a.employeeId === effFilter).map(a => a.processId));
      heatRows = snapshot.coverageRows.filter(r => procIds.has(r.processId));
    }

    return { employees, heatRows, coveringIds, brandContextId, effFilter, activePods, activeBrands, activeProcs, activeEmps, ctx: c };
  }, [snapshot, view, filterId]);

  const errorCount = snapshot?.issues.filter(i => i.severity === 'ERROR').length ?? 0;
  const warningCount = snapshot?.issues.filter(i => i.severity === 'WARNING').length ?? 0;

  return (
    <div className="space-y-4">
      {/* 5.1 Header & Controls */}
      <Card className="flex flex-wrap items-center justify-between gap-3 p-3.5">
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="secondary" onClick={() => setMonth(shiftMonth(month, -1))} title="Previous month">
            <ChevronLeft className="h-4 w-4" />
          </Button>
          <span className="min-w-[84px] text-center font-mono text-sm font-semibold text-slate-900">{month}</span>
          <Button size="sm" variant="secondary" onClick={() => setMonth(shiftMonth(month, 1))} title="Next month">
            <ChevronRight className="h-4 w-4" />
          </Button>

          {snapshot ? (
            <div className="ml-2 flex flex-wrap items-center gap-1.5">
              <Badge tone={snapshot.status === 'PUBLISHED' ? 'success' : 'warning'}>
                {snapshot.status === 'PUBLISHED' ? `Published v${snapshot.version}` : `Draft v${snapshot.version}`}
              </Badge>
              {snapshot.staleSince && <Badge tone="warning">Stale</Badge>}
              <Badge tone={errorCount ? 'danger' : 'success'}>{errorCount} errors</Badge>
              <Badge tone="neutral">{warningCount} warnings</Badge>
              <Badge tone="info">
                {snapshot.validationSource === 'edge-function' ? 'Validated by Edge Fn' : 'Validated by shared engine'}
              </Badge>
            </div>
          ) : (
            <Badge tone="neutral" className="ml-2">No roster for {month}</Badge>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {snapshot && (
            <>
              <Button
                size="sm"
                variant={whatIfMode ? 'primary' : 'secondary'}
                onClick={() => {
                  setWhatIfMode(v => !v);
                  if (whatIfMode) setWhatIfResult(null);
                }}
              >
                <FlaskConical className="h-3.5 w-3.5" /> What-If
              </Button>
              <Button
                size="sm"
                variant="secondary"
                onClick={() => {
                  setLeavePrefill(null);
                  setLeaveOpen(true);
                }}
              >
                <CalendarPlus className="h-3.5 w-3.5" /> Add Leave
              </Button>
              <Button size="sm" variant="secondary" onClick={() => rosterQuery.refetch()} disabled={rosterQuery.isFetching}>
                <RefreshCw className={`h-3.5 w-3.5 ${rosterQuery.isFetching ? 'animate-spin' : ''}`} /> Re-validate
              </Button>
            </>
          )}
          {snapshot?.status === 'PUBLISHED' ? (
            <Badge tone="success">
              <Lock className="h-3 w-3" /> Published
            </Badge>
          ) : snapshot ? (
            <>
              <Button size="sm" variant="secondary" onClick={() => setRegenConfirm(true)} disabled={generating}>
                <Sparkles className="h-3.5 w-3.5" /> {generating ? 'Generating...' : 'Regenerate'}
              </Button>
              <Button
                size="sm"
                variant="primary"
                disabled={errorCount > 0 || Boolean(snapshot.staleSince) || mutating}
                onClick={() => {
                  setAckWarnings(false);
                  setPublishOpen(true);
                }}
                title={
                  errorCount > 0
                    ? `${errorCount} error(s) must be resolved before publishing`
                    : snapshot.staleSince
                    ? 'Roster is stale — regenerate or re-validate first'
                    : 'Publish this roster'
                }
              >
                Publish
              </Button>
            </>
          ) : (
            <Button size="sm" onClick={runGenerate} disabled={generating}>
              <Sparkles className="h-3.5 w-3.5" /> {generating ? 'Generating...' : 'Generate Roster'}
            </Button>
          )}
        </div>
      </Card>

      {/* 6.4 What-If Simulator Panel */}
      {snapshot && whatIfMode && (
        <WhatIfPanel
          snapshot={snapshot}
          result={whatIfResult}
          onResult={setWhatIfResult}
          onDiscard={() => {
            setWhatIfMode(false);
            setWhatIfResult(null);
          }}
          onApplyForReal={handleApplyWhatIf}
        />
      )}

      {/* Generate result summary card */}
      {lastGenResult && (
        <Card className="border-emerald-200 bg-emerald-50/70 p-3.5 text-xs text-emerald-950">
          <div className="flex items-center justify-between">
            <strong>
              Generated {lastGenResult.month} Draft v{lastGenResult.version}
              {lastGenResult.partial ? ' (partial: best found within time budget)' : ''}
            </strong>
            <button onClick={() => setLastGenResult(null)} className="text-emerald-700 hover:underline cursor-pointer">
              Dismiss
            </button>
          </div>
          <div className="mt-1 flex flex-wrap gap-3">
            <span>Errors: {lastGenResult.counts.errors}</span>
            <span>Warnings: {lastGenResult.counts.warnings}</span>
            <span>Covers: {lastGenResult.counts.coversUsed}</span>
            <span>
              Baseline → Best covers: {lastGenResult.baselineScore.coversUsed} → {lastGenResult.bestScore.coversUsed} ({lastGenResult.runsCompleted} runs)
            </span>
          </div>
        </Card>
      )}

      {rosterQuery.isLoading && !snapshot ? (
        <RosterSkeleton />
      ) : (
      <StateView loading={false} error={rosterQuery.error} onRetry={() => rosterQuery.refetch()}>
        {!snapshot ? (
          <Card className="mx-auto max-w-xl p-8 text-center">
            <h2 className="text-lg font-semibold text-slate-900">No roster generated for {month}</h2>
            <p className="mt-1 text-sm text-slate-500">
              Generate a monthly draft from your current rules, assignments, leaves, and previous month carry-in history.
            </p>
            {preflightQuery.data && (
              <div className="mt-4 grid grid-cols-2 gap-2 rounded-md border border-slate-200 bg-slate-50 p-3 text-left text-xs">
                <div><strong>Employees:</strong> {preflightQuery.data.activeEmployees} active</div>
                <div><strong>Processes:</strong> {preflightQuery.data.activeProcesses} active</div>
                <div><strong>Holidays in {month}:</strong> {preflightQuery.data.holidaysInMonth.length}</div>
                <div>
                  <strong>Carry-in ({preflightQuery.data.prevMonth}):</strong>{' '}
                  {preflightQuery.data.hasPrevMonthPublished ? (
                    <span className="text-emerald-700">Available</span>
                  ) : (
                    <span className="text-amber-700">None (first week assumed OK)</span>
                  )}
                </div>
              </div>
            )}
            <Button className="mt-5" onClick={runGenerate} disabled={generating}>
              <Sparkles className="h-4 w-4" /> {generating ? 'Generating...' : `Generate ${month} Roster`}
            </Button>
          </Card>
        ) : (
          filtered && (
            <>
              {/* Published / Info notice */}
              {snapshot.status === 'PUBLISHED' && (
                <div className="flex items-center gap-2 rounded-md border border-emerald-200 bg-emerald-50 px-3.5 py-2 text-xs text-emerald-900">
                  <Lock className="h-3.5 w-3.5 shrink-0" />
                  This roster is <strong>PUBLISHED</strong> and locked against regeneration. Changes go through the leave/edit workflow in Phase 6.
                </div>
              )}
              {!snapshot.hasPrevHistory && (
                <div className="flex items-center gap-2 rounded-md border border-blue-200 bg-blue-50 px-3.5 py-2 text-xs text-blue-900">
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                  No published roster found for {shiftMonth(month, -1)}; cross-month streak and first-week checks are assumed OK.
                </div>
              )}

              {/* 5.5 View Selector + Filter Dropdown + 7.2 CSV Export */}
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-1 rounded-lg border border-slate-200 bg-white p-1">
                  {(['company', 'pod', 'brand', 'process', 'employee', 'fairness'] as const).map(v => (
                    <button
                      key={v}
                      onClick={() => updateParam({ view: v, filter: null })}
                      className={`rounded-md px-3 py-1.5 text-xs font-medium capitalize transition-colors cursor-pointer ${
                        view === v ? 'bg-slate-900 text-white' : 'text-slate-600 hover:bg-slate-100'
                      }`}
                    >
                      {v}
                    </button>
                  ))}
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {view !== 'company' && view !== 'fairness' && (
                    <Select
                      value={filtered.effFilter}
                      onChange={e => updateParam({ filter: e.target.value })}
                      className="w-60 py-1.5 text-xs"
                    >
                      {view === 'pod' && filtered.activePods.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
                      {view === 'brand' && filtered.activeBrands.map(b => <option key={b.id} value={b.id}>{b.name}</option>)}
                      {view === 'process' && filtered.activeProcs.map(p => <option key={p.id} value={p.id}>{filtered.ctx.label(p)}</option>)}
                      {view === 'employee' && filtered.activeEmps.map(e => <option key={e.id} value={e.id}>{e.name}</option>)}
                    </Select>
                  )}

                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                      const next = density === 'compact' ? 'comfortable' : 'compact';
                      setDensity(next);
                      localStorage.setItem('sr-density', next);
                    }}
                    title="Toggle grid row density"
                  >
                    {density === 'compact' ? 'Comfort' : 'Compact'}
                  </Button>
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() => {
                      if (view === 'fairness') exportFairnessCsv(snapshot);
                      else exportRosterGridCsv(snapshot, filtered.employees);
                      toast('Exported CSV file for this view.');
                    }}
                  >
                    <Download className="h-3.5 w-3.5" /> Export CSV
                  </Button>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                      exportCoverageCsv(snapshot, filtered.heatRows);
                      exportIssuesCsv(snapshot);
                      toast('Exported Coverage & Issues CSV files.');
                    }}
                    title="Export coverage matrix and issues list as CSV"
                  >
                    + Cov/Issues
                  </Button>
                </div>
              </div>

              {/* Always-visible Legend */}
              <RosterLegend />

              {/* Main 2-column layout: Grids/Calendar + Collapsible ConflictsPanel */}
              <div className="flex items-start gap-4">
                <div className="min-w-0 flex-1 space-y-5">
                  {/* Extra Context Card for Pod / Brand / Process */}
                  {view === 'pod' && (
                    <Card className="flex flex-wrap gap-3 p-3 text-xs text-slate-700">
                      <span><strong>Pod Members:</strong> {filtered.employees.length}</span>
                      <span><strong>Processes Touched:</strong> {filtered.heatRows.length}</span>
                      <span><strong>Gap Cells:</strong> {filtered.heatRows.reduce((a, r) => a + r.gapCount, 0)}</span>
                    </Card>
                  )}
                  {view === 'brand' && (
                    <Card className="flex flex-wrap gap-3 p-3 text-xs text-slate-700">
                      <span><strong>Assigned + Covers Shown:</strong> {filtered.employees.length} ({filtered.coveringIds.size} stand-in cover(s))</span>
                      <span><strong>Processes:</strong> {filtered.heatRows.length}</span>
                      <span><strong>Staffing Type:</strong> {filtered.employees.length - filtered.coveringIds.size === 1 ? 'Single-owner' : 'Multi-employee'}</span>
                    </Card>
                  )}
                  {view === 'process' && filtered.heatRows[0] && (
                    <Card className="flex flex-wrap gap-3 p-3 text-xs text-slate-700">
                      <span><strong>{filtered.heatRows[0].label}</strong></span>
                      <span><strong>Calendar:</strong> {filtered.heatRows[0].calendar}</span>
                      <span><strong>Person-days needed:</strong> {filtered.heatRows[0].days.reduce((a, d) => a + d.required, 0)}</span>
                      <span><strong>Person-days covered:</strong> {filtered.heatRows[0].days.reduce((a, d) => a + d.have, 0)}</span>
                    </Card>
                  )}

                  {/* Employee Calendar vs Fairness vs Grid */}
                  {view === 'fairness' ? (
                    <FairnessPanel
                      report={whatIfMode && whatIfResult ? whatIfResult.fairnessAfter : snapshot.fairness}
                      onSelectEmployee={eid => updateParam({ view: 'employee', filter: eid })}
                    />
                  ) : view === 'employee' ? (
                    <EmployeeCalendar
                      snapshot={snapshot}
                      employeeId={filtered.effFilter}
                      selectedCell={selectedCell}
                      highlightedCell={highlightedCell}
                      onSelectCell={(eid, d) => updateParam({ cell: `emp:${eid}:${d}` })}
                    />
                  ) : (
                    <RosterGrid
                      snapshot={snapshot}
                      employees={filtered.employees}
                      coveringIds={filtered.coveringIds}
                      brandContextId={filtered.brandContextId}
                      selectedCell={selectedCell}
                      highlightedCell={highlightedCell}
                      density={density}
                      onSelectCell={(eid, d) => updateParam({ cell: `emp:${eid}:${d}` })}
                    />
                  )}

                  {/* Coverage Heatmap */}
                  <CoverageHeatmap
                    snapshot={snapshot}
                    rows={filtered.heatRows}
                    gapsOnly={gapsOnly}
                    onToggleGapsOnly={v => updateParam({ gapsOnly: v ? '1' : null })}
                    selectedCell={selectedCell}
                    highlightedCell={highlightedCell}
                    onSelectProcCell={(pid, d) => updateParam({ cell: `proc:${pid}:${d}` })}
                  />
                </div>

                {/* 5.4 Collapsible Conflicts Panel */}
                <ConflictsPanel
                  snapshot={snapshot}
                  selectedIssueId={selectedIssueId}
                  selectedCell={selectedCell}
                  onJumpToIssue={handleJumpToIssue}
                  onApplySuggestion={handleApplySuggestion}
                  applying={mutating}
                />
              </div>
            </>
          )
        )}
      </StateView>
      )}

      {snapshot && selectedCell && (
        <DetailDrawer
          snapshot={snapshot}
          selectedCell={selectedCell}
          onClose={() => updateParam({ cell: null, issue: null })}
          onSaveManualEdit={handleSaveManualEdit}
          onApplySuggestion={handleApplySuggestion}
          onOpenLeaveFor={(eid, d) => {
            setLeavePrefill({ employeeId: eid, date: d });
            setLeaveOpen(true);
          }}
          busy={mutating}
        />
      )}

      {snapshot && (
        <LeaveModal
          open={leaveOpen}
          snapshot={snapshot}
          prefill={leavePrefill}
          busy={mutating}
          onClose={() => setLeaveOpen(false)}
          onSubmit={handleSubmitLeave}
        />
      )}

      {snapshot && publishOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4">
          <div className="w-full max-w-md rounded-lg border border-slate-200 bg-white p-5 shadow-xl">
            <h3 className="text-base font-semibold text-slate-900">Publish {month} Roster (v{snapshot.version})?</h3>
            <div className="mt-3 space-y-2 text-xs text-slate-700">
              <div><strong>Errors:</strong> <span className="text-emerald-700 font-semibold">0</span></div>
              <div><strong>Warnings:</strong> {warningCount}</div>
              <div><strong>Covers awaiting review:</strong> {snapshot.roster.covers.length}</div>
            </div>
            <label className="mt-4 flex items-start gap-2 text-xs text-slate-700 cursor-pointer">
              <input type="checkbox" checked={ackWarnings} onChange={e => setAckWarnings(e.target.checked)} className="mt-0.5" />
              <span>I have reviewed the {warningCount} warning(s) and {snapshot.roster.covers.length} backup cover booking(s).</span>
            </label>
            <div className="mt-5 flex justify-end gap-2">
              <Button variant="secondary" onClick={() => setPublishOpen(false)} disabled={mutating}>Cancel</Button>
              <Button disabled={!ackWarnings || mutating} onClick={handlePublish}>
                {mutating ? 'Publishing...' : 'Confirm Publish'}
              </Button>
            </div>
          </div>
        </div>
      )}

      <ConfirmDialog
        open={regenConfirm}
        title={`Regenerate ${month} draft?`}
        description="Any manual edits or leaves added to the current draft change log will be discarded in the new draft. The previous draft will be kept as archived."
        confirmLabel="Regenerate Draft"
        busy={generating}
        onConfirm={runGenerate}
        onCancel={() => setRegenConfirm(false)}
      />
    </div>
  );
}
