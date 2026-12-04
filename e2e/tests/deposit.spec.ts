import { test, expect } from '../support/fixtures';
import { evidence } from '../support/evidence';
import { payInvoice, run } from '../support/stack';

test('viewer deposits 100 sats through regtest Lightning', async ({ viewer, tutor }) => {
  const proof = evidence('deposit');
  const balance = viewer.locator('#balance-display');
  await expect(balance).toHaveText('0 S');
  await expect(tutor.locator('#balance-display')).toHaveText('0 S');

  await viewer.getByRole('button', { name: 'Deposit', exact: true }).click();
  await expect(viewer.getByRole('dialog', { name: 'Deposit via Lightning' })).toBeVisible();
  await viewer.getByLabel('Amount in satoshis').fill('100');
  await viewer.getByRole('button', { name: 'Generate Invoice', exact: true }).click();
  const invoiceText = viewer.locator('#deposit-invoice-text');
  await expect(invoiceText).toHaveText(/^lnbcrt[0-9a-z]+$/);
  const invoice = (await invoiceText.innerText()).trim();
  await proof.text('invoice.txt', invoice + '\n');
  await proof.text('pay-command.txt', `bash infra/verify/pay-invoice.sh '${invoice}'\n`);
  const payment = await payInvoice(invoice);
  await proof.text('pay.txt', payment);
  expect(payment).toMatch(/^Payment status: SUCCEEDED, preimage: [0-9a-f]{64}$/m);

  await expect(viewer.locator('#deposit-status')).toHaveText('Deposited 100 S!', { timeout: 8_000 });
  await expect(balance).toHaveText('100 S');
  await proof.page(viewer, 'paid');
  await proof.text('mint-info.json', await run('curl', ['-fsS', 'http://127.0.0.1:13338/v1/info']));

  // The success message resets after eight seconds; the credited wallet must not.
  await expect(viewer.locator('#deposit-status')).toHaveText('', { timeout: 12_000 });
  await expect(balance).toHaveText('100 S');
  await expect(tutor.locator('#balance-display')).toHaveText('0 S');
  await proof.text('balance.txt', `URL: ${viewer.url()}\nAfter dialog reset: ${await balance.innerText()}\n`);
});
