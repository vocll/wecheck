import { build } from 'esbuild';
import { loadDotEnv } from '../server/env.js';

loadDotEnv();

const supabaseUrl = process.env.SUPABASE_URL || '';
const supabasePublishableKey = process.env.SUPABASE_PUBLISHABLE_KEY || '';

await build({
  entryPoints: ['src/client/app.js'],
  bundle: true,
  format: 'esm',
  minify: true,
  outfile: 'public/app.bundle.js',
  define: {
    __SUPABASE_URL__: JSON.stringify(supabaseUrl),
    __SUPABASE_PUBLISHABLE_KEY__: JSON.stringify(supabasePublishableKey),
  },
});

console.log('Built public/app.bundle.js');
