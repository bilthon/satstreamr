import { test, expect } from '../support/fixtures';
import { evidence } from '../support/evidence';
import { startStream } from '../support/session';
import { payInvoice } from '../support/stack';

for (const width of [1280, 390]) {
  test(`landing and app routes work at ${width}px`, async ({ tutor }) => {
    const proof = evidence('redesign');
    await tutor.setViewportSize({ width, height: 900 });
    await tutor.goto('https://producer.localhost:5174/');
    await expect(tutor.getByRole('heading', { level: 1 })).toHaveText("Get paid for every minute you're live.");
    await expect(tutor.locator('.site-nav').getByRole('link', { name: 'How it works' })).toBeVisible({ visible: width >= 640 });
    await tutor.getByRole('button', { name: "I'm watching" }).click();
    await expect(tutor.getByRole('heading', { name: 'Accept the terms' })).toBeVisible();
    await expect.poll(() => tutor.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await proof.page(tutor, `landing-${width}`);
    await tutor.getByRole('link', { name: 'Open app', exact: true }).click();
    await expect(tutor.locator('#wallet-btn')).toBeVisible();
    await tutor.locator('#wallet-btn').click();
    await expect(tutor.getByRole('dialog', { name: 'Wallet', exact: true })).toBeVisible();
    await proof.page(tutor, `wallet-${width}`);
    await tutor.keyboard.press('Tab');
    expect(await tutor.evaluate(() => document.activeElement?.closest('dialog')?.id)).toBe('wallet');
    await tutor.keyboard.press('Escape');
    await expect(tutor.getByRole('dialog', { name: 'Wallet', exact: true })).toBeHidden();
    await expect(tutor.locator('#wallet-btn')).toBeFocused();
    await tutor.getByRole('link', { name: 'Technical details', exact: true }).click();
    await expect(tutor).toHaveURL('https://producer.localhost:5174/how-it-works');
    await expect(tutor.getByRole('heading', { level: 1 })).toBeVisible();
    await proof.page(tutor, `technical-${width}`);
  });
}

test('legacy invites open terms directly and a real top-up returns to the terms', async ({ tutor, viewer }) => {
  const invite = new URL(await startStream(tutor));
  await viewer.goto(`https://consumer.localhost:5174/${invite.search}`);
  await expect(viewer).toHaveURL(/\/app\?join=/);
  await expect(viewer.locator('#cstep-confirm')).toBeVisible();
  await viewer.getByRole('button', { name: 'Deposit to join', exact: true }).click();
  await viewer.getByRole('button', { name: '10 min', exact: false }).click();
  await viewer.locator('#q-go').click();
  const invoice = viewer.locator('#cstep-invoice code');
  await expect(invoice).toHaveText(/^lnbcrt[0-9a-z]+$/);
  const bolt11 = (await invoice.innerText()).trim();
  const payment = await payInvoice(bolt11);
  await expect(viewer.locator('#cstep-confirm')).toBeVisible();
  await expect(viewer.locator('#bar-balance')).toHaveText('120 S');
  await expect(viewer.getByRole('button', { name: 'Join stream', exact: true })).toBeVisible();
  const proof = evidence('redesign');
  await proof.text('topup-payment.txt', `bash infra/verify/pay-invoice.sh '${bolt11}'\n${payment}\nBalance after settlement: ${await viewer.locator('#bar-balance').innerText()}\n`);
  await proof.page(viewer, 'topup-returned');
  await viewer.keyboard.press('Escape');
  await expect(viewer.locator('#confirm')).toBeHidden();
});

test('Go live keeps the authorized camera stream and respects Mic off', async ({ tutor }) => {
  await tutor.getByRole('button', { name: 'Start streaming', exact: true }).click();
  await tutor.evaluate(() => {
    const native = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia = async constraints => {
      const stream = await native(constraints);
      document.documentElement.dataset.captureCount = String(Number(document.documentElement.dataset.captureCount ?? 0) + 1);
      document.documentElement.dataset.captureId = stream.id;
      return stream;
    };
  });
  await tutor.getByRole('button', { name: 'Mic on', exact: true }).click();
  await tutor.getByRole('button', { name: 'Start stream and get link', exact: true }).click();
  await expect(tutor.locator('#invite-url')).toBeVisible();
  expect(await tutor.locator('#local-video').evaluate((video: HTMLVideoElement) => {
    const stream = video.srcObject;
    return stream instanceof MediaStream && stream.id === document.documentElement.dataset.captureId
      && stream.getAudioTracks().length === 0 && document.documentElement.dataset.captureCount === '1';
  })).toBe(true);
  await tutor.setViewportSize({ width: 390, height: 900 });
  await expect(tutor.locator('.stage')).toHaveCSS('height', '460px');
  await evidence('redesign').page(tutor, 'session-mobile');
  await tutor.reload();
  await expect(tutor.locator('#invite-url')).toBeVisible();
  await expect.poll(() => tutor.locator('#local-video').evaluate((video: HTMLVideoElement) => {
    const stream = video.srcObject;
    return stream instanceof MediaStream && stream.getVideoTracks().some(track => track.readyState === 'live')
      && stream.getAudioTracks().length === 0;
  })).toBe(true);
  await tutor.getByRole('button', { name: 'End stream', exact: true }).click();
  await expect.poll(() => tutor.locator('#local-video').evaluate((video: HTMLVideoElement) => {
    const stream = video.srcObject;
    return stream instanceof MediaStream && stream.getTracks().every(track => track.readyState === 'ended');
  })).toBe(true);
});
