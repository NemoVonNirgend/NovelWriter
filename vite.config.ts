import react from '@vitejs/plugin-react'
import { fileURLToPath } from 'node:url'
import { defineConfig, normalizePath } from 'vite'

// Hunspell dictionaries only export their JS entry; the proofreader loads the
// raw .aff/.dic files directly (bundled, offline, never fetched remotely).
const dictionary = (name: string) => normalizePath(fileURLToPath(new URL(`./node_modules/${name}`, import.meta.url)))

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  // Native build products and installed/backup bundles are not web sources.
  // Watching them can overwhelm the dev server during a Mac rebuild.
  server: { watch: { ignored: ['**/src-tauri/target/**', '**/*.app/**'] } },
  // Module workers, so each spelling dictionary is its own file loaded only when chosen.
  worker: { format: 'es' },
  resolve: {
    alias: [
      { find: 'hunspell-en', replacement: dictionary('dictionary-en') },
      { find: 'hunspell-en-gb', replacement: dictionary('dictionary-en-gb') },
      { find: 'hunspell-en-ca', replacement: dictionary('dictionary-en-ca') },
      { find: 'hunspell-en-au', replacement: dictionary('dictionary-en-au') },
      { find: 'hunspell-es', replacement: dictionary('dictionary-es') },
      { find: 'hunspell-fr', replacement: dictionary('dictionary-fr') },
      { find: 'hunspell-ru', replacement: dictionary('dictionary-ru') },
    ],
  },
})
