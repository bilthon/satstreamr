import { type Page } from '@playwright/test';
import { test, expect } from '../support/fixtures';
import { evidence } from '../support/evidence';
import { fundViewer, startStream, joinStream } from '../support/session';

// Capture only lifecycle fields: never persist membership secrets, SDP or ICE credentials.
type Frame = { direction: string; type: string; sessionId?: string; peerId?: string;
  code?: string; rejoinToken?: string; tokenPresent: boolean; tokenLength: number };
function captureFrames(page: Page) {
  const frames: Frame[] = [];
  page.on('websocket', socket => {
    for (const direction of ['framesent', 'framereceived'] as const) {
      socket.on(direction, ({ payload }) => {
        let message;
        try { message = JSON.parse(payload.toString()); } catch { return; }
        const token = message.rejoinToken;
        frames.push({ direction, type: message.type, sessionId: message.sessionId,
          peerId: message.peerId, code: message.code,
          rejoinToken: token === undefined ? undefined : '[redacted]',
          tokenPresent: typeof token === 'string' && token.length > 0,
          tokenLength: typeof token === 'string' ? token.length : 0 });
      });
    }
  });
  return frames;
}

// Redact inside the browser so evaluate results (including traces) contain no secret.
async function savedSession(page: Page) {
  return page.evaluate(() => {
    const raw = sessionStorage.getItem('streaming_session');
    if (raw === null) return null;
    const row = JSON.parse(raw);
    const token = row.rejoinToken;
    return { ...row, rejoinToken: '[redacted]',
      tokenPresent: typeof token === 'string' && token.length > 0,
      tokenLength: typeof token === 'string' ? token.length : 0 };
  });
}
const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;
const received = async (page: Page) => parseInt(await page.locator('#sats-received').innerText(), 10);

test('tutor reload rejoins the same slot with its saved token', async ({ tutor, viewer }) => {
  test.setTimeout(90_000);
  const proof = evidence('rejoin');
  const frames = captureFrames(tutor);
  try {
    await fundViewer(viewer, 1000);
    const invite = await startStream(tutor);
    const sessionId = new URL(invite).searchParams.get('session');
    await joinStream(viewer, invite);
    await expect.poll(() => received(tutor), { timeout: 20_000 }).toBeGreaterThan(0);
    const before = await savedSession(tutor);
    await proof.text('token-storage-before.json', json(before));
    expect(before).toMatchObject({ sessionId, role: 'tutor', tokenPresent: true });
    expect(before.tokenLength).toBeGreaterThan(0);
    const roomUrl = tutor.url();
    const boundary = frames.length;
    await tutor.reload();
    await expect.poll(() => frames.slice(boundary).some(frame =>
      frame.direction === 'framereceived' && frame.type === 'session_rejoined'
      && frame.sessionId === sessionId && frame.peerId === before.peerId)).toBe(true);
    expect(frames.slice(boundary)).toEqual(expect.arrayContaining([
      expect.objectContaining({ direction: 'framesent', type: 'rejoin_session',
        sessionId, peerId: before.peerId, tokenPresent: true, tokenLength: before.tokenLength }),
    ]));
    expect(frames.slice(boundary).some(frame => frame.code === 'REJOIN_UNAUTHORIZED')).toBe(false);
    await expect(tutor).toHaveURL(roomUrl);
    await expect(tutor.getByRole('button', { name: 'Start Session', exact: true })).toBeHidden();
    expect(await savedSession(tutor)).toMatchObject({ sessionId, peerId: before.peerId, tokenPresent: true });
    await proof.page(tutor, 'token-rejoined');
  } finally {
    await proof.text('token-frames.json', json(frames));
    await proof.text('token-storage-after.json', json(await savedSession(tutor)));
  }
});

// Known bug #84: after a tutor reload the viewer never answers the tutor's new offer,
// so the payment channel stays connecting and #session-display stays empty. This test
// documents the expected recovery and is expected to fail until #84 is fixed; when it
// starts passing, Playwright reports it, and test.fail should be removed.
test('tutor reload restores the room and viewer payments resume', async ({ tutor, viewer }) => {
  test.fail(true, 'https://github.com/bilthon/satstreamr/issues/84');
  test.setTimeout(90_000);
  const proof = evidence('rejoin');
  const frames = captureFrames(tutor);
  try {
    await fundViewer(viewer, 1000);
    const invite = await startStream(tutor);
    const sessionId = new URL(invite).searchParams.get('session');
    await joinStream(viewer, invite);
    await expect.poll(() => received(tutor), { timeout: 20_000 }).toBeGreaterThan(0);
    const beforeTotal = await received(tutor);
    const before = await savedSession(tutor);
    await proof.text('reload-storage-before.json', json(before));
    expect(before).toMatchObject({ sessionId, role: 'tutor', tokenPresent: true });
    expect(before.tokenLength).toBeGreaterThan(0);
    await proof.page(tutor, 'reload-before');
    const roomUrl = tutor.url();
    const boundary = frames.length;
    await tutor.reload();
    await expect.poll(() => frames.slice(boundary).some(frame =>
      frame.direction === 'framereceived' && frame.type === 'session_rejoined'
      && frame.sessionId === sessionId && frame.peerId === before.peerId)).toBe(true);
    expect(frames.slice(boundary)).toEqual(expect.arrayContaining([
      expect.objectContaining({ direction: 'framesent', type: 'rejoin_session',
        sessionId, peerId: before.peerId, tokenPresent: true, tokenLength: before.tokenLength }),
    ]));
    await expect(tutor).toHaveURL(roomUrl);
    await expect(tutor.getByRole('button', { name: 'Start Session', exact: true })).toBeHidden();
    // Tutor URLs have no session query; the restored room must identify itself in the UI.
    await expect.soft(tutor.locator('#session-display')).toHaveText(`Session: ${sessionId}`);
    await expect(tutor.locator('#dc-status')).toHaveText('payment channel: open');
    const restoredTotal = await received(tutor);
    await proof.page(tutor, 'reload-restored');
    await expect.poll(() => received(tutor), { timeout: 25_000 }).toBeGreaterThan(restoredTotal);
    const firstTotal = await received(tutor);
    await expect.poll(() => received(tutor), { timeout: 20_000 }).toBeGreaterThan(firstTotal);
    const nextTotal = await received(tutor);
    await proof.text('payments.json', json({ sessionId, tutorUrl: tutor.url(), viewerUrl: viewer.url(),
      beforeTotal, restoredTotal, firstTotal, nextTotal }));
    expect(await savedSession(tutor)).toMatchObject({ sessionId, peerId: before.peerId, tokenPresent: true });
    await proof.page(viewer, 'viewer-paid');
  } finally {
    await proof.text('reload-frames.json', json(frames));
    await proof.text('reload-storage-after.json', json(await savedSession(tutor)));
    await proof.page(tutor, 'reload-after');
  }
});

test('bad saved tutor token is refused and clears the saved session', async ({ tutor }) => {
  const proof = evidence('rejoin');
  const frames = captureFrames(tutor);
  try {
    await startStream(tutor);
    const before = await savedSession(tutor);
    await proof.text('bad-token-storage-before.json', json(before));
    expect(before).toMatchObject({ role: 'tutor', tokenPresent: true });
    await proof.page(tutor, 'bad-token-before');
    // Deliberate fault injection: preserve every other field in the application's row.
    await tutor.evaluate(async () => {
      const { updateSession } = await import('/src/lib/session-storage.ts');
      updateSession({ rejoinToken: 'intentionally-invalid-rejoin-token' });
    });
    const corrupted = await savedSession(tutor);
    expect({ ...corrupted, tokenLength: before.tokenLength }).toEqual(before);
    await proof.text('bad-token-storage-corrupted.json', json(corrupted));
    const boundary = frames.length;
    await tutor.reload();
    await expect.poll(() => frames.slice(boundary).some(frame =>
      frame.direction === 'framereceived' && frame.type === 'error'
      && frame.code === 'REJOIN_UNAUTHORIZED')).toBe(true);
    expect(frames.slice(boundary)).toEqual(expect.arrayContaining([
      expect.objectContaining({ direction: 'framesent', type: 'rejoin_session',
        sessionId: before.sessionId, peerId: before.peerId, tokenPresent: true,
        tokenLength: corrupted.tokenLength }),
    ]));
    await expect.poll(() => savedSession(tutor)).toBeNull();
    await expect(tutor.locator('#status')).toHaveText('connected -- configure rate and click Start Session');
    await expect(tutor.locator('#rate-config')).toBeVisible();
    await expect(tutor.getByRole('button', { name: 'Start Session', exact: true })).toBeEnabled();
    expect(frames.slice(boundary).some(frame => frame.type === 'session_rejoined')).toBe(false);
  } finally {
    await proof.text('bad-token-frames.json', json(frames));
    await proof.text('bad-token-storage-after.json', json(await savedSession(tutor)));
    await proof.page(tutor, 'bad-token-after');
  }
});
