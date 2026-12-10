import { readFileSync } from 'node:fs';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const { version } = JSON.parse(readFileSync('package.json', 'utf8')) as { version: string };

export default defineConfig({
  base: '/local-transcriber/',
  define: { __BUILD_NUMBER__: JSON.stringify(version) },
  plugins: [react()],
});
