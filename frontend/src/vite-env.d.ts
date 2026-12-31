/// <reference types="vite/client" />

declare const __BUILD_STAMP_LABEL__: string;

/** Present only when the operator adds the Umami script to the landing page. */
interface Window { umami?: { track(event: string, data?: Record<string, string>): Promise<unknown> } }
