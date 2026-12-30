import { test, expect } from '../support/fixtures';
import { evidence } from '../support/evidence';
import { fundViewer } from '../support/session';
import { run } from '../support/stack';

test.use({ trace: 'off' });

const customer = ['exec', 'satstreamr-verify-lnd-customer', 'lncli', '--network=regtest'];

// Keep withdrawal-specific node operations local to this flow.
async function createInvoice(amount = 100) {
  const output = await run('docker', [...customer, 'addinvoice', '--amt', String(amount)]);
  const invoice = JSON.parse(output) as { payment_request: string; r_hash: string };
  expect(invoice.payment_request).toMatch(/^lnbcrt[0-9a-z]+$/);
  expect(invoice.r_hash).toMatch(/^[0-9a-f]{64}$/);
  return { ...invoice, output };
}

for (const fault of ['reservation failure', 'before submission', 'lost response', 'missing change', 'local credit failure'] as const) {
  test(`withdrawal recovery: ${fault}`, async ({ viewer }) => {
    await fundViewer(viewer, 1000);
    const invoice = await createInvoice();
    let quotes = 0;
    let submissions = 0;
    let block = fault === 'lost response';
    await viewer.route('**/v1/melt/quote/bolt11', route => {
      quotes++;
      return route.continue();
    });
    let restores = 0;
    await viewer.route('**/v1/restore', route => {
      restores++;
      return route.continue();
    });
    await viewer.route('**/v1/melt/quote/bolt11/*', async route => {
      if (block) return route.abort('failed');
      if (fault !== 'missing change') return route.continue();
      const response = await route.fetch();
      const json = await response.json();
      delete json.change;
      await route.fulfill({ response, json });
    });
    await viewer.route('**/v1/melt/bolt11', async route => {
      submissions++;
      if (fault === 'before submission') return route.abort('failed');
      const response = await route.fetch();
      expect(response.ok()).toBe(true);
      if (fault === 'lost response' || fault === 'missing change') return route.abort('failed');
      await route.fulfill({ response });
    });
    if (fault === 'reservation failure' || fault === 'local credit failure') await viewer.evaluate(reserve => {
      const write = Storage.prototype.setItem;
      Storage.prototype.setItem = function (key, value) {
        if (key === 'satstreamr_wallet_proofs' && Boolean(JSON.parse(value).withdrawal) === reserve) {
          Storage.prototype.setItem = write;
          throw new DOMException('Storage full', 'QuotaExceededError');
        }
        write.call(this, key, value);
      };
    }, fault === 'reservation failure');
    await viewer.locator('#wallet-btn').click();
    await viewer.getByRole('button', { name: 'Withdraw', exact: true }).click();
    await viewer.getByLabel('Paste a Lightning invoice').fill(invoice.payment_request);
    await viewer.locator('#withdraw-pay-btn').click();
    const reserved = fault !== 'reservation failure';
    const paid = reserved && fault !== 'before submission';
    await expect(viewer.locator('#wd-err')).toContainText(reserved ? 'Do not pay again' : 'Could not prepare');
    const balance = viewer.locator('#bar-balance');
    const before = await balance.innerText();
    await viewer.reload();
    if (block || fault === 'before submission') {
      await expect(viewer.locator('#withdrawal-notice')).toContainText('Still pending');
      await expect(balance).toHaveText(before);
      await expect(viewer.locator('#withdraw-pay-btn')).toBeDisabled();
      block = false;
      await viewer.getByRole('button', { name: 'Check withdrawal' }).click();
    }
    if (paid) await expect(viewer.locator('#withdrawal-notice')).toContainText('Payment sent');
    await viewer.reload();
    await expect(balance).toHaveText(paid ? '899 S' : before);
    await expect(viewer.locator('#pending-withdrawal')).toHaveCount(reserved && !paid ? 1 : 0);
    const lookup = await run('docker', [...customer, 'lookupinvoice', invoice.r_hash]);
    expect(JSON.parse(lookup).state).toBe(paid ? 'SETTLED' : 'OPEN');
    if (fault === 'missing change') expect(restores).toBe(1);
    expect(quotes).toBe(1);
    expect(submissions).toBe(reserved ? 1 : 0);
  });
}

test('viewer withdraws 100 sats to a settled regtest Lightning invoice', async ({ viewer }) => {
  const proof = evidence('withdraw');
  const funding = await fundViewer(viewer, 1000);
  await proof.text('deposit-invoice.txt', funding.invoice + '\n');
  await proof.text('deposit-pay-command.txt', `bash infra/verify/pay-invoice.sh '${funding.invoice}'\n`);
  await proof.text('deposit-pay.txt', funding.payment);

  const balance = viewer.locator('#bar-balance');
  const readBalance = async () => Number((await balance.innerText()).replace(/[^0-9]/g, ''));
  const before = await readBalance();
  expect(before).toBe(1000);

  await proof.text('create-command.txt', `docker ${customer.join(' ')} addinvoice --amt 100\n`);
  const invoice = await createInvoice();
  await proof.text('create-invoice.json', invoice.output);
  await proof.text('invoice.txt', invoice.payment_request + '\n');

  await viewer.locator('#wallet-btn').click();
  await viewer.getByRole('button', { name: 'Withdraw', exact: true }).click();
  await viewer.getByLabel('Paste a Lightning invoice').fill(invoice.payment_request);
  await proof.text('pay-action.txt', `URL: ${viewer.url()}\nPaste invoice.txt into #withdraw-invoice-input; click Pay Invoice.\nBalance before: ${before} S\n`);
  await viewer.getByRole('button', { name: 'Pay invoice', exact: true }).click();
  const status = viewer.locator('#wd-done');
  await expect(status).toBeVisible();
  await expect(status).toContainText('Payment sent!');
  await expect.poll(readBalance).toBeLessThan(before);
  await expect(viewer.locator('#wd-form')).toBeHidden();
  await proof.page(viewer, 'paid');

  await proof.text('lookup-command.txt', `docker ${customer.join(' ')} lookupinvoice ${invoice.r_hash}\n`);
  const lookup = await run('docker', [...customer, 'lookupinvoice', invoice.r_hash]);
  await proof.text('lookup.txt', lookup);
  expect(JSON.parse(lookup).state).toBe('SETTLED');
  // Read the visible balance again after the independent settlement check.
  const after = await readBalance();
  expect(after).toBeLessThan(before);
  expect(after).toBeGreaterThanOrEqual(0);
  await proof.text('balance.txt', `URL: ${viewer.url()}\nBefore: ${before} S\nAfter settlement: ${after} S\n`);
});

test('an invoice above the balance shows an error and cannot be retried until it changes', async ({ viewer }) => {
  await viewer.setViewportSize({ width: 390, height: 844 });
  await fundViewer(viewer, 100);
  await viewer.locator('#wallet-btn').click();
  await viewer.getByRole('button', { name: 'Withdraw', exact: true }).click();
  const field = viewer.getByLabel('Paste a Lightning invoice');
  const pay = viewer.locator('#withdraw-pay-btn');
  await field.fill((await createInvoice(100)).payment_request);
  await pay.click();
  const error = viewer.locator('#wd-err');
  await expect(error).toContainText('Balance too low');
  await expect(error).toHaveCSS('color', 'rgb(255, 138, 138)');
  await expect(pay).toBeDisabled();
  await evidence('withdraw').page(viewer, 'too-low-390');
  const suggested = Number((await error.innerText()).match(/Request (\d+) sats/)![1]);
  await field.fill((await createInvoice(suggested)).payment_request);
  await expect(error).toBeHidden();
  await expect(pay).toBeEnabled();
  await pay.click();
  await expect(viewer.locator('#wd-done')).toContainText('Payment sent!');
});
