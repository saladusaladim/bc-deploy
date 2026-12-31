import { mkdir, writeFile } from 'node:fs/promises';
import esbuild from 'esbuild';

const outDir = 'preview';
await mkdir(outDir, { recursive: true });

await esbuild.build({
  entryPoints: ['src/preview/main.tsx'],
  outfile: `${outDir}/preview.js`,
  bundle: true,
  format: 'iife',
  platform: 'browser',
  target: 'es2022',
  jsx: 'automatic',
  loader: { '.css': 'css' },
  sourcemap: false,
  logLevel: 'info',
});

const html = `<!DOCTYPE html>
<html lang="en" class="preview-dark">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>BC Deploy — Dashboard Preview</title>
  <link rel="stylesheet" href="./preview.css" />
</head>
<body>
  <div id="root"></div>
  <script src="./preview.js"></script>
</body>
</html>
`;

await writeFile(`${outDir}/index.html`, html, 'utf8');
console.log(`Preview written to ${outDir}/index.html (add ?theme=light|dark&mode=panel|view to the URL)`);
