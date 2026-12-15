<script setup lang="ts">
import { onMounted, onUnmounted, reactive } from 'vue';
import { formatSats } from '../lib/stream-terms.js';

// Interval counter kept in step with the 4 s CSS cycle in the page shell.
const flow = reactive({ n: 1 });
let timer: ReturnType<typeof setInterval> | undefined;
onMounted(() => {
  timer = setInterval(() => { flow.n++; }, 4000);
});
onUnmounted(() => clearInterval(timer));
</script>

<template>
  <header class="container site-nav">
    <a class="brand" href="/">
      <span class="brand-mark"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#0a0b14" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="6 4 20 12 6 20 6 4"/></svg></span>
      Satstreamr
    </a>
    <a class="btn btn-outline btn-sm" href="/app">Open app</a>
  </header>

  <section class="container stack gap-16" style="padding-block: clamp(32px, 6vw, 56px) 40px">
    <a class="muted small" href="/">← Back to home</a>
    <span class="eyebrow">Technical details</span>
    <h1 style="font-size: clamp(36px, 7vw, 56px); line-height: 1.05; letter-spacing: -0.03em; max-width: 820px">Video one way, ecash the other.</h1>
    <p class="lead" style="max-width: 760px; font-size: clamp(17px, 4.2vw, 19px)">The streamer and the viewer connect browser to browser over WebRTC. While the video plays, the viewer's browser hands over a small Cashu token every few seconds on a separate data channel. The streamer redeems each one with the mint and confirms it. Lightning only shows up at the edges: to fund the wallet and to cash out.</p>
  </section>

  <!-- Animated flow -->
  <section class="container" style="padding-bottom: clamp(56px, 9vw, 88px)">
    <div class="card stack gap-20" style="border-radius: var(--r-2xl)">
      <div class="flow" role="img" aria-label="Animation: one interval of video travels from the streamer to the viewer, then a Cashu token travels back, the streamer swaps it at the mint and sends an acknowledgement.">
        <div class="node viewer"><svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="#10d9a0" stroke-width="1.8" aria-hidden="true"><rect x="2" y="4" width="20" height="13" rx="2"/><path d="M8 21h8M12 17v4"/></svg><strong>Viewer</strong><span>browser wallet</span></div>
        <div class="node streamer"><svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="#f7931a" stroke-width="1.8" aria-hidden="true"><path d="M23 7l-7 5 7 5V7z"/><rect x="1" y="5" width="15" height="14" rx="2"/></svg><strong>Streamer</strong><span>camera or screen</span></div>
        <div class="node mint" style="gap: 8px"><img src="/cashu-nut.png" alt="" width="18" height="21" style="image-rendering: pixelated"><strong class="text-cashu">Cashu mint</strong></div>
        <div style="position: absolute; right: 12.5%; top: 180px; height: 60px; border-left: 2px dashed rgba(222, 192, 152, .35)"></div>
        <div class="lane" style="top: 84px; border-color: rgba(16, 217, 160, .25)"></div>
        <span class="lane-label" style="top: 56px">VIDEO · one interval at a time</span>
        <div class="lane" style="top: 150px; border-color: rgba(247, 147, 26, .25)"></div>
        <span class="lane-label" style="top: 166px">TOKENS · WebRTC data channel</span>
        <div class="vid">5 s</div>
        <img class="tok" src="/cashu-nut.png" alt="">
        <div class="swap"></div>
        <div class="ack"><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="#10d9a0" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg></div>
      </div>
      <div class="log" aria-live="off">
        <span style="color: var(--ink)">Interval #{{ flow.n }}</span>
        <span class="s1">5 s of video</span>
        <span class="s2">5 <span class="sat">S</span> paid</span>
        <span class="s3">swapped at mint</span>
        <span class="s4">ack</span>
        <span class="ml-auto">total {{ formatSats(flow.n * 5) }} <span class="sat">S</span></span>
      </div>
      <p class="small muted" style="line-height: 1.55">One cycle per interval: 5 seconds of video, 5 sats, one swap, one ack, sped up here. In reality the video is a continuous stream and the payments run alongside it on their own clock; the streamer chooses both the interval and the amount.</p>
    </div>
  </section>

  <!-- Phases -->
  <section class="band">
    <div class="container section stack" style="gap: 36px">
      <div class="stack gap-12" style="max-width: 680px">
        <span class="eyebrow">A session, step by step</span>
        <h2 style="font-size: clamp(28px, 6vw, 38px); line-height: 1.1; letter-spacing: -0.02em">Four phases, two of them on Lightning.</h2>
      </div>
      <div class="row gap-20">
        <div class="phase"><div class="row between center"><span class="mono small text-orange">01</span><span class="tag ln">Lightning</span></div><h3 style="font-size: 20px">Fund</h3><p>The viewer pays a Lightning invoice from the mint and receives Cashu proofs in return. They live in the browser.</p><span class="mono tiny muted">NUT-04 mint</span></div>
        <div class="phase"><div class="row between center"><span class="mono small text-orange">02</span><span class="tag cashu">Cashu</span></div><h3 style="font-size: 20px">Prepare</h3><p>Once the viewer accepts the rate, the wallet splits its proofs into exactly the per-interval amount, before the WebRTC handshake finishes. Every payment is then one clean token with no change.</p><span class="mono tiny muted">NUT-03 swap</span></div>
        <div class="phase"><div class="row between center"><span class="mono small text-orange">03</span><span class="tag cashu">Cashu</span></div><h3 style="font-size: 20px">Stream</h3><p>After any free preview, the viewer sends one token per interval over the data channel. The streamer checks it is unspent, swaps it for fresh proofs and sends an ack. If the viewer runs out, the session ends.</p><span class="mono tiny muted">NUT-07 check · NUT-03 swap</span></div>
        <div class="phase"><div class="row between center"><span class="mono small text-orange">04</span><span class="tag ln">Lightning</span></div><h3 style="font-size: 20px">Cash out</h3><p>Whenever they want, the streamer melts the proofs they collected into a Lightning payment to their own wallet.</p><span class="mono tiny muted">NUT-05 melt</span></div>
      </div>
    </div>
  </section>

  <!-- Why Cashu -->
  <section class="container section row" style="gap: clamp(32px, 5vw, 56px)">
    <div class="stack gap-16" style="flex: 1 1 320px">
      <span class="eyebrow">Why Cashu during the session</span>
      <h2 style="font-size: clamp(28px, 6vw, 38px); line-height: 1.1; letter-spacing: -0.02em">A Lightning payment every few seconds would be fragile.</h2>
      <p class="muted" style="line-height: 1.6">Each Lightning payment needs a route through the network, with latency that varies and paths that can fail. A Cashu token is a bearer note: the viewer sends it as a small blob over the data channel and the streamer settles it with a single request to the mint.</p>
      <p class="muted" style="line-height: 1.6">The cost of that speed is custody: the mint holds the funds behind the tokens.</p>
    </div>
    <div style="flex: 1.3 1 440px; overflow-x: auto">
      <table class="compare">
        <thead><tr><th>Per interval</th><th>Lightning</th><th class="text-cashu">Cashu</th></tr></thead>
        <tbody>
          <tr><td>Settlement time</td><td class="muted">Hundreds of ms, varies</td><td>Tens of ms, steady</td></tr>
          <tr><td>Can a payment fail to route?</td><td class="muted">Yes</td><td>No routing involved</td></tr>
          <tr><td>Fees</td><td class="muted">Depend on route and liquidity</td><td>Set by the mint, known up front</td></tr>
          <tr><td>Custody</td><td>Non-custodial</td><td class="text-amber">The mint holds the funds</td></tr>
        </tbody>
      </table>
    </div>
  </section>

  <!-- Security and trust -->
  <section class="band">
    <div class="container section stack" style="gap: 36px">
      <div class="stack gap-12" style="max-width: 680px">
        <span class="eyebrow">Security and trust</span>
        <h2 style="font-size: clamp(28px, 6vw, 38px); line-height: 1.1; letter-spacing: -0.02em">What you're trusting, and what you're not.</h2>
      </div>
      <div class="row gap-20">
        <div class="trust"><h3 style="font-size: 19px">The mint</h3><p>Viewer and streamer must use the same mint. It issues and settles the tokens, so if it is dishonest or goes offline, unredeemed tokens are lost. Running your own mint keeps that risk with you.</p></div>
        <div class="trust"><h3 style="font-size: 19px">Double spends</h3><p>Before swapping a token, the streamer asks the mint whether its proofs are still unspent (NUT-07). Replayed tokens are caught without keeping a local list of spent proofs.</p></div>
        <div class="trust"><h3 style="font-size: 19px">Transport</h3><p>WebRTC encrypts the data channel with DTLS, so tokens can't be read in transit. The signaling server only relays the connection setup and never sees a token.</p></div>
        <div class="trust warn"><h3 style="font-size: 19px" class="text-amber">What it doesn't protect against</h3><p>Payment and video aren't atomic: a streamer could take a token and stop sending video. What keeps the stakes low is size: each payment covers a single interval, so what's at risk at any moment is one interval's worth, and a shorter interval makes that as small as you want.</p></div>
      </div>
    </div>
  </section>

  <!-- Architecture -->
  <section class="container section stack" style="gap: 32px">
    <div class="stack gap-12">
      <span class="eyebrow">Architecture</span>
      <h2 style="font-size: clamp(28px, 6vw, 38px); line-height: 1.1; letter-spacing: -0.02em">Four pieces, none of them holding your funds but the mint.</h2>
    </div>
    <div class="row" style="gap: 28px 40px">
      <div class="arch"><h3 style="font-size: 18px">Frontend</h3><p>Static app in TypeScript, built with Vite. All wallet logic runs in the browser.</p></div>
      <div class="arch"><h3 style="font-size: 18px">Signaling server</h3><p>A small WebSocket server that exchanges SDP and ICE candidates. It never touches payments.</p></div>
      <div class="arch"><h3 style="font-size: 18px">Cashu mint</h3><p>A standard Nutshell-compatible mint for deposits (NUT-04), swaps (NUT-03), state checks (NUT-07) and withdrawals (NUT-05).</p></div>
      <div class="arch"><h3 style="font-size: 18px">WebRTC</h3><p>Native browser connection. Video and audio go over media tracks, tokens over a separate ordered data channel.</p></div>
    </div>
    <div class="row gap-14">
      <a class="btn btn-ghost ext" href="https://github.com/bilthon/satstreamr" target="_blank" rel="noopener">Read the code on GitHub</a>
      <a class="btn btn-primary" href="/app">Try it now</a>
    </div>
  </section>

  <footer class="site-footer">
    <div class="container inner">
      <a href="/">← satstreamr.com</a>
      <div class="links">
        <a class="ext" href="https://github.com/bilthon/satstreamr" target="_blank" rel="noopener">GitHub</a>
        <a class="ext" href="https://njump.me/npub1qqqqqzwwsdha2f5fvel4gtj02rgnw9syyuv4hqywg8unucgc9e3qxsll4h" target="_blank" rel="noopener">Nostr</a>
        <a href="mailto:satstreamr.ouqux@aleeas.com">Email</a>
      </div>
    </div>
  </footer>
</template>
