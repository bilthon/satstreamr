import { test as base, expect, type Page } from '@playwright/test';

export const test = base.extend<{ tutor: Page; viewer: Page }>({
  tutor: async ({ browser, contextOptions }, use) => {
    const context = await browser.newContext(contextOptions);
    try {
      const page = await context.newPage();
      await page.goto('https://producer.localhost:5174/app');
      await use(page);
    } finally {
      await context.close();
    }
  },
  viewer: async ({ browser, contextOptions }, use) => {
    const context = await browser.newContext(contextOptions);
    try {
      const page = await context.newPage();
      await page.goto('https://consumer.localhost:5174/app');
      await use(page);
    } finally {
      await context.close();
    }
  },
});
export { expect };
