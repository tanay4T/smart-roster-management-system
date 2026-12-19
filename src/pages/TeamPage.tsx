import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { ColumnDef } from '@tanstack/react-table';
import { Plus, RotateCcw, ShieldCheck, Trash2, Edit3 } from 'lucide-react';
import { useMemo, useState } from 'react';
import {
  Badge,
  Button,
  Card,
  ConfirmDialog,
  DataTable,
  Input,
  Select,
  SlideOver,
  StateView,
  useToast,
} from '../components/ui';
import { DAY, type Employee, type Pod } from '../engine';
import {
  createEmployee,
  createPod,
  fetchDataset,
  getEmployeeImpact,
  removeOrArchiveEmployee,
  removeOrArchivePod,
  updateEmployee,
  updatePod,
  type DeleteImpact,
} from '../lib/api';

export function TeamPage() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [tab, setTab] = useState<'employees' | 'pods'>('employees');
  const [podFilter, setPodFilter] = useState<string>('ALL');
  const [showArchived, setShowArchived] = useState(false);

  const { data, isLoading, error, refetch } = useQuery({ queryKey: ['dataset'], queryFn: fetchDataset });

  // Employee slide-over state
  const [empDrawer, setEmpDrawer] = useState<{ open: boolean; editing?: Employee }>({ open: false });
  const [empName, setEmpName] = useState('');
  const [empPod, setEmpPod] = useState('');
  const [empLead, setEmpLead] = useState(false);
  const [empFixedOff, setEmpFixedOff] = useState<string>('');
  const [empPrefOff, setEmpPrefOff] = useState<string>('');
  const [savingEmp, setSavingEmp] = useState(false);

  // Pod slide-over state
  const [podDrawer, setPodDrawer] = useState<{ open: boolean; editing?: Pod }>({ open: false });
  const [podName, setPodName] = useState('');
  const [podLeadId, setPodLeadId] = useState('');
  const [savingPod, setSavingPod] = useState(false);

  // Confirm delete/archive dialog state
  const [confirmState, setConfirmState] = useState<{
    open: boolean;
    kind: 'employee' | 'pod';
    id: string;
    name: string;
    impact?: DeleteImpact;
    podMembers?: number;
  } | null>(null);
  const [deleting, setDeleting] = useState(false);

  const activePods = useMemo(() => (data?.pods ?? []).filter(p => p.active !== false), [data]);
  const podMap = useMemo(() => new Map((data?.pods ?? []).map(p => [p.id, p])), [data]);
  const procCountByEmp = useMemo(() => {
    const m = new Map<string, number>();
    const activeProcs = new Set((data?.processes ?? []).filter(p => p.active !== false).map(p => p.id));
    for (const a of data?.assignments ?? []) {
      if (activeProcs.has(a.processId)) m.set(a.employeeId, (m.get(a.employeeId) || 0) + 1);
    }
    return m;
  }, [data]);

  const filteredEmployees = useMemo(() => {
    return (data?.employees ?? []).filter(e => {
      if (!showArchived && e.active === false) return false;
      if (podFilter !== 'ALL' && e.podId !== podFilter) return false;
      return true;
    });
  }, [data, podFilter, showArchived]);

  function openNewEmp() {
    setEmpName('');
    setEmpPod(activePods[0]?.id ?? '');
    setEmpLead(false);
    setEmpFixedOff('');
    setEmpPrefOff('');
    setEmpDrawer({ open: true });
  }

  function openEditEmp(e: Employee) {
    setEmpName(e.name);
    setEmpPod(e.podId);
    setEmpLead(e.isLead);
    setEmpFixedOff(e.fixedWeeklyOff !== undefined ? String(e.fixedWeeklyOff) : '');
    setEmpPrefOff(e.preferredOff !== undefined ? String(e.preferredOff) : '');
    setEmpDrawer({ open: true, editing: e });
  }

  async function saveEmp(ev: React.FormEvent) {
    ev.preventDefault();
    const trimmed = empName.trim();
    if (!trimmed) return toast('Employee name is required.', 'error');
    const dup = (data?.employees ?? []).some(
      e => e.active !== false && e.id !== empDrawer.editing?.id && e.name.toLowerCase() === trimmed.toLowerCase(),
    );
    if (dup) return toast(`An active employee named "${trimmed}" already exists.`, 'error');
    setSavingEmp(true);
    try {
      const payload = {
        name: trimmed,
        podId: empPod,
        isLead: empLead,
        fixedWeeklyOff: empFixedOff === '' ? undefined : Number(empFixedOff),
        preferredOff: empPrefOff === '' ? undefined : Number(empPrefOff),
      };
      if (empDrawer.editing) {
        await updateEmployee(empDrawer.editing.id, payload);
        toast(`Updated ${trimmed}`);
      } else {
        await createEmployee(payload);
        toast(`Added ${trimmed}`);
      }
      await qc.invalidateQueries();
      setEmpDrawer({ open: false });
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Save failed', 'error');
    } finally {
      setSavingEmp(false);
    }
  }

  async function promptDeleteEmp(e: Employee) {
    try {
      const impact = await getEmployeeImpact(e.id, procCountByEmp.get(e.id) || 0);
      setConfirmState({ open: true, kind: 'employee', id: e.id, name: e.name, impact });
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Could not inspect impact', 'error');
    }
  }

  function openNewPod() {
    setPodName('');
    setPodLeadId('');
    setPodDrawer({ open: true });
  }

  function openEditPod(p: Pod) {
    setPodName(p.name);
    setPodLeadId(p.leadId || '');
    setPodDrawer({ open: true, editing: p });
  }

  async function savePod(ev: React.FormEvent) {
    ev.preventDefault();
    const trimmed = podName.trim();
    if (!trimmed) return toast('Pod name is required.', 'error');
    const dup = (data?.pods ?? []).some(
      p => p.active !== false && p.id !== podDrawer.editing?.id && p.name.toLowerCase() === trimmed.toLowerCase(),
    );
    if (dup) return toast(`Pod "${trimmed}" already exists.`, 'error');
    setSavingPod(true);
    try {
      if (podDrawer.editing) {
        await updatePod(podDrawer.editing.id, { name: trimmed, leadId: podLeadId || null });
        toast(`Updated ${trimmed}`);
      } else {
        await createPod(trimmed);
        toast(`Added ${trimmed}`);
      }
      await qc.invalidateQueries();
      setPodDrawer({ open: false });
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Save failed', 'error');
    } finally {
      setSavingPod(false);
    }
  }

  async function handleConfirmDelete() {
    if (!confirmState) return;
    setDeleting(true);
    try {
      if (confirmState.kind === 'employee') {
        const res = await removeOrArchiveEmployee(confirmState.id, Boolean(confirmState.impact?.canHardDelete));
        toast(`${confirmState.name} ${res === 'deleted' ? 'deleted' : 'archived'}.`);
      } else {
        const res = await removeOrArchivePod(confirmState.id, confirmState.podMembers ?? 1);
        toast(`${confirmState.name} ${res === 'deleted' ? 'deleted' : 'archived'}.`);
      }
      await qc.invalidateQueries();
      setConfirmState(null);
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Action failed', 'error');
    } finally {
      setDeleting(false);
    }
  }

  const empColumns = useMemo<ColumnDef<Employee, unknown>[]>(
    () => [
      {
        accessorKey: 'name',
        header: 'Employee',
        cell: ({ row }) => {
          const e = row.original;
          return (
            <div className="flex items-center gap-2">
              <span className={`font-medium ${e.active === false ? 'line-through text-slate-400' : 'text-slate-900'}`}>
                {e.name}
              </span>
              {e.isLead && (
                <Badge tone="info">
                  <ShieldCheck className="h-3 w-3" /> Pod Lead
                </Badge>
              )}
              {e.active === false && <Badge tone="neutral">Archived</Badge>}
            </div>
          );
        },
      },
      {
        id: 'pod',
        accessorFn: r => podMap.get(r.podId)?.name ?? r.podId,
        header: 'Pod',
      },
      {
        id: 'weeklyOff',
        header: 'Weekly Off Pattern',
        cell: ({ row }) => {
          const e = row.original;
          return (
            <div className="flex flex-wrap items-center gap-1.5">
              {e.fixedWeeklyOff !== undefined ? (
                <Badge tone="warning">Fixed: {DAY[e.fixedWeeklyOff]}</Badge>
              ) : (
                <Badge tone="neutral">Flexible</Badge>
              )}
              {e.preferredOff !== undefined && (
                <span className="text-xs text-slate-500">Prefers {DAY[e.preferredOff]}</span>
              )}
            </div>
          );
        },
      },
      {
        id: 'assigned',
        accessorFn: r => procCountByEmp.get(r.id) || 0,
        header: 'Processes',
        cell: ({ row }) => <span className="font-mono text-xs">{procCountByEmp.get(row.original.id) || 0}</span>,
      },
      {
        id: 'actions',
        header: '',
        enableSorting: false,
        cell: ({ row }) => {
          const e = row.original;
          return (
            <div className="flex justify-end gap-1">
              {e.active === false ? (
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={async () => {
                    await updateEmployee(e.id, { active: true });
                    await qc.invalidateQueries();
                    toast(`Restored ${e.name}`);
                  }}
                >
                  <RotateCcw className="h-3 w-3" /> Restore
                </Button>
              ) : (
                <>
                  <Button size="sm" variant="ghost" onClick={() => openEditEmp(e)}>
                    <Edit3 className="h-3.5 w-3.5" />
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => promptDeleteEmp(e)}>
                    <Trash2 className="h-3.5 w-3.5 text-red-600" />
                  </Button>
                </>
              )}
            </div>
          );
        },
      },
    ],
    [podMap, procCountByEmp],
  );

  const podCandidates = useMemo(() => {
    if (!podDrawer.editing) return [];
    return (data?.employees ?? []).filter(e => e.active !== false && e.podId === podDrawer.editing!.id);
  }, [data, podDrawer]);

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-slate-900">Team & Pods</h1>
          <p className="text-sm text-slate-500">Manage employees, pod leads, and flexible vs. fixed weekly-off rules.</p>
        </div>
        <div className="flex items-center gap-2">
          <Button variant={tab === 'employees' ? 'primary' : 'secondary'} size="sm" onClick={() => setTab('employees')}>
            Employees ({(data?.employees ?? []).filter(e => e.active !== false).length})
          </Button>
          <Button variant={tab === 'pods' ? 'primary' : 'secondary'} size="sm" onClick={() => setTab('pods')}>
            Pods ({activePods.length})
          </Button>
          {tab === 'employees' ? (
            <Button size="sm" onClick={openNewEmp}>
              <Plus className="h-4 w-4" /> Add Employee
            </Button>
          ) : (
            <Button size="sm" onClick={openNewPod}>
              <Plus className="h-4 w-4" /> Add Pod
            </Button>
          )}
        </div>
      </div>

      <StateView loading={isLoading} error={error} empty={!data} onRetry={() => refetch()}>
        {tab === 'employees' ? (
          <DataTable
            data={filteredEmployees}
            columns={empColumns}
            searchPlaceholder="Search employees..."
            filterChips={
              <>
                <Button size="sm" variant={podFilter === 'ALL' ? 'primary' : 'secondary'} onClick={() => setPodFilter('ALL')}>
                  All Pods
                </Button>
                {activePods.map(p => (
                  <Button
                    key={p.id}
                    size="sm"
                    variant={podFilter === p.id ? 'primary' : 'secondary'}
                    onClick={() => setPodFilter(p.id)}
                  >
                    {p.name}
                  </Button>
                ))}
                <label className="ml-2 inline-flex items-center gap-1.5 text-xs text-slate-600 cursor-pointer">
                  <input type="checkbox" checked={showArchived} onChange={e => setShowArchived(e.target.checked)} />
                  Show archived
                </label>
              </>
            }
          />
        ) : (
          <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
            {(data?.pods ?? [])
              .filter(p => showArchived || p.active !== false)
              .map(pod => {
                const members = (data?.employees ?? []).filter(e => e.active !== false && e.podId === pod.id);
                const lead = members.find(e => e.id === pod.leadId);
                return (
                  <Card key={pod.id} className="p-4">
                    <div className="flex items-start justify-between">
                      <div>
                        <div className="font-semibold text-slate-900">{pod.name}</div>
                        <div className="mt-1 text-xs text-slate-500">
                          Lead: {lead ? lead.name : <span className="text-amber-700">Unassigned</span>} · {members.length} members
                        </div>
                      </div>
                      <div className="flex gap-1">
                        <Button size="sm" variant="ghost" onClick={() => openEditPod(pod)}>
                          <Edit3 className="h-3.5 w-3.5" />
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() =>
                            setConfirmState({
                              open: true,
                              kind: 'pod',
                              id: pod.id,
                              name: pod.name,
                              podMembers: members.length,
                              impact: {
                                usedInRosters: members.length,
                                assignedCount: members.length,
                                canHardDelete: members.length === 0,
                                summary:
                                  members.length === 0
                                    ? 'Pod has 0 members and will be permanently deleted.'
                                    : `Pod has ${members.length} active member(s) and will be archived.`,
                              },
                            })
                          }
                        >
                          <Trash2 className="h-3.5 w-3.5 text-red-600" />
                        </Button>
                      </div>
                    </div>
                  </Card>
                );
              })}
          </div>
        )}
      </StateView>

      {/* Employee Slide-Over */}
      <SlideOver
        open={empDrawer.open}
        title={empDrawer.editing ? `Edit ${empDrawer.editing.name}` : 'Add Employee'}
        onClose={() => setEmpDrawer({ open: false })}
      >
        <form onSubmit={saveEmp} className="space-y-4">
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-700">Full Name</label>
            <Input value={empName} onChange={e => setEmpName(e.target.value)} placeholder="e.g. Riya Kapoor" required />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-700">Pod</label>
            <Select value={empPod} onChange={e => setEmpPod(e.target.value)} required>
              {activePods.map(p => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </Select>
          </div>
          <label className="flex items-center gap-2 text-sm text-slate-700">
            <input type="checkbox" checked={empLead} onChange={e => setEmpLead(e.target.checked)} />
            Pod Lead (excluded from operator coverage unless configured)
          </label>
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-700">Weekly Off Mode</label>
            <Select value={empFixedOff} onChange={e => setEmpFixedOff(e.target.value)}>
              <option value="">Flexible (scheduler chooses safest day)</option>
              {DAY.map((label, idx) => (
                <option key={idx} value={String(idx)}>
                  Fixed on {label} (pinned off)
                </option>
              ))}
            </Select>
            <p className="mt-1 text-xs text-slate-500">Pinned offs are placed first, below mandatory client coverage.</p>
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-700">Preferred Off Day (soft tie-breaker)</label>
            <Select value={empPrefOff} onChange={e => setEmpPrefOff(e.target.value)}>
              <option value="">No preference</option>
              {DAY.map((label, idx) => (
                <option key={idx} value={String(idx)}>
                  {label}
                </option>
              ))}
            </Select>
          </div>
          <div className="flex justify-end gap-2 pt-3">
            <Button type="button" variant="secondary" onClick={() => setEmpDrawer({ open: false })}>
              Cancel
            </Button>
            <Button type="submit" disabled={savingEmp}>
              {savingEmp ? 'Saving...' : 'Save Employee'}
            </Button>
          </div>
        </form>
      </SlideOver>

      {/* Pod Slide-Over */}
      <SlideOver
        open={podDrawer.open}
        title={podDrawer.editing ? `Edit ${podDrawer.editing.name}` : 'Add Pod'}
        onClose={() => setPodDrawer({ open: false })}
      >
        <form onSubmit={savePod} className="space-y-4">
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-700">Pod Name</label>
            <Input value={podName} onChange={e => setPodName(e.target.value)} placeholder="e.g. Pod Foxtrot" required />
          </div>
          {podDrawer.editing && (
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700">Pod Lead (members of this pod only)</label>
              <Select value={podLeadId} onChange={e => setPodLeadId(e.target.value)}>
                <option value="">No lead assigned</option>
                {podCandidates.map(e => (
                  <option key={e.id} value={e.id}>
                    {e.name}
                  </option>
                ))}
              </Select>
            </div>
          )}
          <div className="flex justify-end gap-2 pt-3">
            <Button type="button" variant="secondary" onClick={() => setPodDrawer({ open: false })}>
              Cancel
            </Button>
            <Button type="submit" disabled={savingPod}>
              {savingPod ? 'Saving...' : 'Save Pod'}
            </Button>
          </div>
        </form>
      </SlideOver>

      <ConfirmDialog
        open={Boolean(confirmState?.open)}
        title={confirmState?.impact?.canHardDelete ? `Delete ${confirmState?.name}?` : `Archive ${confirmState?.name}?`}
        description="Review the impact before continuing."
        impactText={confirmState?.impact?.summary}
        confirmLabel={confirmState?.impact?.canHardDelete ? 'Delete' : 'Archive'}
        busy={deleting}
        onConfirm={handleConfirmDelete}
        onCancel={() => setConfirmState(null)}
      />
    </div>
  );
}
