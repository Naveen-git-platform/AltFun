import { describe, expect, it } from "vitest";
import { LaunchAtLogin, type LoginItemApi } from "../src/main/loginItem";

function fakeApi(initial = false): LoginItemApi & { calls: boolean[] } {
  let openAtLogin = initial;
  const calls: boolean[] = [];
  return {
    calls,
    getLoginItemSettings: () => ({ openAtLogin }),
    setLoginItemSettings: (settings) => {
      calls.push(settings.openAtLogin);
      openAtLogin = settings.openAtLogin;
    },
  };
}

describe("LaunchAtLogin", () => {
  it("reflects what the system reports, and applies changes through the system", () => {
    const api = fakeApi(false);
    const login = new LaunchAtLogin(api, true);
    expect(login.state()).toEqual({ supported: true, enabled: false });
    expect(login.setEnabled(true)).toEqual({ supported: true, enabled: true });
    expect(login.setEnabled(false)).toEqual({ supported: true, enabled: false });
    expect(api.calls).toEqual([true, false]);
  });

  it("starts from the system's current value (it may have been changed in Windows settings)", () => {
    expect(new LaunchAtLogin(fakeApi(true), true).state()).toEqual({ supported: true, enabled: true });
  });

  it("when run from source it is unsupported and never registers the bare Electron runtime", () => {
    const api = fakeApi(false);
    const login = new LaunchAtLogin(api, false);
    expect(login.state()).toEqual({ supported: false, enabled: false });
    expect(login.setEnabled(true)).toEqual({ supported: false, enabled: false });
    expect(api.calls).toEqual([]); // negative control: this is the bug the guard prevents
  });

  it("a system error never crashes the app and is reported as unsupported or unchanged", () => {
    const failing: LoginItemApi = {
      getLoginItemSettings: () => {
        throw new Error("denied");
      },
      setLoginItemSettings: () => {
        throw new Error("denied");
      },
    };
    const login = new LaunchAtLogin(failing, true);
    expect(login.state()).toEqual({ supported: false, enabled: false });
    expect(() => login.setEnabled(true)).not.toThrow();
  });
});
