import { test, expect } from '../support/fixtures';
import { evidence } from '../support/evidence';
import { fundViewer } from '../support/session';
import { run } from '../support/stack';

const customer = ['exec', 'satstreamr-verify-lnd-customer', 'lncli', '--network=regtest'];

// Keep withdrawal-specific node operations local to this flow.
async function createInvoice() {
  const output = await run('docker', [...customer, 'addinvoice', '--amt', '100']);
  const invoice = JSON.parse(output) as { payment_request: string; r_hash: string };
  expect(invoice.payment_request).toMatch(/^lnbcrt[0-9a-z]+$/);
  expect(invoice.r_hash).toMatch(/^[0-9a-f]{64}$/);
  return { ...invoice, output };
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
