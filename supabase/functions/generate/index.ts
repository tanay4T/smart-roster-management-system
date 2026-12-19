import { handleGenerate } from '../_shared/api-handlers.ts';
import type { GenerateRequest } from '../_shared/contracts.ts';
import { serveHandler } from '../_shared/http.ts';

serveHandler<GenerateRequest, unknown>('generate', false, handleGenerate);
