// Build only the offline public demo. The full app always uses npm run build
// and its backend configuration checks, including on nonproduction targets.
import { resolve, relative } from 'node:path';
import { readFileSync } from 'node:fs';
import { build } from 'vite';

if (process.env.VERCEL_ENV !== 'preview') throw new Error('Offline previews only');

const allowed = new Set([
  'preview/index.html',
  'preview/demo.jsx',
  'src/components/DemoWorkspace.tsx',
  'src/hooks/useViewportHeight.ts',
  'src/components/FormattedMessage.tsx',
  'src/styles/Theme.css',
  'src/styles/ChatInterface.css',
  'src/styles/ChatWorkspace.css',
  'src/styles/Transcript.css',
  'src/styles/CompactComposer.css',
  'src/styles/DemoWorkspace.css',
  'src/styles/mobile.css',
  'src/styles/FormattedMessage.css',
]);

await build({
  root: resolve('preview'),
  configFile: false,
  envFile: false,
  envPrefix: [],
  publicDir: false,
  build: { outDir: resolve('dist'), emptyOutDir: true },
  plugins: [{
    name: 'offline-preview-isolation',
    buildStart() {
      this.emitFile({ type: 'asset', fileName: 'assets/mark.svg', source: readFileSync('public/prismatix-arctic-mark.svg', 'utf8') });
    },
    generateBundle(_, bundle) {
      for (const id of this.getModuleIds()) {
        if (id.startsWith('\0')) continue;
        const path = relative(process.cwd(), id.split('?')[0]).replaceAll('\\', '/');
        if (!allowed.has(path) && !/^node_modules\/(react|react-dom|scheduler)\//.test(path)) {
          this.error(`Unexpected offline demo dependency: ${path}`);
        }
      }
      for (const file of Object.values(bundle)) {
        const contents = file.type === 'chunk' ? file.code : String(file.source);
        if (/supabase\.co|VITE_SUPABASE|VITE_ROUTER|\/functions\/v1\//i.test(contents)) {
          this.error('Backend reference found in offline demo');
        }
      }
    },
  }],
});
