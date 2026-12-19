import { handleWhatIf } from '../_shared/api-handlers.ts';
import type { WhatIfRequest } from '../_shared/contracts.ts';
import { serveHandler } from '../_shared/http.ts';

serveHandler<WhatIfRequest, unknown>('whatif', true, handleWhatIf);
