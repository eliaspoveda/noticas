import { cp } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

export const boardSource = fileURLToPath(new URL('./src', import.meta.url));
export const coreSource = fileURLToPath(new URL('../core/src', import.meta.url));
export const favicon = fileURLToPath(new URL('./favicon.svg', import.meta.url));

export async function copyBoard(output) {
  await cp(favicon, `${output}/favicon.svg`);
  await cp(boardSource, `${output}/src`, { recursive: true });
  // Replace the source-only core re-export with the actual core modules.
  await cp(coreSource, `${output}/src`, { recursive: true });
}
