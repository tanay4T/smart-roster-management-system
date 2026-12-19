import type { Dataset, Employee, Process, Assignment, CalendarType, Leave } from './engine.ts';

const CAL: Record<string, CalendarType> = { A: 'ALL_365', D: 'DAILY_EXCEPT_PH', S: 'EXCEPT_SUN_PH' };
const names = ['Priya Nair','Rahul Mehta','Sneha Kulkarni','Arjun Deshmukh','Kavita Joshi',
  'Aditya Rao','Neha Sharma','Rohan Patil','Pooja Iyer','Vikram Singh','Ananya Das','Siddharth Jain','Meera Pillai',
  'Karan Malhotra','Divya Menon','Harsh Vora','Ishita Bose','Manish Yadav','Riya Kapoor','Sahil Khan','Tanvi Gupta',
  'Yash Thakur','Zoya Ansari','Nikhil Reddy','Shreya Banerjee','Omkar Pawar','Lavanya Krishnan','Dev Choudhary',
  'Trisha Sen','Varun Naik','Alisha Fernandes','Gaurav Bhatt','Mitali Shah'];

// ---- pods: 5 leads (e01-e05) + 28 operators round-robin ----
const employees: Employee[] = names.map((n, i) => ({
  id: `e${String(i + 1).padStart(2, '0')}`, name: n, isLead: i < 5,
  podId: `pod${i < 5 ? i + 1 : ((i - 5) % 5) + 1}`,
  preferredOff: i < 5 ? undefined : ([0, 3, undefined, 6] as (number | undefined)[])[i % 4],
}));
const pods = ['Alpha', 'Bravo', 'Charlie', 'Delta', 'Echo'].map((n, i) => ({ id: `pod${i + 1}`, name: `Pod ${n}`, leadId: `e0${i + 1}` }));

// ---- brands: [id, name, 'PROC:calendar,...'] ----
const single: [string, string, string][] = [
  ['b01', 'Zenith Apparel', 'CS:A'], ['b02', 'Nutrify', 'CS:D,ACC:D'], ['b03', 'Glowbar', 'CS:S,NDR:S'],
  ['b04', 'UrbanLoom', 'CS:A,NDR:S'], ['b05', 'PetPal', 'CS:S'], ['b06', 'Kaffe Co', 'CS:S,ACC:S'],
  ['b07', 'Verdant Home', 'CS:S,RET:S'], ['b08', 'Bloom Botanics', 'CS:S'], ['b09', 'TrailForge', 'CS:S,NDR:S'],
  ['b10', 'Pixel Gadgets', 'CS:A,ACC:D'], ['b11', 'Sip & Brew', 'CS:S'], ['b12', 'Mamma Mia Foods', 'CS:S,NDR:S'],
  ['b13', 'Luxe Linen', 'CS:S,RET:S'], ['b14', 'FitFuel', 'CS:S'], ['b15', 'Kidoz Toys', 'CS:S'],
  ['b16', 'StyleSutra', 'CS:D'], ['b17', 'Aroma Atelier', 'CS:S'], ['b18', 'HealthNest', 'CS:S,ACC:S'],
  ['b19', 'DesiDelights', 'CS:S'], ['b20', 'CraftCorner', 'CS:S'],
];
const multi: [string, string, string][] = [
  ['m1', 'Aurora Cosmetics', 'CS:A,ACC:D,NDR:S'], ['m2', 'Bharat Bazaar', 'CS:A,RET:S'],
  ['m3', 'Cobalt Electronics', 'CS:D,ACC:D'], ['m4', 'Dhaga Threads', 'CS:S,NDR:S'], ['m5', 'Everest Outdoors', 'CS:A,ACC:D'],
];
const brands = [...single, ...multi].map(([id, name]) => ({ id, name }));
const processes: Process[] = [];
for (const [bid, , spec] of [...single, ...multi]) for (const part of spec.split(',')) {
  const [pn, cal] = part.split(':');
  processes.push({ id: `${bid}-${pn.toLowerCase()}`, brandId: bid, name: pn, calendar: CAL[cal], minStaff: 1 });
}
// Mondays & Saturdays are peak: Bharat Bazaar CS needs 2 people
processes.find(p => p.id === 'm2-cs')!.minStaffByWeekday = { 1: 2, 6: 2 };

// ---- assignments ----
const A: Assignment[] = [];
const give = (e: string, ...procIds: string[]) => procIds.forEach(p => A.push({ employeeId: e, processId: p }));
const op = (i: number) => `e${String(i + 6).padStart(2, '0')}`;          // operator index -> id (e06..e33)
const procsOfBrand = (b: string) => processes.filter(p => p.brandId === b).map(p => p.id);
// 80% single-resource brands: one person handles ALL processes of the brand (3 people own two brands)
for (let i = 0; i < 14; i++) give(op(i), ...procsOfBrand(single[i][0]));
give(op(14), ...procsOfBrand('b15'), ...procsOfBrand('b16'));
give(op(15), ...procsOfBrand('b17'), ...procsOfBrand('b18'));
give(op(16), ...procsOfBrand('b19'), ...procsOfBrand('b20'));
// multi-employee brands: separate processes + one shared process + one floater across two brands
give('e23', 'm1-cs'); give('e24', 'm1-acc'); give('e25', 'm1-ndr');
give('e26', 'm2-cs'); give('e27', 'm2-cs'); give('e28', 'm2-ret');           // shared CS (needs 2 on Mon/Sat)
give('e29', 'm3-cs'); give('e30', 'm3-acc');
give('e31', 'm4-cs'); give('e32', 'm4-ndr', 'm5-cs');                          // e32 = floater across M4 and M5
give('e33', 'm5-cs', 'm5-acc');                                                // shared M5 CS

const leaves: Leave[] = [
  { employeeId: 'e07', date: '2027-01-11', type: 'PLANNED' }, { employeeId: 'e07', date: '2027-01-12', type: 'PLANNED' },
  { employeeId: 'e12', date: '2027-01-20', type: 'PLANNED' }, { employeeId: 'e24', date: '2027-01-08', type: 'COMP_OFF' },
  { employeeId: 'e27', date: '2027-01-18', type: 'PLANNED' }, { employeeId: 'e27', date: '2027-01-19', type: 'PLANNED' },
];

export const dataset: Dataset = {
  pods, employees, brands, processes, assignments: A, leaves,
  holidays: [ // illustrative; editable in the UI
    { date: '2027-01-01', name: "New Year's Day" }, { date: '2027-01-14', name: 'Makar Sankranti' }, { date: '2027-01-26', name: 'Republic Day' },
  ],
  settings: {
    weeklyOffs: 1, maxConsecutive: 6, leadsCountForCoverage: false, maxCoversPerDay: 1, maxCoversPerWeek: 2,
    coverScope: 'POD', minDaysForQuota: 5, soleOwnerWarnAt: 4,
    compOffPolicy: 'MANUAL', compOffEarnOnHoliday: true, compOffExpiryDays: 30,
  },
};
