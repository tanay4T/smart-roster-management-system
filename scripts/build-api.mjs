import esbuild from 'esbuild';

await esbuild.build({
  entryPoints: ['src/server-dispatch.ts'],
  outfile: 'api/_dispatch.mjs',
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node20',
  packages: 'external',
  sourcemap: false,
});

console.log('Bundled src/server-dispatch.ts -> api/_dispatch.mjs');
