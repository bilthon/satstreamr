import type { Page } from '@playwright/test';
import { test, expect } from '../support/fixtures';
import { fundViewer } from '../support/session';
import { run } from '../support/stack';

test.use({ trace: 'off' });

const app = 'https://consumer.localhost:5174/app';

test('simultaneous wallet tabs admit one writer and reject stale writes after handoff', async ({ viewer }) => {
  const other = await viewer.context().newPage();
  await viewer.goto('about:blank');
  const tabs = [viewer, other];
  await Promise.all(tabs.map(tab => tab.goto(app)));
  await Promise.all(tabs.map(tab => tab.locator('#bar-balance, #wallet-readonly').waitFor()));
  const [owner, secondary] = await viewer.locator('#bar-balance').count() ? [viewer, other] : [other, viewer];
  await expect(owner.locator('#bar-balance')).toHaveText('0 S');
  await expect(secondary.locator('#readonly-balance')).toContainText('0 sats');

  // Exercise the actual Vite modules even though the secondary UI has no payment controls.
  const creditBatch = (tab: Page, id: number) => tab.evaluate(async id => {
    const url = performance.getEntriesByType('resource').find(e => e.name.includes('/lib/wallet-store.ts'))!.name;
    const { updateWallet } = await import(url);
    let accepted = 0;
    for (let i = 0; i < 50; i++) {
      try {
        updateWallet((journal: { proofs: unknown[] }) => {
          journal.proofs.push({ id: 'synthetic', amount: 1, C: 'test', secret: `test-${id}-${i}` });
        });
        accepted++;
      } catch (error) {
        if (!(error instanceof Error) || !error.message.includes('does not control')) throw error;
      }
    }
    return accepted;
  }, id);
  const results = await Promise.all(tabs.map(creditBatch));
  expect(results[tabs.indexOf(owner)]).toBe(50);
  expect(results[tabs.indexOf(secondary)]).toBe(0);
  await expect(secondary.locator('#readonly-balance')).toContainText('50 sats');
  await secondary.getByRole('button', { name: 'Try again' }).click();
  await expect(secondary.locator('#wallet-readonly')).toBeVisible();
  await owner.goto('https://consumer.localhost:5174/');
  await secondary.getByRole('button', { name: 'Try again' }).click();
  await expect(secondary.locator('#bar-balance')).toHaveText('50 S');
  await owner.goBack();
  await expect(owner.locator('#readonly-balance')).toContainText('50 sats');
  expect(await creditBatch(owner, 2)).toBe(0);
  expect(await creditBatch(secondary, tabs.indexOf(secondary))).toBe(50);
  await expect(owner.locator('#readonly-balance')).toContainText('100 sats');
  await secondary.reload();
  await expect(secondary.locator('#bar-balance')).toHaveText('100 S');
});

test('a secondary cannot start media or a session; a crashed owner releases the wallet', async ({ viewer }) => {
  await expect(viewer.locator('#wallet-btn')).toBeVisible();
  const other = await viewer.context().newPage();
  let connections = 0;
  other.on('websocket', ws => { if (ws.url().endsWith('/ws')) connections++; });
  for (const path of ['/live', '/session?session=test']) {
    await other.goto(app + path);
    await expect(other.locator('#wallet-readonly')).toContainText('Wallet in use');
    await expect(other.locator('video')).toHaveCount(0);
  }
  expect(connections).toBe(0);
  await other.goto(app);
  await expect(other.locator('#wallet-readonly')).toBeVisible();
  const devtools = await viewer.context().newCDPSession(viewer);
  const crashed = viewer.waitForEvent('crash');
  void devtools.send('Page.crash').catch(() => {});
  await crashed;
  await other.getByRole('button', { name: 'Try again' }).click();
  await expect(other.locator('#wallet-btn')).toBeVisible();
});

for (const failure of ['missing', 'denied'] as const) {
  test(`read-only without Web Locks: ${failure}`, async ({ viewer }) => {
    await viewer.addInitScript(failure => {
      Object.defineProperty(navigator, 'locks', { value: failure === 'missing' ? undefined : {
        request: async () => { throw new DOMException('Denied', 'SecurityError'); },
      } });
    }, failure);
    await viewer.reload();
    await expect(viewer.locator('#wallet-readonly')).toContainText('Wallet access unavailable');
    await expect(viewer.locator('#wallet-btn')).toHaveCount(0);
  });
}

test('handoff recovers a paid withdrawal once without resurrecting spent inputs', async ({ viewer }) => {
  const context = viewer.context();
  const other = await context.newPage();
  await expect(viewer.locator('#wallet-btn')).toBeVisible();
  await other.goto(app);
  await expect(other.locator('#readonly-balance')).toContainText('0 sats');
  await fundViewer(viewer, 1000);
  await expect(other.locator('#readonly-balance')).toContainText('1,000 sats');
  const customer = ['exec', 'satstreamr-verify-lnd-customer', 'lncli', '--network=regtest'];
  const invoice = JSON.parse(await run('docker', [...customer, 'addinvoice', '--amt', '100']));
  let submissions = 0;
  await context.route('**/v1/melt/bolt11', async route => {
    submissions++;
    const response = await route.fetch();
    expect(response.ok()).toBe(true);
    await route.abort('failed');
  });
  await viewer.locator('#wallet-btn').click();
  await viewer.getByRole('button', { name: 'Withdraw', exact: true }).click();
  await viewer.getByLabel('Paste a Lightning invoice').fill(invoice.payment_request);
  await viewer.locator('#withdraw-pay-btn').click();
  await expect(viewer.locator('#wd-err')).toContainText('Do not pay again');
  await expect(other.locator('#withdraw-pay-btn')).toHaveCount(0);
  await expect(other.locator('#readonly-balance')).not.toContainText('1,000 sats');
  await viewer.close();
  await other.getByRole('button', { name: 'Try again' }).click();
  await expect(other.locator('#withdrawal-notice')).toContainText('Payment sent');
  await other.reload();
  await expect(other.locator('#bar-balance')).toHaveText('899 S');
  await expect(other.locator('#pending-withdrawal')).toHaveCount(0);
  expect(submissions).toBe(1);
  expect(JSON.parse(await run('docker', [...customer, 'lookupinvoice', invoice.r_hash])).state).toBe('SETTLED');
});
