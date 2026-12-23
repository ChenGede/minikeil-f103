/// <reference types="vite/client" />

import type { MiniKeilApi } from '../../shared/types';

declare global {
  interface Window {
    minikeil: MiniKeilApi;
  }
}

export {};
