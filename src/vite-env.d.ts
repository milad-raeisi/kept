/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** The relay worker's address, e.g. https://video-dl-relay.you.workers.dev */
  readonly VITE_RELAY_URL?: string
}
