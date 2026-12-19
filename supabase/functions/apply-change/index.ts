import { handleApplyChange } from '../_shared/api-handlers.ts';
import type { ApplyChangeRequest } from '../_shared/contracts.ts';
import { serveHandler } from '../_shared/http.ts';

serveHandler<ApplyChangeRequest, unknown>('apply-change', false, handleApplyChange);
