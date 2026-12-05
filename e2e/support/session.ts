import { expect, type Page } from '@playwright/test';
import { payInvoice } from './stack';

export async function fundViewer(viewer: Page, amount = 100) {
  await expect(viewer.locator('#bar-balance')).toHaveText('0 S');
  await viewer.locator('#wallet-btn').click();
  await viewer.getByRole('button', { name: 'Deposit', exact: true }).click();
  await viewer.getByLabel('Amount to deposit').fill(String(amount));
  await viewer.getByRole('button', { name: 'Get invoice', exact: true }).click();
  const invoiceText = viewer.locator('#dep-invoice code');
  await expect(invoiceText).toHaveText(/^lnbcrt[0-9a-z]+$/);
  const invoice = (await invoiceText.innerText()).trim();
  const payment = await payInvoice(invoice);
  expect(payment).toMatch(/^Payment status: SUCCEEDED, preimage: [0-9a-f]{64}$/m);
  await expect(viewer.locator('#dep-paid')).toBeVisible();
  await expect(viewer.locator('#dep-paid')).toContainText(`Received ${amount.toLocaleString('en-US')} S`);
  await expect.poll(async () => Number(
    (await viewer.locator('#bar-balance').innerText()).replace(/\D/g, ''),
  )).toBe(amount);
  await viewer.locator('#wallet-close-btn').click();
  return { invoice, payment };
}

export async function startStream(tutor: Page): Promise<string> {
  await tutor.getByRole('button', { name: 'Start streaming', exact: true }).click();
  await expect(tutor).toHaveURL('https://producer.localhost:5174/app/live');
  // Keep the payment assertions at two sats per ten seconds, independently of defaults.
  await tutor.locator('#rate').fill('2');
  await tutor.getByRole('button', { name: '10 s', exact: true }).click();
  await tutor.getByRole('button', { name: 'Start stream and get link', exact: true }).click();
  await expect(tutor).toHaveURL('https://producer.localhost:5174/app/session');
  await expect(tutor.locator('#invite-url')).toBeVisible();
  await expect(tutor.locator('#invite-url')).toContainText('/app?join=');
  return (await tutor.locator('#invite-url').innerText()).trim();
}

export async function joinStream(viewer: Page, invite: string, beforeAccept?: () => Promise<void>) {
  const url = new URL(invite);
  url.host = new URL(viewer.url()).host;
  await viewer.goto(url.href);
  await expect(viewer.getByRole('dialog', { name: "Here's what this stream costs" })).toBeVisible();
  await expect(viewer.locator('#bar-balance')).toHaveText('1,000 S');
  await beforeAccept?.();
  await viewer.getByRole('button', { name: 'Join stream', exact: true }).click();
  await expect(viewer).toHaveURL(/\/app\/session\?session=/);
  await expect(viewer.locator('#join-confirm-overlay')).toBeHidden();
  await expect(viewer.locator('#dc-status')).toHaveText('payment channel: open');
}
