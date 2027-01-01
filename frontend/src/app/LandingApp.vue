<script setup lang="ts">
import { reactive } from 'vue';
import { formatSats } from '../lib/stream-terms.js';

// Static example, not a connected session.
const RATE = 60;
const meter = reactive({ secs: 252, side: 'streamer' as 'streamer' | 'viewer' });

function clock(secs: number): string {
  const s = Math.max(0, Math.floor(secs));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

// Counts the click only if the operator added Umami to this page. Never delays the link.
function countOpen(from: string): void {
  try { void window.umami?.track('open-app', { from }); } catch { /* A lost count is fine. */ }
}
</script>

<template>
  <header class="container site-nav">
    <a class="brand" href="/" aria-label="Satstreamr home">
      <span class="brand-mark"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#0a0b14" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="6 4 20 12 6 20 6 4"/></svg></span>
      Satstreamr
    </a>
    <nav aria-label="Main">
      <a class="hide-sm" href="#how">How it works</a>
      <a class="hide-sm" href="#uses">Use cases</a>
      <a class="hide-sm" href="#cashu">Cashu</a>
      <a class="hide-sm ext" href="https://github.com/bilthon/satstreamr" target="_blank" rel="noopener">GitHub</a>
      <a class="btn btn-outline btn-sm" href="/app" @click="countOpen('header')">Open app</a>
    </nav>
  </header>

  <main>
  <!-- Hero -->
  <section class="container hero" id="top">
    <div class="hero-copy stack gap-28">
      <a class="powered ext" href="https://cashu.space" target="_blank" rel="noopener">
        <img src="/cashu-nut.png" alt="" width="22" height="25" style="image-rendering: pixelated">
        Pay-per-minute video, powered by Cashu ecash
      </a>
      <h1 class="h1">Get paid for every minute you're live.</h1>
      <p class="lead" style="max-width: 520px">Stream your camera or screen straight to a viewer's browser. They pay a few sats every few seconds. When the payments stop, so does the stream.</p>
      <div class="row gap-14">
        <a class="btn btn-primary btn-lg" href="/app/live" @click="countOpen('start-streaming')">Start streaming</a>
        <a class="btn btn-ghost btn-lg" href="/app#join-card" @click="countOpen('invite')">I have an invite link</a>
      </div>
      <p class="small muted">No account. No KYC. Open source.</p>
    </div>

    <!-- Static illustration with sample values. -->
    <figure class="meter stack gap-16" aria-label="Example of a live session earning sats" style="margin: 0">
      <div class="meter-video">
        <svg width="72" height="72" viewBox="0 0 24 24" fill="none" stroke="#3b4566" stroke-width="1.5" aria-hidden="true"><circle cx="12" cy="8" r="4"/><path d="M4 21c0-4 4-6 8-6s8 2 8 6"/></svg>
        <span class="badge" style="left: 14px"><span class="dot pulse" style="color: #ef4444"></span>LIVE</span>
        <span class="badge mono" style="right: 14px">{{ clock(meter.secs) }}</span>
      </div>
      <div class="row gap-12" style="flex-wrap: nowrap">
        <div class="meter-stat stack gap-4"><span class="eyebrow muted" style="font-size: 12px">Streamer earned</span><span class="v text-orange">{{ formatSats(Math.floor(meter.secs / 60 * RATE)) }} <span class="sat">S</span></span></div>
        <div class="meter-stat stack gap-4"><span class="eyebrow muted" style="font-size: 12px">Rate</span><span class="v">{{ RATE }} <span class="muted" style="font-size: 16px"><span class="sat">S</span>/min</span></span></div>
      </div>
      <div class="row center gap-10 small text-teal meter-line" style="padding: 4px 6px 6px">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>
        <span>Payment #{{ Math.floor(meter.secs / 5) }} received, viewer still watching</span>
      </div>
    </figure>
  </section>

  <!-- How it works: two sides -->
  <section class="band" id="how">
    <div class="container section stack gap-28" style="gap: 48px">
      <div class="row between gap-24" style="align-items: flex-end">
        <div class="stack gap-14" style="max-width: 640px">
          <span class="eyebrow">How it works</span>
          <h2 class="h2">Three steps on each side.</h2>
        </div>
        <div class="segmented" role="group" aria-label="Choose your side">
          <button type="button" :aria-pressed="meter.side === 'streamer'" @click="meter.side = 'streamer'">I'm streaming</button>
          <button type="button" class="teal" :aria-pressed="meter.side === 'viewer'" @click="meter.side = 'viewer'">I'm watching</button>
        </div>
      </div>
      <div class="row gap-24" v-show="meter.side === 'streamer'">
        <div class="step-card"><span class="mono text-orange small">01</span><h3 class="h3">Set your price</h3><p>Pick how many sats you charge and how often the viewer pays, for example 5 sats every 5 seconds.</p></div>
        <div class="step-card"><span class="mono text-orange small">02</span><h3 class="h3">Start the stream</h3><p>Share your camera or screen from the browser. You don't need a balance or an account to go live.</p></div>
        <div class="step-card"><span class="mono text-orange small">03</span><h3 class="h3">Share the link</h3><p>Send the invite to your viewer. Sats land in your wallet while they watch, and you can cash out to Lightning anytime.</p></div>
      </div>
      <div class="row gap-24" v-show="meter.side === 'viewer'">
        <div class="step-card"><span class="mono text-teal small">01</span><h3 class="h3">Top up with Lightning</h3><p>Pay a Lightning invoice and your balance turns into Cashu ecash that lives in your browser, ready to spend in tiny pieces.</p></div>
        <div class="step-card"><span class="mono text-teal small">02</span><h3 class="h3">Accept the terms</h3><p>Open the invite to see the rate, how often you pay and which mint is used, plus how long your balance will last. Join if it works for you.</p></div>
        <div class="step-card"><span class="mono text-teal small">03</span><h3 class="h3">Pay as you watch</h3><p>Every few seconds your browser hands over a small Cashu token. Stop paying and the stream ends, so you never pay for more than you watched.</p></div>
      </div>
    </div>
  </section>

  <!-- Use cases -->
  <section class="container section stack" style="gap: 48px" id="uses">
    <div class="stack gap-14" style="max-width: 640px">
      <span class="eyebrow">Made for</span>
      <h2 class="h2">Anything where your time is the product.</h2>
    </div>
    <div class="row gap-20">
      <div class="use-card"><svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="#10d9a0" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M22 10 12 5 2 10l10 5 10-5z"/><path d="M6 12v5c3 2 9 2 12 0v-5"/></svg><h3 style="font-size: 19px">Lessons and tutoring</h3><p class="small">Students pay for exactly the time they use. No invoices, no chasing payments.</p></div>
      <div class="use-card"><svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="#10d9a0" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg><h3 style="font-size: 19px">Consulting calls</h3><p class="small">Bill by the minute for advice, reviews or support, with payment settled as you talk.</p></div>
      <div class="use-card"><svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="#10d9a0" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="4" width="20" height="13" rx="2"/><path d="M8 21h8M12 17v4"/></svg><h3 style="font-size: 19px">Live demos and Q&amp;A</h3><p class="small">Share your screen for a walkthrough or office hours and get paid while you show.</p></div>
      <div class="use-card"><svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="#10d9a0" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 18V5l12-2v13"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="16" r="3"/></svg><h3 style="font-size: 19px">Private performances</h3><p class="small">Play, teach or perform one on one, priced by the minute instead of by the ticket.</p></div>
    </div>
  </section>

  <!-- Why it's different -->
  <section class="container" style="padding-bottom: clamp(64px, 10vw, 96px)">
    <div class="card lg row" style="gap: 56px">
      <div class="stack gap-16" style="flex: 1 1 340px">
        <h2 style="font-size: clamp(28px, 6.5vw, 36px); line-height: 1.15; letter-spacing: -0.02em">Why it's different</h2>
        <p class="muted" style="line-height: 1.6">Built in the open, for people who want to get paid for their time without handing over their identity or locking into someone else's platform.</p>
        <a href="/how-it-works" style="font-weight: 600">Technical details →</a>
      </div>
      <div class="row" style="flex: 1 1 420px; gap: 28px 32px">
        <div class="why"><h3 style="font-size: 18px">Open source</h3><p class="small">All the code is on GitHub. Read it, audit it, fork it.</p></div>
        <div class="why"><h3 style="font-size: 18px">Self-hostable</h3><p class="small">Run the whole stack, mint included, on your own box.</p></div>
        <div class="why"><h3 style="font-size: 18px">No account, no KYC</h3><p class="small">No sign-up, no email, no ID. Open the page and go.</p></div>
        <div class="why"><h3 style="font-size: 18px">Peer to peer</h3><p class="small">Today's one-to-one sessions run directly between the two browsers.</p></div>
      </div>
    </div>
  </section>

  <!-- Built on Cashu -->
  <section class="container" id="cashu" style="padding-bottom: clamp(64px, 10vw, 96px)">
    <div class="card lg cashu row center" style="gap: 56px">
      <div style="flex: 0 1 200px; display: grid; place-items: center">
        <img src="/cashu-nut.png" alt="Cashu logo" width="156" height="179" style="image-rendering: pixelated">
      </div>
      <div class="stack gap-16" style="flex: 1 1 480px">
        <span class="eyebrow cashu">Built on Cashu</span>
        <h2 style="font-size: clamp(30px, 7vw, 40px); line-height: 1.1; letter-spacing: -0.02em">Digital cash, fast enough to pay every few seconds.</h2>
        <p class="muted" style="font-size: 17px; line-height: 1.6">Cashu is an open ecash protocol for Bitcoin. Its tokens work like banknotes: whoever holds them can spend them, and handing one over needs no payment route and no waiting. That is what lets Satstreamr send a payment alongside the video, over and over, without a hiccup.</p>
        <p class="muted" style="font-size: 17px; line-height: 1.6">Tokens are issued by a mint, which holds the sats behind them and may charge a small fee when you cash out to Lightning. Use a mint you trust, or run your own.</p>
        <div class="row gap-24" style="font-weight: 600">
          <a class="text-cashu ext" href="https://cashu.space" target="_blank" rel="noopener">Learn about Cashu</a>
          <a href="/how-it-works">How Satstreamr uses it →</a>
        </div>
      </div>
    </div>
  </section>

  <!-- Final CTA -->
  <section class="container" style="padding-bottom: clamp(64px, 10vw, 96px)">
    <div class="cta stack center gap-20">
      <h2 style="font-size: clamp(30px, 7vw, 40px); letter-spacing: -0.02em">Ready to go live?</h2>
      <p class="muted" style="font-size: 18px; max-width: 520px">Set your rate, share the link and watch the sats come in.</p>
      <div class="row gap-14" style="justify-content: center">
        <a class="btn btn-primary btn-lg" href="/app" @click="countOpen('footer')">Open Satstreamr</a>
        <a class="btn btn-ghost btn-lg" href="#how">How it works</a>
      </div>
    </div>
  </section>

  </main>

  <section class="container stack gap-10 small muted" id="privacy" style="max-width: 760px; padding-block: 0 48px">
    <h2 style="font-size: 18px; color: var(--ink)">What we measure</h2>
    <p>We keep two separate counts to learn how Satstreamr is used and improve it. Neither one tells us who you are, and they are not linked to each other.</p>
    <p><strong>Visits to this page.</strong> We count visits and clicks here and on the technical page, without cookies. To avoid counting you twice, our own Umami server combines your IP address and browser type into an anonymous code. It does not save the IP address, but it does keep your approximate location and device type. This counter never runs inside the app.</p>
    <p><strong>Finished streams.</strong> When a stream ends, we count it with its approximate length, its price settings, whether a viewer connected and how it ended. We do not record who took part, their IP addresses, the invite link or any payments in this count.</p>
    <p>Satstreamr is open source, so you can also <a href="https://github.com/bilthon/satstreamr/blob/main/INSTALL.md" target="_blank" rel="noopener">run your own copy</a>.</p>
  </section>

  <footer class="site-footer">
    <div class="container inner">
      <span class="row center gap-10">Satstreamr · open source, MIT · built with
        <a class="row center gap-8 text-cashu ext" href="https://cashu.space" target="_blank" rel="noopener"><img src="/cashu-nut.png" alt="" width="14" height="16" style="image-rendering: pixelated">Cashu</a></span>
      <div class="links">
        <a href="#how">How it works</a>
        <a href="/how-it-works">Technical details</a>
        <a href="#privacy">Privacy</a>
        <a class="ext" href="https://github.com/bilthon/satstreamr" target="_blank" rel="noopener">GitHub</a>
        <a class="ext" href="https://njump.me/npub1qqqqqzwwsdha2f5fvel4gtj02rgnw9syyuv4hqywg8unucgc9e3qxsll4h" target="_blank" rel="noopener">Nostr</a>
        <a href="mailto:satstreamr.ouqux@aleeas.com">Email</a>
      </div>
    </div>
  </footer>
</template>
