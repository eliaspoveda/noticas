import { cp, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

export const boardSource = fileURLToPath(new URL('./src', import.meta.url));
export const coreSource = fileURLToPath(new URL('../core/src', import.meta.url));
export const favicon = fileURLToPath(new URL('./favicon.svg', import.meta.url));

export async function readBoardIndex({ android = false, installable = false } = {}) {
  const version = (await readFile(new URL('../../VERSION', import.meta.url), 'utf8')).trim();
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error('VERSION must be in X.Y.Z format.');
  let html = await readFile(new URL('./index.html', import.meta.url), 'utf8');
  html = html.replace('__NOTICAS_VERSION__', version);
  if (android) {
    html = html.replace('<html lang="en">', '<html lang="en" data-platform="android">')
      .replace("connect-src 'self';", "connect-src 'self'; frame-src 'none';")
      .replace('  <script type="module" src="./src/startup.js"></script>',
        '  <link rel="stylesheet" href="./src/android.css">\n'
        + '  <script type="module" src="./src/android-platform.js"></script>\n'
        + '  <script type="module" src="./src/startup.js"></script>');
  }
  if (installable) {
    html = html.replace('<link rel="icon"', '<link rel="manifest" href="./manifest.webmanifest">\n'
      + '  <link rel="apple-touch-icon" href="./apple-touch-icon.png">\n  <link rel="icon"');
  }
  return html;
}

export async function copyBoard(output) {
  await cp(favicon, `${output}/favicon.svg`);
  await cp(boardSource, `${output}/src`, { recursive: true });
  // Replace the source-only core re-export with the actual core modules.
  await cp(coreSource, `${output}/src`, { recursive: true });
}
