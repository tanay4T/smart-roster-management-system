import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, UserPlus, X } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Badge, Button, Card, Input, Select, StateView, useToast } from '../components/ui';
import { addAssignment, assignEmployeeToBrand, fetchDataset, removeAssignment } from '../lib/api';

export function AssignmentsPage() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [view, setView] = useState<'brand' | 'employee'>('brand');
  const [search, setSearch] = useState('');
  const [bulkPick, setBulkPick] = useState<Record<string, string>>({});

  const { data, isLoading, error, refetch } = useQuery({ queryKey: ['dataset'], queryFn: fetchDataset });

  const activeEmps = useMemo(() => (data?.employees ?? []).filter(e => e.active !== false), [data]);
  const activeBrands = useMemo(() => (data?.brands ?? []).filter(b => b.active !== false), [data]);
  const activeProcs = useMemo(() => (data?.processes ?? []).filter(p => p.active !== false), [data]);
  const empById = useMemo(() => new Map(activeEmps.map(e => [e.id, e])), [activeEmps]);

  async function handleAdd(employeeId: string, processId: string) {
    try {
      await addAssignment(employeeId, processId);
      await qc.invalidateQueries();
      toast('Assignment added.');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed to assign', 'error');
    }
  }

  async function handleRemove(employeeId: string, processId: string, remainingCount: number) {
    try {
      await removeAssignment(employeeId, processId);
      await qc.invalidateQueries();
      if (remainingCount === 0) {
        toast('Removed last employee from process — coverage gap warning triggered.', 'info');
      } else {
        toast('Assignment removed.');
      }
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed to remove', 'error');
    }
  }

  async function handleAssignAll(brandId: string, procIds: string[]) {
    const empId = bulkPick[brandId];
    if (!empId) return toast('Pick an employee first.', 'error');
    try {
      await assignEmployeeToBrand(empId, procIds);
      await qc.invalidateQueries();
      toast(`Assigned ${empById.get(empId)?.name} to all ${procIds.length} process(es).`);
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Bulk assign failed', 'error');
    }
  }

  const filteredBrands = activeBrands.filter(b => !search || b.name.toLowerCase().includes(search.toLowerCase()));
  const filteredEmps = activeEmps.filter(e => !search || e.name.toLowerCase().includes(search.toLowerCase()));

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-slate-900">Assignments</h1>
          <p className="text-sm text-slate-500">Map employees to brand processes. Removing the last owner flags a warning without blocking.</p>
        </div>
        <div className="flex gap-2">
          <Button size="sm" variant={view === 'brand' ? 'primary' : 'secondary'} onClick={() => setView('brand')}>
            By Brand
          </Button>
          <Button size="sm" variant={view === 'employee' ? 'primary' : 'secondary'} onClick={() => setView('employee')}>
            By Employee
          </Button>
        </div>
      </div>

      <Input
        value={search}
        onChange={e => setSearch(e.target.value)}
        placeholder={view === 'brand' ? 'Filter brands...' : 'Filter employees...'}
        className="max-w-xs"
      />

      <StateView loading={isLoading} error={error} empty={!data} onRetry={() => refetch()}>
        {view === 'brand' ? (
          <div className="space-y-4">
            {filteredBrands.map(brand => {
              const procs = activeProcs.filter(p => p.brandId === brand.id);
              const procIds = procs.map(p => p.id);
              return (
                <Card key={brand.id} className="p-4">
                  <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-3">
                    <div className="font-semibold text-slate-900">{brand.name}</div>
                    {procs.length > 0 && (
                      <div className="flex items-center gap-2">
                        <Select
                          value={bulkPick[brand.id] ?? ''}
                          onChange={e => setBulkPick(prev => ({ ...prev, [brand.id]: e.target.value }))}
                          className="w-48 py-1 text-xs"
                        >
                          <option value="">Assign person to all...</option>
                          {activeEmps
                            .filter(e => !e.isLead || data?.settings.leadsCountForCoverage)
                            .map(e => (
                              <option key={e.id} value={e.id}>
                                {e.name}
                              </option>
                            ))}
                        </Select>
                        <Button size="sm" variant="secondary" onClick={() => handleAssignAll(brand.id, procIds)}>
                          <UserPlus className="h-3.5 w-3.5" /> Assign All
                        </Button>
                      </div>
                    )}
                  </div>

                  <div className="mt-3 grid gap-3 md:grid-cols-2 lg:grid-cols-3">
                    {procs.map(proc => {
                      const assigned = (data?.assignments ?? [])
                        .filter(a => a.processId === proc.id)
                        .map(a => empById.get(a.employeeId))
                        .filter((e): e is NonNullable<typeof e> => Boolean(e));
                      const coverageStaff = assigned.filter(e => !e.isLead || data?.settings.leadsCountForCoverage);
                      const maxReq = Math.max(proc.minStaff, ...Object.values(proc.minStaffByWeekday ?? {}).map(Number));
                      const healthy = coverageStaff.length >= maxReq && maxReq > 0;
                      const unassignedCands = activeEmps.filter(e => !assigned.some(x => x.id === e.id));

                      return (
                        <div key={proc.id} className="rounded-md border border-slate-200 bg-slate-50/70 p-3">
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-sm font-medium text-slate-800">{proc.name}</span>
                            <Badge tone={healthy ? 'success' : 'danger'}>
                              {!healthy && <AlertTriangle className="h-3 w-3" />}
                              {coverageStaff.length}/{maxReq} staff
                            </Badge>
                          </div>
                          <div className="mt-2 flex flex-wrap gap-1.5">
                            {assigned.length === 0 ? (
                              <span className="text-xs text-red-600">No employees assigned</span>
                            ) : (
                              assigned.map(emp => (
                                <span
                                  key={emp.id}
                                  className="inline-flex items-center gap-1 rounded-full border border-slate-300 bg-white px-2 py-0.5 text-xs text-slate-800"
                                >
                                  {emp.name}
                                  <button
                                    onClick={() => handleRemove(emp.id, proc.id, coverageStaff.length - (emp.isLead ? 0 : 1))}
                                    className="rounded-full p-0.5 text-slate-400 hover:bg-red-50 hover:text-red-600 cursor-pointer"
                                    title="Remove assignment"
                                  >
                                    <X className="h-3 w-3" />
                                  </button>
                                </span>
                              ))
                            )}
                          </div>
                          <Select
                            value=""
                            onChange={e => e.target.value && handleAdd(e.target.value, proc.id)}
                            className="mt-2 py-1 text-xs"
                          >
                            <option value="">+ Add employee...</option>
                            {unassignedCands.map(e => (
                              <option key={e.id} value={e.id}>
                                {e.name}
                              </option>
                            ))}
                          </Select>
                        </div>
                      );
                    })}
                  </div>
                </Card>
              );
            })}
          </div>
        ) : (
          <div className="grid gap-4 md:grid-cols-2">
            {filteredEmps.map(emp => {
              const empProcs = (data?.assignments ?? [])
                .filter(a => a.employeeId === emp.id)
                .map(a => activeProcs.find(p => p.id === a.processId))
                .filter((p): p is NonNullable<typeof p> => Boolean(p));
              const brandCount = new Set(empProcs.map(p => p.brandId)).size;
              const availProcs = activeProcs.filter(p => !empProcs.some(x => x.id === p.id));
              return (
                <Card key={emp.id} className="p-4">
                  <div className="flex items-center justify-between">
                    <div>
                      <span className="font-semibold text-slate-900">{emp.name}</span>
                      <span className="ml-2 text-xs text-slate-500">
                        {brandCount} brand(s) · {empProcs.length} process(es)
                      </span>
                    </div>
                    {brandCount > 1 && <Badge tone="info">Multi-brand</Badge>}
                  </div>
                  <div className="mt-2.5 flex flex-wrap gap-1.5">
                    {empProcs.map(p => {
                      const bName = activeBrands.find(b => b.id === p.brandId)?.name ?? p.brandId;
                      return (
                        <span
                          key={p.id}
                          className="inline-flex items-center gap-1 rounded-full border border-slate-300 bg-slate-50 px-2.5 py-0.5 text-xs"
                        >
                          {bName} · {p.name}
                          <button
                            onClick={() => handleRemove(emp.id, p.id, 1)}
                            className="rounded-full p-0.5 text-slate-400 hover:text-red-600 cursor-pointer"
                          >
                            <X className="h-3 w-3" />
                          </button>
                        </span>
                      );
                    })}
                  </div>
                  <Select
                    value=""
                    onChange={e => e.target.value && handleAdd(emp.id, e.target.value)}
                    className="mt-3 py-1 text-xs"
                  >
                    <option value="">+ Assign to process...</option>
                    {availProcs.map(p => {
                      const bName = activeBrands.find(b => b.id === p.brandId)?.name ?? p.brandId;
                      return (
                        <option key={p.id} value={p.id}>
                          {bName} · {p.name}
                        </option>
                      );
                    })}
                  </Select>
                </Card>
              );
            })}
          </div>
        )}
      </StateView>
    </div>
  );
}
