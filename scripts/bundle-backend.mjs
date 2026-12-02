import * as esbuild from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');

async function bundleBackend() {
  const apiDir = path.join(rootDir, 'api');
  fs.mkdirSync(apiDir, { recursive: true });

  await esbuild.build({
    entryPoints: [path.join(rootDir, 'server.ts')],
    outfile: path.join(rootDir, 'server.js'),
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node20',
    packages: 'external',
    sourcemap: false,
    logLevel: 'info',
  });

  const apiEndpoints = [
    { name: 'health', exportName: 'healthHandler', extraConfig: '' },
    { name: 'proxy', exportName: 'proxyHandler', extraConfig: 'export const config = { maxDuration: 30 };\n' },
    { name: 'stream', exportName: 'streamHandler', extraConfig: 'export const config = { maxDuration: 30 };\n' },
  ];

  for (const endpoint of apiEndpoints) {
    const stdinContents = `
      import { ${endpoint.exportName} } from './server/apiHandlers.ts';
      ${endpoint.extraConfig}
      export default ${endpoint.exportName};
    `;
    await esbuild.build({
      stdin: {
        contents: stdinContents,
        resolveDir: rootDir,
        sourcefile: `api_${endpoint.name}_entry.ts`,
        loader: 'ts',
      },
      outfile: path.join(apiDir, `${endpoint.name}.mjs`),
      bundle: true,
      platform: 'node',
      format: 'esm',
      target: 'node20',
      packages: 'external',
      sourcemap: false,
      logLevel: 'info',
    });
  }
}

bundleBackend().catch((err) => {
  console.error('[Soranix] Backend bundle failed:', err);
  process.exit(1);
});
