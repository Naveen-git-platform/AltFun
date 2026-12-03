import { contextBridge, ipcRenderer, type IpcRendererEvent } from "electron";
import { Channels, type Channel, type AltFunBridge } from "../shared/ipc";

/**
 * The only door between renderer pages and the main process. Channels are
 * allowlisted so even a compromised renderer cannot reach arbitrary IPC.
 */
const allowedChannels = new Set<string>(Object.values(Channels));

function assertAllowed(channel: string): asserts channel is Channel {
  if (!allowedChannels.has(channel)) throw new Error(`Blocked IPC channel: ${channel}`);
}

const bridge: AltFunBridge = {
  send(channel, payload) {
    assertAllowed(channel);
    ipcRenderer.send(channel, payload);
  },
  invoke(channel, payload) {
    assertAllowed(channel);
    return ipcRenderer.invoke(channel, payload);
  },
  on(channel, handler) {
    assertAllowed(channel);
    const listener = (_event: IpcRendererEvent, payload: unknown) => handler(payload);
    ipcRenderer.on(channel, listener);
    return () => ipcRenderer.removeListener(channel, listener);
  },
};

contextBridge.exposeInMainWorld("altfun", bridge);
