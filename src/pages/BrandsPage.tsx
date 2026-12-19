import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, Edit3, Plus, RotateCcw, Trash2 } from 'lucide-react';
import { useMemo, useState } from 'react';
import {
  Badge,
  Button,
  Card,
  ConfirmDialog,
  Input,
  Select,
  SlideOver,
  StateView,
  useToast,
} from '../components/ui';
import { DAY, type Brand, type CalendarType, type Process } from '../engine';
import {
  createBrand,
  createProcess,
  fetchDataset,
  getBrandImpact,
  getProcessImpact,
  removeOrArchiveBrand,
  removeOrArchiveProcess,
  updateBrand,
  updateProcess,
  type DeleteImpact,
} from '../lib/api';

const CAL_LABELS: Record<CalendarType, string> = {
  ALL_365: '365 days (incl. Sun & PH)',
  DAILY_EXCEPT_PH: 'Daily except PH',
  EXCEPT_SUN_PH: 'Mon–Sat except PH',
};

export function BrandsPage() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [filter, setFilter] = useState<'ALL' | 'SINGLE' | 'MULTI' | 'RISK'>('ALL');
  const [search, setSearch] = useState('');
  const [showArchived, setShowArchived] = useState(false);

  const { data, isLoading, error, refetch } = useQuery({ queryKey: ['dataset'], queryFn: fetchDataset });

  // Brand slide-over
  const [brandDrawer, setBrandDrawer] = useState<{ open: boolean; editing?: Brand }>({ open: false });
  const [brandName, setBrandName] = useState('');
  const [savingBrand, setSavingBrand] = useState(false);

  // Process slide-over
  const [procDrawer, setProcDrawer] = useState<{ open: boolean; brandId: string; editing?: Process }>({
    open: false,
    brandId: '',
  });
  const [procName, setProcName] = useState('');
  const [procCal, setProcCal] = useState<CalendarType>('EXCEPT_SUN_PH');
  const [procMinStaff, setProcMinStaff] = useState(1);
  const [savingProc, setSavingProc] = useState(false);

  // Confirm delete/archive
  const [confirm, setConfirm] = useState<{
    open: boolean;
    kind: 'brand' | 'process';
    id: string;
    name: string;
    impact: DeleteImpact;
  } | null>(null);
  const [busyDelete, setBusyDelete] = useState(false);

  const empById = useMemo(() => new Map((data?.employees ?? []).map(e => [e.id, e])), [data]);

  const brandRows = useMemo(() => {
    if (!data) return [];
    return data.brands
      .filter(b => showArchived || b.active !== false)
      .map(brand => {
        const procs = data.processes.filter(p => p.brandId === brand.id && (showArchived || p.active !== false));
        const activeProcs = procs.filter(p => p.active !== false);
        const procIds = new Set(activeProcs.map(p => p.id));
        const brandAssigns = data.assignments.filter(a => procIds.has(a.processId));
        const uniqueEmps = new Set(brandAssigns.map(a => a.employeeId));
        const risks: string[] = [];

        for (const p of activeProcs) {
          const pStaff = brandAssigns.filter(a => a.processId === p.id).map(a => empById.get(a.employeeId)).filter(Boolean);
          const maxReq = Math.max(p.minStaff, ...Object.values(p.minStaffByWeekday ?? {}).map(Number));
          if (pStaff.length === 0) risks.push(`${p.name}: no staff assigned`);
          else if (pStaff.length < maxReq) risks.push(`${p.name}: needs ${maxReq}, only ${pStaff.length} assigned`);
          else if (p.calendar === 'ALL_365' && pStaff.length === 1) risks.push(`${p.name}: 365-day sole owner (needs weekly backup)`);

          // Check duplicate pinned fixedWeeklyOff on 1-person-per-day or tight processes
          if (pStaff.length > 1) {
            const byPin = new Map<number, number>();
            for (const emp of pStaff) {
              if (emp?.fixedWeeklyOff !== undefined) byPin.set(emp.fixedWeeklyOff, (byPin.get(emp.fixedWeeklyOff) || 0) + 1);
            }
            for (const [dIdx, cnt] of byPin) {
              if (pStaff.length - cnt < maxReq) {
                risks.push(`${p.name}: ${cnt} staff pinned off on ${DAY[dIdx]}`);
              }
            }
          }
        }

        const kind: 'SINGLE' | 'MULTI' | 'NONE' = uniqueEmps.size === 1 ? 'SINGLE' : uniqueEmps.size >= 2 ? 'MULTI' : 'NONE';
        return { brand, procs, activeProcs, uniqueEmps, assignCount: brandAssigns.length, risks, kind };
      })
      .filter(row => {
        if (search && !row.brand.name.toLowerCase().includes(search.toLowerCase())) return false;
        if (filter === 'SINGLE' && row.kind !== 'SINGLE') return false;
        if (filter === 'MULTI' && row.kind !== 'MULTI') return false;
        if (filter === 'RISK' && row.risks.length === 0) return false;
        return true;
      });
  }, [data, empById, filter, search, showArchived]);

  async function handleSaveBrand(ev: React.FormEvent) {
    ev.preventDefault();
    const trimmed = brandName.trim();
    if (!trimmed) return toast('Brand name is required.', 'error');
    const dup = (data?.brands ?? []).some(
      b => b.active !== false && b.id !== brandDrawer.editing?.id && b.name.toLowerCase() === trimmed.toLowerCase(),
    );
    if (dup) return toast(`Brand "${trimmed}" already exists.`, 'error');
    setSavingBrand(true);
    try {
      if (brandDrawer.editing) {
        await updateBrand(brandDrawer.editing.id, { name: trimmed });
        toast(`Updated ${trimmed}`);
      } else {
        await createBrand(trimmed);
        toast(`Created ${trimmed}`);
      }
      await qc.invalidateQueries();
      setBrandDrawer({ open: false });
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Save failed', 'error');
    } finally {
      setSavingBrand(false);
    }
  }

  async function handleSaveProc(ev: React.FormEvent) {
    ev.preventDefault();
    const trimmed = procName.trim();
    if (!trimmed) return toast('Process name is required.', 'error');
    if (procMinStaff < 0) return toast('Minimum staff cannot be negative.', 'error');
    const dup = (data?.processes ?? []).some(
      p =>
        p.brandId === procDrawer.brandId &&
        p.active !== false &&
        p.id !== procDrawer.editing?.id &&
        p.name.toLowerCase() === trimmed.toLowerCase(),
    );
    if (dup) return toast(`Process "${trimmed}" already exists on this brand.`, 'error');
    setSavingProc(true);
    try {
      if (procDrawer.editing) {
        await updateProcess(procDrawer.editing.id, { name: trimmed, calendar: procCal, minStaff: procMinStaff });
        toast(`Updated ${trimmed}`);
      } else {
        await createProcess({ brandId: procDrawer.brandId, name: trimmed, calendar: procCal, minStaff: procMinStaff });
        toast(`Added ${trimmed}`);
      }
      await qc.invalidateQueries();
      setProcDrawer({ open: false, brandId: '' });
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Save failed', 'error');
    } finally {
      setSavingProc(false);
    }
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-slate-900">Brands & Processes</h1>
          <p className="text-sm text-slate-500">Configure D2C brands, their client operating calendars, and minimum staffing.</p>
        </div>
        <Button
          size="sm"
          onClick={() => {
            setBrandName('');
            setBrandDrawer({ open: true });
          }}
        >
          <Plus className="h-4 w-4" /> Add Brand
        </Button>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <Input
          value={search}
          onChange={e => setSearch(e.target.value)}
          placeholder="Search brands..."
          className="max-w-xs"
        />
        <div className="flex flex-wrap items-center gap-1.5">
          {(['ALL', 'SINGLE', 'MULTI', 'RISK'] as const).map(k => (
            <Button key={k} size="sm" variant={filter === k ? 'primary' : 'secondary'} onClick={() => setFilter(k)}>
              {k === 'ALL' ? 'All' : k === 'SINGLE' ? 'Single-owner' : k === 'MULTI' ? 'Multi-employee' : 'Structural Risk'}
            </Button>
          ))}
          <label className="ml-2 inline-flex items-center gap-1.5 text-xs text-slate-600 cursor-pointer">
            <input type="checkbox" checked={showArchived} onChange={e => setShowArchived(e.target.checked)} />
            Show archived
          </label>
        </div>
      </div>

      <StateView loading={isLoading} error={error} empty={brandRows.length === 0} emptyText="No matching brands." onRetry={() => refetch()}>
        <div className="grid gap-4 md:grid-cols-2">
          {brandRows.map(({ brand, procs, uniqueEmps, assignCount, risks, kind }) => (
            <Card key={brand.id} className="p-4">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className={`font-semibold ${brand.active === false ? 'line-through text-slate-400' : 'text-slate-900'}`}>
                      {brand.name}
                    </span>
                    <Badge tone={kind === 'SINGLE' ? 'info' : kind === 'MULTI' ? 'success' : 'warning'}>
                      {kind === 'SINGLE' ? 'Single-owner' : kind === 'MULTI' ? `Multi (${uniqueEmps.size})` : 'Unassigned'}
                    </Badge>
                    {brand.active === false && <Badge tone="neutral">Archived</Badge>}
                  </div>
                  {risks.length > 0 && (
                    <div className="mt-1.5 flex flex-wrap gap-1">
                      {risks.map((rk, i) => (
                        <Badge key={i} tone="warning">
                          <AlertTriangle className="h-3 w-3" /> {rk}
                        </Badge>
                      ))}
                    </div>
                  )}
                </div>

                <div className="flex shrink-0 items-center gap-1">
                  {brand.active === false ? (
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={async () => {
                        await updateBrand(brand.id, { active: true });
                        await qc.invalidateQueries();
                        toast(`Restored ${brand.name}`);
                      }}
                    >
                      <RotateCcw className="h-3 w-3" /> Restore
                    </Button>
                  ) : (
                    <>
                      <Button
                        size="sm"
                        variant="secondary"
                        onClick={() => {
                          setProcName('');
                          setProcCal('EXCEPT_SUN_PH');
                          setProcMinStaff(1);
                          setProcDrawer({ open: true, brandId: brand.id });
                        }}
                      >
                        <Plus className="h-3.5 w-3.5" /> Process
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => {
                          setBrandName(brand.name);
                          setBrandDrawer({ open: true, editing: brand });
                        }}
                      >
                        <Edit3 className="h-3.5 w-3.5" />
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={async () => {
                          const impact = await getBrandImpact(brand.id, procs.map(p => p.id), assignCount);
                          setConfirm({ open: true, kind: 'brand', id: brand.id, name: brand.name, impact });
                        }}
                      >
                        <Trash2 className="h-3.5 w-3.5 text-red-600" />
                      </Button>
                    </>
                  )}
                </div>
              </div>

              <div className="mt-3 space-y-1.5 border-t border-slate-100 pt-3">
                {procs.length === 0 ? (
                  <div className="text-xs text-slate-400">No processes configured yet.</div>
                ) : (
                  procs.map(p => (
                    <div key={p.id} className="flex items-center justify-between rounded bg-slate-50 px-2.5 py-1.5 text-xs">
                      <div className="flex items-center gap-2">
                        <span className={`font-medium ${p.active === false ? 'line-through text-slate-400' : 'text-slate-800'}`}>
                          {p.name}
                        </span>
                        <span className="text-slate-500">{CAL_LABELS[p.calendar]}</span>
                        <Badge tone="neutral">min {p.minStaff}/day</Badge>
                      </div>
                      <div className="flex items-center gap-1">
                        {p.active === false ? (
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={async () => {
                              await updateProcess(p.id, { active: true });
                              await qc.invalidateQueries();
                            }}
                          >
                            Restore
                          </Button>
                        ) : (
                          <>
                            <button
                              className="rounded p-1 text-slate-500 hover:bg-slate-200"
                              onClick={() => {
                                setProcName(p.name);
                                setProcCal(p.calendar);
                                setProcMinStaff(p.minStaff);
                                setProcDrawer({ open: true, brandId: brand.id, editing: p });
                              }}
                            >
                              <Edit3 className="h-3 w-3" />
                            </button>
                            <button
                              className="rounded p-1 text-red-600 hover:bg-red-50"
                              onClick={async () => {
                                const pCount = (data?.assignments ?? []).filter(a => a.processId === p.id).length;
                                const impact = await getProcessImpact(p.id, pCount);
                                setConfirm({ open: true, kind: 'process', id: p.id, name: `${brand.name} · ${p.name}`, impact });
                              }}
                            >
                              <Trash2 className="h-3 w-3" />
                            </button>
                          </>
                        )}
                      </div>
                    </div>
                  ))
                )}
              </div>
            </Card>
          ))}
        </div>
      </StateView>

      {/* Brand Slide-Over */}
      <SlideOver
        open={brandDrawer.open}
        title={brandDrawer.editing ? `Edit ${brandDrawer.editing.name}` : 'Add Brand'}
        onClose={() => setBrandDrawer({ open: false })}
      >
        <form onSubmit={handleSaveBrand} className="space-y-4">
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-700">Brand Name</label>
            <Input value={brandName} onChange={e => setBrandName(e.target.value)} placeholder="e.g. Nova Care" required />
          </div>
          <div className="flex justify-end gap-2 pt-3">
            <Button type="button" variant="secondary" onClick={() => setBrandDrawer({ open: false })}>
              Cancel
            </Button>
            <Button type="submit" disabled={savingBrand}>
              {savingBrand ? 'Saving...' : 'Save Brand'}
            </Button>
          </div>
        </form>
      </SlideOver>

      {/* Process Slide-Over */}
      <SlideOver
        open={procDrawer.open}
        title={procDrawer.editing ? `Edit ${procDrawer.editing.name}` : 'Add Process'}
        onClose={() => setProcDrawer({ open: false, brandId: '' })}
      >
        <form onSubmit={handleSaveProc} className="space-y-4">
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-700">Process Name</label>
            <Input value={procName} onChange={e => setProcName(e.target.value)} placeholder="e.g. CS, ACC, NDR, RET" required />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-700">Operating Calendar</label>
            <Select value={procCal} onChange={e => setProcCal(e.target.value as CalendarType)}>
              <option value="ALL_365">Every day, including holidays (365)</option>
              <option value="DAILY_EXCEPT_PH">Daily except public holidays</option>
              <option value="EXCEPT_SUN_PH">Mon–Sat (Sundays & holidays off)</option>
            </Select>
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-700">Default Minimum Staff</label>
            <Input type="number" min={0} value={procMinStaff} onChange={e => setProcMinStaff(Number(e.target.value))} required />
          </div>
          <div className="flex justify-end gap-2 pt-3">
            <Button type="button" variant="secondary" onClick={() => setProcDrawer({ open: false, brandId: '' })}>
              Cancel
            </Button>
            <Button type="submit" disabled={savingProc}>
              {savingProc ? 'Saving...' : 'Save Process'}
            </Button>
          </div>
        </form>
      </SlideOver>

      <ConfirmDialog
        open={Boolean(confirm?.open)}
        title={confirm?.impact.canHardDelete ? `Delete ${confirm?.name}?` : `Archive ${confirm?.name}?`}
        description="Review the impact before continuing."
        impactText={confirm?.impact.summary}
        confirmLabel={confirm?.impact.canHardDelete ? 'Delete' : 'Archive'}
        busy={busyDelete}
        onConfirm={async () => {
          if (!confirm) return;
          setBusyDelete(true);
          try {
            const res =
              confirm.kind === 'brand'
                ? await removeOrArchiveBrand(confirm.id, confirm.impact.canHardDelete)
                : await removeOrArchiveProcess(confirm.id, confirm.impact.canHardDelete);
            await qc.invalidateQueries();
            toast(`${confirm.name} ${res}.`);
            setConfirm(null);
          } catch (err) {
            toast(err instanceof Error ? err.message : 'Failed', 'error');
          } finally {
            setBusyDelete(false);
          }
        }}
        onCancel={() => setConfirm(null)}
      />
    </div>
  );
}
