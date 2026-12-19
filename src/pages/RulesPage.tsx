import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, Plus, RotateCcw, Save, Trash2 } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useMonthParam } from '../components/Layout';
import { Badge, Button, Card, Input, Select, StateView, useToast } from '../components/ui';
import { addDays, Ctx, DAY, dow, type CalendarType, type Process, type Settings } from '../engine';
import {
  bulkUpdateProcessCalendar,
  deleteHoliday,
  fetchDataset,
  resetAllSettingsToDefault,
  updateProcess,
  updateSettingKey,
  upsertHoliday,
} from '../lib/api';

const WEEKDAY_ORDER = [1, 2, 3, 4, 5, 6, 0]; // Mon..Sun
const CAL_PLAIN: Record<CalendarType, string> = {
  ALL_365: 'Every day, including holidays',
  DAILY_EXCEPT_PH: 'Daily except public holidays',
  EXCEPT_SUN_PH: 'Mon–Sat (Sundays & holidays off)',
};

export function RulesPage() {
  const [month] = useMonthParam();
  const qc = useQueryClient();
  const { toast } = useToast();
  const [tab, setTab] = useState<'processes' | 'holidays' | 'settings' | 'leaves'>('processes');
  const [selectedProcs, setSelectedProcs] = useState<Set<string>>(new Set());
  const [bulkCal, setBulkCal] = useState<CalendarType>('EXCEPT_SUN_PH');
  const [showAllHolidays, setShowAllHolidays] = useState(false);

  // Holiday form
  const [holDate, setHolDate] = useState(`${month}-15`);
  const [holName, setHolName] = useState('');

  const { data, isLoading, error, refetch } = useQuery({ queryKey: ['dataset'], queryFn: fetchDataset });

  const ctx = useMemo(() => (data ? new Ctx(data) : null), [data]);
  const previewDates = useMemo(() => {
    const start = `${month}-01`;
    return Array.from({ length: 14 }, (_, i) => addDays(start, i));
  }, [month]);

  async function saveProcInline(p: Process, patch: Partial<Process>) {
    try {
      await updateProcess(p.id, patch);
      await qc.invalidateQueries();
      toast(`Updated ${ctx?.label(p) ?? p.name}`);
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Update failed', 'error');
    }
  }

  async function handleBulkApply() {
    if (!selectedProcs.size) return toast('Select at least one process.', 'error');
    try {
      await bulkUpdateProcessCalendar([...selectedProcs], bulkCal);
      setSelectedProcs(new Set());
      await qc.invalidateQueries();
      toast(`Updated ${selectedProcs.size} process(es) to "${CAL_PLAIN[bulkCal]}".`);
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Bulk update failed', 'error');
    }
  }

  async function handleAddHoliday(ev: React.FormEvent) {
    ev.preventDefault();
    if (!holDate || !holName.trim()) return toast('Holiday date and name are required.', 'error');
    try {
      await upsertHoliday({ date: holDate, name: holName.trim() });
      setHolName('');
      await qc.invalidateQueries();
      toast('Holiday saved.');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Failed to save holiday', 'error');
    }
  }

  async function handleSaveSetting<K extends keyof Settings>(key: K, value: Settings[K]) {
    try {
      await updateSettingKey(key, value);
      await qc.invalidateQueries();
      toast(`Updated ${key}.`);
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Setting update failed', 'error');
    }
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-slate-900">Rules & Configuration</h1>
          <p className="text-sm text-slate-500">Client operating calendars, weekday minimums, global holidays, and solver settings.</p>
        </div>
        <div className="flex flex-wrap gap-1.5">
          {(['processes', 'holidays', 'settings', 'leaves'] as const).map(t => (
            <Button key={t} size="sm" variant={tab === t ? 'primary' : 'secondary'} onClick={() => setTab(t)}>
              {t === 'processes'
                ? 'Process Rules'
                : t === 'holidays'
                ? 'Holidays'
                : t === 'settings'
                ? 'Global Settings'
                : 'Leaves (Read-Only)'}
            </Button>
          ))}
        </div>
      </div>

      <StateView loading={isLoading} error={error} empty={!data || !ctx} onRetry={() => refetch()}>
        {data && ctx && tab === 'processes' && (
          <div className="space-y-4">
            {/* Bulk Edit Bar */}
            <Card className="flex flex-wrap items-center justify-between gap-3 p-3.5">
              <div className="text-xs text-slate-600">
                <strong>Bulk calendar edit:</strong> {selectedProcs.size} selected
              </div>
              <div className="flex items-center gap-2">
                <Select value={bulkCal} onChange={e => setBulkCal(e.target.value as CalendarType)} className="w-64 py-1 text-xs">
                  {Object.entries(CAL_PLAIN).map(([k, v]) => (
                    <option key={k} value={k}>
                      {v}
                    </option>
                  ))}
                </Select>
                <Button size="sm" onClick={handleBulkApply} disabled={selectedProcs.size === 0}>
                  Apply to Selected
                </Button>
              </div>
            </Card>

            <div className="space-y-3">
              {ctx.activeProcesses.map(p => {
                const staff = ctx.staffOf.get(p.id) ?? [];
                const maxReq = Math.max(p.minStaff, ...Object.values(p.minStaffByWeekday ?? {}).map(Number));
                const warnNoStaff = staff.length < maxReq;
                const warn365 = p.calendar === 'ALL_365' && staff.length === 1;
                return (
                  <Card key={p.id} className="p-4">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="flex items-center gap-2.5">
                        <input
                          type="checkbox"
                          checked={selectedProcs.has(p.id)}
                          onChange={e => {
                            const next = new Set(selectedProcs);
                            if (e.target.checked) next.add(p.id);
                            else next.delete(p.id);
                            setSelectedProcs(next);
                          }}
                        />
                        <div>
                          <div className="font-semibold text-slate-900">{ctx.label(p)}</div>
                          <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-slate-500">
                            <span>Assigned staff: {staff.length}</span>
                            {warnNoStaff && (
                              <Badge tone="danger">
                                <AlertTriangle className="h-3 w-3" /> Min ({maxReq}) exceeds assigned ({staff.length})
                              </Badge>
                            )}
                            {warn365 && (
                              <Badge tone="warning">
                                <AlertTriangle className="h-3 w-3" /> 7-day process with 1 person
                              </Badge>
                            )}
                          </div>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        <Select
                          value={p.calendar}
                          onChange={e => saveProcInline(p, { calendar: e.target.value as CalendarType })}
                          className="w-60 py-1 text-xs"
                        >
                          {Object.entries(CAL_PLAIN).map(([k, v]) => (
                            <option key={k} value={k}>
                              {v}
                            </option>
                          ))}
                        </Select>
                        <label className="flex items-center gap-1.5 text-xs text-slate-600">
                          Default min:
                          <Input
                            type="number"
                            min={0}
                            defaultValue={p.minStaff}
                            onBlur={e => {
                              const v = Math.max(0, Number(e.target.value));
                              if (v !== p.minStaff) saveProcInline(p, { minStaff: v });
                            }}
                            className="w-16 py-1 text-xs"
                          />
                        </label>
                      </div>
                    </div>

                    {/* Mon-Sun Override Row */}
                    <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-slate-100 pt-3">
                      <span className="text-xs font-medium text-slate-600">Weekday overrides (blank = default, 0 = closed):</span>
                      {WEEKDAY_ORDER.map(wd => {
                        const val = p.minStaffByWeekday?.[wd];
                        return (
                          <label key={wd} className="flex items-center gap-1 text-xs text-slate-600">
                            <span>{DAY[wd]}</span>
                            <input
                              type="number"
                              min={0}
                              placeholder={String(p.minStaff)}
                              defaultValue={val === undefined ? '' : val}
                              onBlur={e => {
                                const raw = e.target.value.trim();
                                const next = { ...(p.minStaffByWeekday ?? {}) };
                                if (raw === '') delete next[wd];
                                else next[wd] = Math.max(0, Number(raw));
                                if (JSON.stringify(next) !== JSON.stringify(p.minStaffByWeekday ?? {})) {
                                  saveProcInline(p, { minStaffByWeekday: next });
                                }
                              }}
                              className="w-12 rounded border border-slate-300 px-1.5 py-0.5 text-center text-xs"
                            />
                          </label>
                        );
                      })}
                    </div>

                    {/* Live 14-day Demand Preview Strip */}
                    <div className="mt-3 overflow-x-auto">
                      <div className="mb-1 text-[11px] font-medium uppercase tracking-wide text-slate-400">
                        Live 14-day demand preview ({previewDates[0]} to {previewDates[13]})
                      </div>
                      <div className="grid min-w-[640px] grid-cols-14 gap-1">
                        {previewDates.map(d => {
                          const req = ctx.required(p, d);
                          const isHol = ctx.hol.has(d);
                          return (
                            <div
                              key={d}
                              className={`rounded border px-1 py-1 text-center text-[11px] ${
                                req === 0
                                  ? 'border-slate-200 bg-slate-100 text-slate-400'
                                  : req >= 2
                                  ? 'border-amber-300 bg-amber-50 font-semibold text-amber-900'
                                  : 'border-emerald-200 bg-emerald-50 text-emerald-900'
                              }`}
                              title={`${d} (${DAY[dow(d)]})${isHol ? ' · Public Holiday' : ''}: needs ${req}`}
                            >
                              <div>{d.slice(8)}</div>
                              <div className="text-[10px]">{DAY[dow(d)].slice(0, 2)}</div>
                              <div className="font-mono font-semibold">{req}</div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  </Card>
                );
              })}
            </div>
          </div>
        )}

        {data && ctx && tab === 'holidays' && (
          <div className="space-y-4">
            <Card className="p-4 text-xs text-slate-600">
              <strong>Global Holiday Calendar:</strong> Holidays are global across all brands. Each process decides whether it observes them via its operating calendar (365-day processes stay open).
            </Card>
            <Card className="p-4">
              <form onSubmit={handleAddHoliday} className="flex flex-wrap items-end gap-3">
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-700">Date</label>
                  <Input type="date" value={holDate} onChange={e => setHolDate(e.target.value)} required />
                </div>
                <div className="flex-1 min-w-[200px]">
                  <label className="mb-1 block text-xs font-medium text-slate-700">Holiday Name</label>
                  <Input value={holName} onChange={e => setHolName(e.target.value)} placeholder="e.g. Republic Day" required />
                </div>
                <Button type="submit" size="sm">
                  <Plus className="h-4 w-4" /> Save Holiday
                </Button>
              </form>
            </Card>
            <div className="flex items-center justify-between">
              <span className="text-sm font-medium text-slate-700">
                {showAllHolidays ? 'All holidays' : `Holidays in ${month}`}
              </span>
              <label className="inline-flex items-center gap-1.5 text-xs text-slate-600 cursor-pointer">
                <input type="checkbox" checked={showAllHolidays} onChange={e => setShowAllHolidays(e.target.checked)} />
                Show all months
              </label>
            </div>
            <Card className="divide-y divide-slate-100">
              {data.holidays
                .filter(h => showAllHolidays || h.date.startsWith(month))
                .map(h => {
                  const openCount = ctx.activeProcesses.filter(p => ctx.operating(p, h.date)).length;
                  const closedCount = ctx.activeProcesses.length - openCount;
                  return (
                    <div key={h.date} className="flex items-center justify-between px-4 py-3 text-sm">
                      <div>
                        <span className="font-mono text-xs text-slate-500">{h.date}</span>
                        <span className="ml-3 font-medium text-slate-900">{h.name}</span>
                      </div>
                      <div className="flex items-center gap-3">
                        <Badge tone="info">{openCount} open</Badge>
                        <Badge tone="neutral">{closedCount} closed</Badge>
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={async () => {
                            await deleteHoliday(h.date);
                            await qc.invalidateQueries();
                            toast(`Removed ${h.name}`);
                          }}
                        >
                          <Trash2 className="h-3.5 w-3.5 text-red-600" />
                        </Button>
                      </div>
                    </div>
                  );
                })}
            </Card>
          </div>
        )}

        {data && tab === 'settings' && (
          <SettingsPanel
            settings={data.settings}
            onSave={handleSaveSetting}
            onResetAll={async () => {
              await resetAllSettingsToDefault();
              await qc.invalidateQueries();
              toast('Settings reset to defaults.');
            }}
          />
        )}

        {data && ctx && tab === 'leaves' && (
          <Card className="overflow-hidden">
            <div className="border-b border-slate-200 bg-slate-50 px-4 py-2.5 text-xs text-slate-600">
              Read-only view of approved leaves & comp-offs. Interactive leave workflow lives on the Roster page in Phase 6.
            </div>
            <table className="w-full text-left text-sm">
              <thead className="border-b border-slate-200 bg-slate-50 text-xs font-semibold uppercase text-slate-600">
                <tr>
                  <th className="px-4 py-2">Date</th>
                  <th className="px-4 py-2">Employee</th>
                  <th className="px-4 py-2">Type</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {data.leaves.map(l => (
                  <tr key={`${l.employeeId}:${l.date}`}>
                    <td className="px-4 py-2 font-mono text-xs">{l.date}</td>
                    <td className="px-4 py-2 font-medium">{ctx.name(l.employeeId)}</td>
                    <td className="px-4 py-2">
                      <Badge tone={l.type === 'COMP_OFF' ? 'info' : 'warning'}>{l.type}</Badge>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </Card>
        )}
      </StateView>
    </div>
  );
}

function SettingsPanel({
  settings,
  onSave,
  onResetAll,
}: {
  settings: Settings;
  onSave: <K extends keyof Settings>(k: K, v: Settings[K]) => Promise<void>;
  onResetAll: () => Promise<void>;
}) {
  const [draft, setDraft] = useState(settings);
  return (
    <div className="space-y-4">
      <Card className="flex items-center justify-between p-4 text-xs text-slate-600">
        <span>Each generated roster stores a snapshot of the settings used at generation time so changing rules never rewrites history.</span>
        <Button size="sm" variant="secondary" onClick={onResetAll}>
          <RotateCcw className="h-3.5 w-3.5" /> Reset All to Defaults
        </Button>
      </Card>
      <div className="grid gap-4 md:grid-cols-2">
        {(
          [
            ['weeklyOffs', 'Weekly Offs per Mon–Sun Week', 'Required rest days per full week (1–2).', 1, 3],
            ['maxConsecutive', 'Max Consecutive Working Days', 'Maximum streak before forcing rest (4–10).', 4, 10],
            ['maxCoversPerDay', 'Max Covers per Person / Day', 'Daily limit on backup process covers (1–3).', 1, 3],
            ['maxCoversPerWeek', 'Max Covers per Person / Week', 'Weekly cap before relaxing with warning (1–5).', 1, 5],
            ['minDaysForQuota', 'Min Days for Partial Week Quota', 'Partial weeks shorter than this skip weekly-off quota (3–7).', 3, 7],
            ['compOffExpiryDays', 'Comp-Off Credit Expiry (Days)', 'Days before earned holiday credit expires (7–90).', 7, 90],
            ['soleOwnerWarnAt', 'Sole-Owner Overload Warning At', 'Warn if one person covers N+ processes alone in a day (2–8).', 2, 8],
          ] as const
        ).map(([key, label, help, min, max]) => (
          <Card key={key} className="flex items-center justify-between gap-4 p-4">
            <div>
              <div className="text-sm font-medium text-slate-900">{label}</div>
              <div className="text-xs text-slate-500">{help}</div>
            </div>
            <div className="flex items-center gap-2">
              <Input
                type="number"
                min={min}
                max={max}
                value={draft[key]}
                onChange={e => setDraft(prev => ({ ...prev, [key]: Number(e.target.value) }))}
                className="w-20 text-center"
              />
              <Button size="sm" variant="secondary" onClick={() => onSave(key, draft[key])}>
                <Save className="h-3.5 w-3.5" />
              </Button>
            </div>
          </Card>
        ))}

        <Card className="flex items-center justify-between gap-4 p-4">
          <div>
            <div className="text-sm font-medium text-slate-900">Cover Scope</div>
            <div className="text-xs text-slate-500">Restrict backup covers to same brand/pod or allow cross-pod.</div>
          </div>
          <Select
            value={settings.coverScope}
            onChange={e => onSave('coverScope', e.target.value as Settings['coverScope'])}
            className="w-36"
          >
            <option value="POD">Same Pod</option>
            <option value="ANY">Any Pod</option>
          </Select>
        </Card>

        <Card className="flex items-center justify-between gap-4 p-4">
          <div>
            <div className="text-sm font-medium text-slate-900">Pod Leads Count Toward Coverage</div>
            <div className="text-xs text-slate-500">Include pod leads in process staffing and backup pools.</div>
          </div>
          <input
            type="checkbox"
            checked={settings.leadsCountForCoverage}
            onChange={e => onSave('leadsCountForCoverage', e.target.checked)}
            className="h-4 w-4"
          />
        </Card>

        <Card className="flex items-center justify-between gap-4 p-4">
          <div>
            <div className="text-sm font-medium text-slate-900">Holiday Work Earns Comp-Off Credit</div>
            <div className="text-xs text-slate-500">Grant manual comp-off credit when working a public holiday.</div>
          </div>
          <input
            type="checkbox"
            checked={settings.compOffEarnOnHoliday}
            onChange={e => onSave('compOffEarnOnHoliday', e.target.checked)}
            className="h-4 w-4"
          />
        </Card>
      </div>
    </div>
  );
}
