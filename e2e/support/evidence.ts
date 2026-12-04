import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { repoRoot } from './stack';

export function evidence(flow: string) {
  const directory = join(repoRoot, '.verify-evidence', flow);
  async function path(name: string) {
    await mkdir(directory, { recursive: true });
    return join(directory, name);
  }
  return {
    async text(name: string, content: string) {
      await writeFile(await path(name), content, 'utf8');
    },
    async page(page: Page, name: string) {
      await this.text(`${name}.aria.txt`,
        `URL: ${page.url()}\n\n${await page.locator('body').ariaSnapshot()}\n`);
      await page.screenshot({ path: await path(`${name}.png`), fullPage: true });
    },
  };
}
