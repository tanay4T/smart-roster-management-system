import { handleValidate } from '../_shared/api-handlers.ts';
import type { ValidateRequest } from '../_shared/contracts.ts';
import { serveHandler } from '../_shared/http.ts';

serveHandler<ValidateRequest, unknown>('validate', true, handleValidate);
