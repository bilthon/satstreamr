# Tip sound

Tip sound plays a short clip for the tutor when a Cashu payment is credited. The person can pick Zap, Coin, Sparkle, or Cash register, or turn the sound off. Zap is the initial choice.

## Sub-features

- `tip-choose` selects a clip from the `Tip sound` menu and plays that clip once.
- `tip-mute` turns the sound off from the speaker button or from `Off`, and keeps the last clip.
- `tip-paid` plays the selected clip when `#sats-received` increases.

## How to get to it (user POV)

- Open the tutor room. The speaker button and the `Tip sound` menu sit at the end of the status line.

## Driving it with verify-satstreamr

Preconditions:

- The start-streaming and join-stream journeys have a live tutor session on this run's signaling server.
- The viewer has a funded wallet, from the deposit journey on `https://consumer.localhost:5174/app`. The streamer's session page is `https://producer.localhost:5174/app/session`.
- `#sats-received` has a known starting number.

- **Choose a clip.** On the tutor page, choose `Coin` in `Tip sound`. The menu shows `Coin` and the button reads `Mute tip sound`.
- **Mute.** Choose the speaker button. The button reads `Unmute tip sound` and the menu shows `Off`.
- **Unmute.** Choose the speaker button again. The menu shows `Coin`.
- **Get paid.** Leave the tutor unmuted. Wait until the viewer has paid one chunk. `#sats-received` is higher than the starting number.
- **Proof.** Save the tutor snapshot before and after the increase to `.verify-evidence/tip-sound/before.aria.txt` and `.verify-evidence/tip-sound/paid.aria.txt`. The paid snapshot shows the larger total. A browser trace of the media request shows `sats-coin.mp3` playing at that moment, saved as `.verify-evidence/tip-sound/playback.txt`.

## Gotchas

- Changing the menu without a credited payment does not prove the sound. The payment is the feature.
- The credited payment has to happen in a session on `ws://127.0.0.1:18080`. A session on port 8080 is the developer's.
- The viewer room does not render `#tip-sound-mute`. A mute control on a `?session=` page is the wrong role.
- `Off` and the speaker button store one mute flag. After unmute, the menu returns to the last clip, not to Zap, unless Zap was the last clip.
