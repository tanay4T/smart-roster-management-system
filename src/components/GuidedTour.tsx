import { ChevronLeft, ChevronRight, Sparkles, X } from 'lucide-react';
import { useState } from 'react';
import { Button } from './ui';

const STEPS = [
  {
    title: '1. Operating Calendar vs. Employee Schedule',
    body: 'The top grid shows who works and who rests across 33 employees grouped by pod (hover any cell for crosshair alignment). Letter codes WO, PH, L, CO keep every status readable without relying on color.',
  },
  {
    title: '2. Coverage Heatmap (Client Demand)',
    body: 'Directly below, every brand process displays have/required coverage. Green = fully staffed, Amber = covered by a stand-in, Red = gap, Grey = closed. Toggle "Gaps only" to focus on emergencies.',
  },
  {
    title: '3. Conflicts Panel (Grouped by Cause)',
    body: 'The right panel groups related gaps under the person or cause that triggered them. Click any issue to jump straight to that cell and pulse it for 2 seconds. Auto-covers live in their own "Review covers" tab.',
  },
  {
    title: '4. Scenario A & Scenario B (Guided Leave Demo)',
    body: 'Click "Add Leave" and use the Guided Demo buttons. Scenario A shows Zenith Apparel (365-day sole owner) going out with ranked covers; Scenario B shows the Brand Capacity Card for a 3-person team.',
  },
  {
    title: '5. What-If Simulator (Zero Saves)',
    body: 'Toggle "What-If" to stack emergency leaves, 365-day Sunday ops, or headcount changes. Compare before/after gaps instantly without touching the database.',
  },
  {
    title: '6. Hard Publish Block & Version History',
    body: 'Publish stays hard-blocked (both UI and server RPC) while any error remains. Every saved change appends a versioned replayable log row with one-click Revert in History.',
  },
];

export function GuidedTourModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [idx, setIdx] = useState(0);
  if (!open) return null;
  const step = STEPS[idx];

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4 animate-page-in">
      <div className="w-full max-w-lg rounded-xl border border-slate-200 bg-white p-6 shadow-2xl dark:border-slate-700 dark:bg-slate-900">
        <div className="flex items-center justify-between">
          <span className="inline-flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wide text-indigo-600 dark:text-indigo-400">
            <Sparkles className="h-3.5 w-3.5" /> 60-Second Reviewer Tour ({idx + 1}/{STEPS.length})
          </span>
          <button onClick={onClose} className="rounded p-1 text-slate-400 hover:bg-slate-100 cursor-pointer">
            <X className="h-4 w-4" />
          </button>
        </div>

        <h3 className="mt-3 text-lg font-semibold text-slate-900 dark:text-white">{step.title}</h3>
        <p className="mt-2 text-sm leading-relaxed text-slate-600 dark:text-slate-300">{step.body}</p>

        <div className="mt-5 flex items-center gap-1.5">
          {STEPS.map((_, i) => (
            <button
              key={i}
              onClick={() => setIdx(i)}
              className={`h-1.5 flex-1 rounded-full transition-colors cursor-pointer ${
                i === idx ? 'bg-indigo-600' : i < idx ? 'bg-indigo-300' : 'bg-slate-200 dark:bg-slate-700'
              }`}
              aria-label={`Go to step ${i + 1}`}
            />
          ))}
        </div>

        <div className="mt-5 flex items-center justify-between">
          <Button size="sm" variant="ghost" onClick={() => setIdx(Math.max(0, idx - 1))} disabled={idx === 0}>
            <ChevronLeft className="h-4 w-4" /> Back
          </Button>
          {idx < STEPS.length - 1 ? (
            <Button size="sm" onClick={() => setIdx(idx + 1)}>
              Next <ChevronRight className="h-4 w-4" />
            </Button>
          ) : (
            <Button size="sm" onClick={onClose}>
              Start Exploring
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}
