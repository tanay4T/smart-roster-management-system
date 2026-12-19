import type {
  CalendarType,
  Cover,
  FairnessReport,
  Issue,
  Leave,
  RosterChange,
  RosterScore,
  Status,
} from './engine.ts';

export type ErrorCode =
  | 'BAD_INPUT'
  | 'NOT_FOUND'
  | 'VERSION_CONFLICT'
  | 'PUBLISHED_LOCKED'
  | 'INFEASIBLE_REQUEST'
  | 'TIME_BUDGET'
  | 'INTERNAL';

export const ERROR_STATUS: Record<ErrorCode, number> = {
  BAD_INPUT: 400,
  NOT_FOUND: 404,
  VERSION_CONFLICT: 409,
  PUBLISHED_LOCKED: 409,
  INFEASIBLE_REQUEST: 422,
  TIME_BUDGET: 200,
  INTERNAL: 500,
};

export interface ApiSuccess<T> {
  ok: true;
  requestId: string;
  durationMs: number;
  data: T;
}

export interface ApiFailure {
  ok: false;
  requestId: string;
  durationMs: number;
  error: {
    code: ErrorCode;
    message: string;
    details?: unknown;
  };
}

export type ApiResponse<T> = ApiSuccess<T> | ApiFailure;

export interface IssueCounts {
  errors: number;
  warnings: number;
  info: number;
  gaps: number;
}

// ---------- 3.1 generate ----------
export interface GenerateRequest {
  month: string;
  seed?: number;
  restarts?: number;
  timeBudgetMs?: number;
  autoCover?: boolean;
  actor?: string;
}

export interface GenerateResponse {
  rosterId: string;
  version: number;
  month: string;
  status: 'DRAFT';
  partial: boolean;
  runsCompleted: number;
  seed: number;
  counts: IssueCounts & { coversUsed: number };
  issuesBySeverity: {
    ERROR: Issue[];
    WARNING: Issue[];
    INFO: Issue[];
  };
  baselineScore: RosterScore;
  bestScore: RosterScore;
  fairness: FairnessReport;
  notes: string[];
}

// ---------- 3.2 validate ----------
export interface ValidateRequest {
  rosterId: string;
  version?: number;
  proposedEdits?: RosterChange[];
  includeSuggestions?: boolean;
  compareToCurrent?: boolean;
}

export interface ValidateResponse {
  rosterId: string;
  version: number;
  publishable: boolean;
  counts: IssueCounts;
  issues: Issue[];
  diff?: {
    newIssues: Issue[];
    resolvedIssues: Issue[];
  };
}

// ---------- 3.3 apply-change ----------
export type ApplyChangeAction =
  | {
      kind: 'ADD_LEAVE';
      employeeId: string;
      date?: string;
      dates?: string[];
      leaveType: Leave['type'];
    }
  | {
      kind: 'REMOVE_LEAVE';
      changeId?: string;
      employeeId?: string;
      date?: string;
    }
  | {
      kind: 'REVERT_CHANGE';
      changeId: string;
    }
  | {
      kind: 'MANUAL_EDIT';
      editKind?: 'SET_STATUS' | 'ADD_COVER' | 'REMOVE_COVER' | 'SWAP_OFF';
      employeeId: string;
      date?: string;
      status?: Status;
      cover?: Cover;
      swap?: { from: string; to: string };
    }
  | {
      kind: 'APPLY_SUGGESTION';
      suggestionId: string;
    }
  | {
      kind: 'PUBLISH';
    };

export interface ApplyChangeRequest {
  rosterId: string;
  baseVersion: number;
  requestId: string;
  reason: string;
  actor?: string;
  action: ApplyChangeAction;
}

export interface RippleItem {
  brandId: string;
  brandName: string;
  processId: string;
  processName: string;
  date: string;
  beforeHave: number;
  afterHave: number;
  required: number;
}

export interface ApplyChangeResponse {
  rosterId: string;
  version: number;
  changeId: string | null;
  idempotent: boolean;
  publishable: boolean;
  status: 'DRAFT' | 'PUBLISHED';
  counts: IssueCounts;
  newIssues: Issue[];
  resolvedIssues: Issue[];
  remainingIssues: Issue[];
  ripple: RippleItem[];
  droppedCovers: Cover[];
  restoredCovers: Cover[];
  unrestoredCovers: { cover: Cover; reason: string }[];
}

// ---------- 3.4 whatif ----------
export interface WhatIfRequest {
  rosterId: string;
  version?: number;
  changes?: RosterChange[];
  brandUpdates?: {
    processId: string;
    calendar?: CalendarType;
    minStaff?: number;
    minStaffByWeekday?: Partial<Record<number, number>>;
  }[];
  employeeUpdates?: {
    removeEmployeeIds?: string[];
    reassign?: { employeeId: string; addProcessIds?: string[]; removeProcessIds?: string[] }[];
  };
  regenerate?: boolean;
  timeBudgetMs?: number;
}

export interface CellDiff {
  employeeId: string;
  employeeName: string;
  date: string;
  from: Status;
  to: Status;
}

export interface CoverageDiffItem {
  processId: string;
  label: string;
  date: string;
  beforeRequired: number;
  afterRequired: number;
  beforeHave: number;
  afterHave: number;
}

export interface WhatIfResponse {
  rosterId: string;
  version: number;
  regenerated: boolean;
  beforeCounts: IssueCounts;
  afterCounts: IssueCounts;
  newIssues: Issue[];
  resolvedIssues: Issue[];
  cellChanges: CellDiff[];
  coverageDiff: CoverageDiffItem[];
  fairnessBefore: FairnessReport;
  fairnessAfter: FairnessReport;
  promotePayload?: Omit<ApplyChangeRequest, 'requestId'>[];
}
