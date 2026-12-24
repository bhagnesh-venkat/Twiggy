import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { viteSingleFile } from 'vite-plugin-singlefile';

export default defineConfig({
  // singlefile: puts all JavaScript and CSS inside index.html, so the server can ship the
  // whole app as one string (see server/scripts/embed-client.mjs).
  plugins: [react(), viteSingleFile()],
  // During `npm run dev`, forward API calls to the Node server on port 3001.
  server: { proxy: { '/api': 'http://localhost:3001' } },
  build: { target: 'es2020' },
});
