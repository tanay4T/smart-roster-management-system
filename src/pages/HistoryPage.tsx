import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Download, RotateCcw } from 'lucide-react';
import { useState } from 'react';
import { useMonthParam } from '../components/Layout';
import { Badge, Button, Card, Input, StateView, useToast } from '../components/ui';
import { useRosterData } from '../hooks/useRosterData';
import { fetchRosterHistory, submitRosterChange } from '../lib/operations-api';

export function HistoryPage() {
  const [month] = useMonthParam();
  const qc = useQueryClient();
  const { toast } = useToast();
  const [tab, setTab] = useState<'versions' | 'changes' | 'audit'>('versions');
  const [actionFilter, setActionFilter] = useState('');
  const [revertingId, setRevertingId] = useState<string | null>(null);

  const rosterQuery = useRosterData(month);
  const rosterId = rosterQuery.data?.rosterId;
  const activeVersion = rosterQuery.data?.version ?? 1;

  const historyQuery = useQuery({
    queryKey: ['roster-history', rosterId],
    queryFn: () => fetchRosterHistory(rosterId!),
    enabled: Boolean(rosterId),
  });

  async function handleRevert(changeId: string, label: string) {
    if (!rosterId) return;
    setRevertingId(changeId);
    try {
      const res = await submitRosterChange({
        rosterId,
        baseVersion: activeVersion,
        requestId: `revert-${changeId}-${Date.now()}`,
        reason: `Reverted: ${label}`,
        action: { kind: 'REVERT_CHANGE', changeId },
      });
      if (!res.ok) {
        toast(res.errorMessage || 'Revert failed', 'error');
      } else {
        await qc.invalidateQueries();
        toast(`Reverted cleanly -> v${res.data?.version}`);
      }
    } finally {
      setRevertingId(null);
    }
  }

  function exportAuditCsv() {
    const rows = historyQuery.data?.audit ?? [];
    const header = 'Timestamp,Action,Actor,BeforeErrors,AfterErrors\n';
    const body = rows
      .map(
        a =>
          `"${a.createdAt}","${a.action}","${a.actor}","${a.beforeSummary?.errors ?? ''}","${a.afterSummary?.errors ?? ''}"`,
      )
      .join('\n');
    const blob = new Blob([header + body], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `roster-audit-${month}.csv`;
    link.click();
    URL.revokeObjectURL(url);
  }

  const filteredAudit = (historyQuery.data?.audit ?? []).filter(
    a => !actionFilter || a.action.toLowerCase().includes(actionFilter.toLowerCase()) || a.actor.toLowerCase().includes(actionFilter.toLowerCase()),
  );

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-slate-900">Version History & Audit Log ({month})</h1>
          <p className="text-sm text-slate-500">
            Every change creates a new immutable version snapshot. Reverts deactivate log rows instead of rewriting history.
          </p>
        </div>
        <div className="flex flex-wrap gap-1.5">
          {(['versions', 'changes', 'audit'] as const).map(t => (
            <Button key={t} size="sm" variant={tab === t ? 'primary' : 'secondary'} onClick={() => setTab(t)}>
              {t === 'versions' ? 'Versions' : t === 'changes' ? 'Change Log' : 'Audit Log'}
            </Button>
          ))}
        </div>
      </div>

      <StateView
        loading={rosterQuery.isLoading || historyQuery.isLoading}
        error={rosterQuery.error || historyQuery.error}
        empty={!rosterId}
        emptyText={`No roster generated for ${month} yet.`}
      >
        {historyQuery.data && tab === 'versions' && (
          <div className="space-y-2.5">
            {historyQuery.data.versions.map(v => (
              <Card key={v.id} className="flex flex-wrap items-center justify-between gap-3 p-4">
                <div>
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-sm font-bold text-slate-900">v{v.version}</span>
                    {v.version === activeVersion && <Badge tone="info">Latest</Badge>}
                    <span className="text-sm font-medium text-slate-800">{v.reason}</span>
                  </div>
                  <div className="mt-1 text-xs text-slate-500">
                    {new Date(v.createdAt).toLocaleString()} · by {v.createdBy}
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <Badge tone={v.errorCount ? 'danger' : 'success'}>{v.errorCount} errors</Badge>
                  <Badge tone="neutral">{v.warningCount} warnings</Badge>
                </div>
              </Card>
            ))}
          </div>
        )}

        {historyQuery.data && tab === 'changes' && (
          <div className="space-y-2.5">
            {historyQuery.data.changes.length === 0 ? (
              <Card className="p-6 text-center text-sm text-slate-500">No changes logged on top of the base roster yet.</Card>
            ) : (
              historyQuery.data.changes.map(ch => (
                <Card key={ch.id} className="flex flex-wrap items-center justify-between gap-3 p-4">
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-xs text-slate-500">#{ch.seq}</span>
                      <Badge tone={ch.active ? 'info' : 'neutral'}>{ch.type}</Badge>
                      {!ch.active && <Badge tone="warning">Reverted / Inactive</Badge>}
                      <span className="text-sm font-medium text-slate-800">{ch.reason || ch.type}</span>
                    </div>
                    <div className="mt-1 text-xs text-slate-500">{new Date(ch.createdAt).toLocaleString()}</div>
                  </div>
                  {ch.active && (
                    <Button
                      size="sm"
                      variant="secondary"
                      disabled={revertingId === ch.id}
                      onClick={() => handleRevert(ch.id, ch.reason || ch.type)}
                    >
                      <RotateCcw className="h-3.5 w-3.5" /> {revertingId === ch.id ? 'Reverting...' : 'Revert'}
                    </Button>
                  )}
                </Card>
              ))
            )}
          </div>
        )}

        {historyQuery.data && tab === 'audit' && (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Input
                value={actionFilter}
                onChange={e => setActionFilter(e.target.value)}
                placeholder="Filter by action or actor..."
                className="max-w-xs"
              />
              <Button size="sm" variant="secondary" onClick={exportAuditCsv}>
                <Download className="h-3.5 w-3.5" /> Export CSV
              </Button>
            </div>
            <Card className="divide-y divide-slate-100">
              {filteredAudit.map(a => (
                <div key={a.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-xs">
                  <div>
                    <Badge tone="neutral">{a.action}</Badge>
                    <span className="ml-2 text-slate-700">by <strong>{a.actor}</strong></span>
                    <span className="ml-2 text-slate-400">{new Date(a.createdAt).toLocaleString()}</span>
                  </div>
                  <div className="font-mono text-slate-600">
                    {a.beforeSummary?.errors ?? '—'} → {a.afterSummary?.errors ?? '—'} errors
                  </div>
                </div>
              ))}
            </Card>
          </div>
        )}
      </StateView>
    </div>
  );
}
