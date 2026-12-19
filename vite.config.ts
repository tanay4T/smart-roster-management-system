import 'dotenv/config';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

function localApiMiddleware(): Plugin {
  return {
    name: 'local-roster-api',
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        const url = req.url ?? '';
        if (!url.startsWith('/api/')) return next();
        const fnName = url.slice('/api/'.length).split('?')[0];
        if (req.method === 'OPTIONS') {
          res.statusCode = 200;
          res.end('ok');
          return;
        }
        try {
          const chunks: Buffer[] = [];
          for await (const chunk of req) chunks.push(Buffer.from(chunk));
          const raw = Buffer.concat(chunks).toString('utf8');
          const body = raw ? JSON.parse(raw) : {};
          const requestId = String(req.headers['x-request-id'] || crypto.randomUUID());

          // Load TS dispatcher via Vite SSR module loader so edits hot-reload automatically
          const mod = await server.ssrLoadModule('/src/server-dispatch.ts');
          const result = await mod.dispatchApiRequest(fnName, body, requestId);
          res.statusCode = result.status;
          res.setHeader('Content-Type', 'application/json');
          res.end(JSON.stringify(result.body));
        } catch (err) {
          res.statusCode = 500;
          res.setHeader('Content-Type', 'application/json');
          res.end(
            JSON.stringify({
              ok: false,
              error: { code: 'INTERNAL', message: err instanceof Error ? err.message : String(err) },
            }),
          );
        }
      });
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), localApiMiddleware()],
});
