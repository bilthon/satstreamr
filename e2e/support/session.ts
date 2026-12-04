import { expect, type Page } from '@playwright/test';
import { payInvoice } from './stack';

// Fund the fresh viewer through the home deposit UI and T1's regtest payer.
export async function fundViewer(viewer: Page, amount = 100) {
  await expect(viewer.locator('#balance-display')).toHaveText('0 S');
  await viewer.getByRole('button', { name: 'Deposit', exact: true }).click();
  await viewer.getByLabel('Amount in satoshis').fill(String(amount));
  await viewer.getByRole('button', { name: 'Generate Invoice', exact: true }).click();
  const invoiceText = viewer.locator('#deposit-invoice-text');
  await expect(invoiceText).toHaveText(/^lnbcrt[0-9a-z]+$/);
  const invoice = (await invoiceText.innerText()).trim();
  const payment = await payInvoice(invoice);
  expect(payment).toMatch(/^Payment status: SUCCEEDED, preimage: [0-9a-f]{64}$/m);
  await expect(viewer.locator('#deposit-status')).toHaveText(`Deposited ${amount} S!`);
  await expect.poll(async () => Number(
    (await viewer.locator('#balance-display').innerText()).replace(/\D/g, ''),
  ), { message: 'home balance matches the deposit, independent of grouping separators' }).toBe(amount);
  await viewer.getByRole('dialog', { name: 'Deposit via Lightning' })
    .getByRole('button', { name: 'Close', exact: true }).click();
  return { invoice, payment };
}

// Start the default tutor session and return the invite URL shown by the UI.
export async function startStream(tutor: Page): Promise<string> {
  await tutor.getByRole('button', { name: 'Start Streaming', exact: true }).click();
  await expect(tutor).toHaveURL('https://producer.localhost:5174/room.html');
  await expect(tutor.locator('#rate-config')).toBeVisible();
  await tutor.getByRole('button', { name: 'Start Session', exact: true }).click();
  await expect(tutor.locator('#invite-url')).toBeVisible();
  await expect(tutor.locator('#invite-url')).toContainText('/room.html?session=');
  return (await tutor.locator('#invite-url').innerText()).trim();
}

// Join on the viewer origin, optionally inspect consent, then accept the rate.
export async function joinStream(viewer: Page, invite: string, beforeAccept?: () => Promise<void>) {
  const session = new URL(invite).searchParams.get('session');
  expect(session).toBeTruthy();
  await viewer.getByPlaceholder('Session ID', { exact: true }).fill(session!);
  await viewer.getByRole('button', { name: 'Join', exact: true }).click();
  await expect(viewer).toHaveURL(`https://consumer.localhost:5174/room.html?session=${encodeURIComponent(session!)}`);
  await expect(viewer.getByRole('alertdialog', { name: 'Confirm Join' })).toBeVisible();
  await expect(viewer.locator('#dc-status')).toHaveText('payment channel: —');
  await beforeAccept?.();
  await viewer.getByRole('button', { name: 'Accept & Join', exact: true }).click();
  await expect(viewer.locator('#dc-status')).toHaveText('payment channel: open');
}
