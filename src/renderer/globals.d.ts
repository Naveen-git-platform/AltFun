import type { AltFunBridge } from "../shared/ipc";

declare global {
  interface Window {
    altfun: AltFunBridge;
  }
}

export {};
