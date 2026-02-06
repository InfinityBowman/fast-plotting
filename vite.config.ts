import { defineConfig } from 'vite';
import { resolve } from 'path';
import { readdirSync, existsSync } from 'fs';

// Auto-discover demo HTML files
function getInputs() {
  const inputs: Record<string, string> = {
    main: resolve(__dirname, 'index.html'),
  };

  const demosDir = resolve(__dirname, 'demos');
  if (existsSync(demosDir)) {
    const demos = readdirSync(demosDir, { withFileTypes: true });
    for (const demo of demos) {
      if (demo.isDirectory()) {
        const htmlPath = resolve(demosDir, demo.name, 'index.html');
        if (existsSync(htmlPath)) {
          inputs[demo.name] = htmlPath;
        }
      }
    }
  }

  return inputs;
}

export default defineConfig({
  root: '.',
  build: {
    rollupOptions: {
      input: getInputs(),
    },
  },
  server: {
    open: true,
  },
});
