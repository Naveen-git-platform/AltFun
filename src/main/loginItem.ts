import type { LaunchAtLoginState } from "../shared/ipc";

/** The slice of Electron's `app` this needs; faked in tests. */
export interface LoginItemApi {
  getLoginItemSettings(): { openAtLogin: boolean };
  setLoginItemSettings(settings: { openAtLogin: boolean }): void;
}

/**
 * "Start AltFun when I sign in to Windows". Windows itself remembers the choice (a Run entry for the
 * current user), so nothing is written to AltFun's own settings and the panel always shows what the
 * system really says.
 *
 * Only the INSTALLED app may register itself: running from source (`npm start`) the program is the bare
 * Electron runtime, and registering that would start an empty Electron window at every sign-in.
 */
export class LaunchAtLogin {
  constructor(
    private readonly api: LoginItemApi,
    private readonly isInstalledApp: boolean,
  ) {}

  state(): LaunchAtLoginState {
    if (!this.isInstalledApp) return { supported: false, enabled: false };
    try {
      return { supported: true, enabled: this.api.getLoginItemSettings().openAtLogin === true };
    } catch {
      return { supported: false, enabled: false };
    }
  }

  /** Applies the choice (ignored when unsupported) and returns the state the system now reports. */
  setEnabled(enabled: boolean): LaunchAtLoginState {
    if (this.isInstalledApp) {
      try {
        this.api.setLoginItemSettings({ openAtLogin: enabled });
      } catch (error) {
        console.warn(`[altfun] could not change launch at login: ${String(error)}`);
      }
    }
    return this.state();
  }
}
