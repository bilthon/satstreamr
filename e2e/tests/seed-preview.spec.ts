import { test, expect } from '../support/fixtures';

test.use({ trace: 'off', screenshot: 'off', video: 'off' });

test('regtest phrase requires confirmation, survives reload encrypted and stays outside the payment journal', async ({ viewer }) => {
  await viewer.clock.install();
  await viewer.goto('https://consumer.localhost:5174/app?seed-preview');
  await viewer.getByRole('button', { name: 'Generate test phrase' }).click();
  // Keep the disposable words in the browser, including during confirmation.
  const digest = () => viewer.evaluate(async () => {
    const text = Array.from(document.querySelectorAll('li'), li => li.textContent).join(' ');
    return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))));
  });
  const original = await digest();
  const confirmed = await viewer.evaluate(async () => {
    const words = Array.from(document.querySelectorAll('li'), li => li.textContent);
    document.querySelector<HTMLButtonElement>('button')!.click();
    await Promise.resolve();
    const input = document.querySelector('textarea');
    if (!input || words.length !== 12) return false;
    input.value = words.join(' ');
    input.dispatchEvent(new Event('input'));
    return true;
  });
  expect(confirmed).toBe(true);
  const password = viewer.getByLabel('Local password');
  await password.fill('preview test password');
  await viewer.getByRole('button', { name: 'Encrypt and save' }).click();
  await viewer.getByText('Encrypted test phrase saved', { exact: false }).waitFor();
  await viewer.reload();
  await password.fill('incorrect password');
  const unlock = viewer.getByRole('button', { name: 'Show test phrase' });
  await unlock.click();
  await viewer.getByRole('alert').waitFor();
  await expect(viewer.locator('li')).toHaveCount(0);
  await password.fill('preview test password');
  await unlock.click();
  await viewer.locator('ol').waitFor();
  const recovered = await digest();
  await viewer.clock.fastForward(61_000);
  await expect(unlock).toBeVisible();
  expect(recovered).toEqual(original);
  expect(await viewer.evaluate(() => localStorage.getItem('satstreamr_wallet_proofs') === null)).toBe(true);
});
