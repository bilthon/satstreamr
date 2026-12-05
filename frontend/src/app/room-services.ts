import type { RoomServices } from './use-room.js';
import { cashuHomeWallet } from '../payments/cashu-home-wallet.js';
import type { CapturedMedia } from '../lib/media-capture.js';
import { createCashuReceiver, createCashuSender, createCashuWallet, validateCashuSessionMint } from '../payments/cashu-session-payments.js';
import { SignalingClient } from '../signaling-client.js';
import { PeerConnection } from '../lib/peer-connection.js';
import { DataChannel } from '../lib/data-channel.js';
import { getMintUrl } from '../lib/config.js';
import { getSignalingUrl } from '../lib/signaling-url.js';

export function createRoomServices(initialMedia?: CapturedMedia): RoomServices {
  let pendingMedia = initialMedia;
  return {
    deposit: cashuHomeWallet.deposit,
    createClient: () => new SignalingClient(getSignalingUrl()),
    createPeer: () => new PeerConnection(),
    createChannel: channel => new DataChannel(channel),
    wallet: createCashuWallet(),
    sender: createCashuSender(),
    createReceiver: createCashuReceiver,
    validateMint: validateCashuSessionMint,
    mintUrl: getMintUrl(),
    isDev: import.meta.env.DEV,
    navigate: url => { window.location.href = url; },
    takeInitialMedia() {
      const stream = pendingMedia;
      pendingMedia = undefined;
      return stream;
    },
  };
}
