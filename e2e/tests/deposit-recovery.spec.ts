import { test, expect } from '../support/fixtures';
import { payInvoice } from '../support/stack';
import { evidence } from '../support/evidence';

test.use({ trace: 'off' });

test('does not display a Lightning invoice when its recovery quote cannot be saved', async ({ viewer }) => {
  await viewer.locator('#wallet-btn').click();
  await viewer.getByRole('button', { name: 'Deposit', exact: true }).click();
  await viewer.getByLabel('Amount to deposit').fill('100');
  await viewer.evaluate(() => {
    const write = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (key === 'satstreamr_wallet_proofs') throw new DOMException('Storage full', 'QuotaExceededError');
      write.call(this, key, value);
    };
  });
  await viewer.getByRole('button', { name: 'Get invoice', exact: true }).click();
  await expect(viewer.locator('#dep-err')).toContainText('Could not create and save');
  await expect(viewer.locator('#dep-invoice')).toBeHidden();
  await expect(viewer.locator('#bar-balance')).toHaveText('0 S');
});

for (const failure of ['before issuance', 'lost response', 'local credit failure', 'reload after payment'] as const) {
  test(`Lightning deposit recovery: ${failure}`, async ({ viewer }) => {
    test.setTimeout(75_000);
    let submissions = 0;
    let issued = 0;
    let restores = 0;
    let blockChecks = failure === 'reload after payment';
    let blockRestore = failure === 'lost response';
    await viewer.route('**/v1/mint/quote/bolt11/*', route => blockChecks ? route.abort('failed') : route.continue());
    await viewer.route('**/v1/restore', route => {
      if (route.request().method() !== 'POST') return route.continue();
      restores++;
      return blockRestore ? route.abort('failed') : route.continue();
    });
    await viewer.route('**/v1/mint/bolt11', async route => {
      if (route.request().method() !== 'POST') return route.continue();
      submissions++;
      if (failure === 'before issuance' && submissions === 1) return route.abort('failed');
      const response = await route.fetch();
      expect(response.ok()).toBe(true);
      issued++;
      if (failure === 'lost response' && submissions === 1) return route.abort('failed');
      await route.fulfill({ response });
    });
    await viewer.locator('#wallet-btn').click();
    await viewer.getByRole('button', { name: 'Deposit', exact: true }).click();
    await viewer.getByLabel('Amount to deposit').fill('100');
    await viewer.getByRole('button', { name: 'Get invoice', exact: true }).click();
    const code = viewer.locator('#dep-invoice code');
    await expect(code).toHaveText(/^lnbcrt[0-9a-z]+$/);
    if (failure === 'local credit failure') await viewer.evaluate(() => {
      const write = Storage.prototype.setItem;
      Storage.prototype.setItem = function (key, value) {
        if (key === 'satstreamr_wallet_proofs' && value.includes('"deposits":[]')) {
          Storage.prototype.setItem = write;
          throw new DOMException('Storage full', 'QuotaExceededError');
        }
        write.call(this, key, value);
      };
    });
    const result = await payInvoice((await code.innerText()).trim());
    expect(result.includes('Payment status: SUCCEEDED')).toBe(true);
    if (!blockChecks) await expect(viewer.locator('#dep-err')).toContainText('Check pending deposits', { timeout: 15_000 });
    await expect(viewer.locator('#bar-balance')).toHaveText('0 S');
    if (blockChecks) expect(submissions).toBe(0);
    blockChecks = false;
    await viewer.reload();
    if (blockRestore) {
      await expect(viewer.locator('#pending-deposits')).toContainText('do not pay again');
      await expect(viewer.locator('#bar-balance')).toHaveText('0 S');
      await evidence('deposit-recovery').page(viewer, 'pending');
      blockRestore = false;
      await viewer.getByRole('button', { name: 'Check deposits' }).click();
    }
    await expect(viewer.locator('#bar-balance')).toHaveText('100 S', { timeout: 15_000 });
    await expect(viewer.locator('#pending-deposits')).toHaveCount(0);
    await viewer.reload();
    await expect(viewer.locator('#bar-balance')).toHaveText('100 S');
    expect(issued).toBe(1);
    expect(submissions).toBe(failure === 'before issuance' ? 2 : 1);
    expect(restores).toBe(failure === 'reload after payment' ? 0 : failure === 'lost response' ? 2 : 1);
    const proof = evidence('deposit-recovery');
    const name = failure.replaceAll(' ', '-');
    await proof.page(viewer, name);
    await proof.text(`${name}.txt`, `Paid one 100-sat regtest invoice. Fault: ${failure}. Issuance attempts: ${submissions}. Successful issuances: ${issued}. Restore requests: ${restores}. Balance after second reload: 100 sats.\n`);
  });
}
