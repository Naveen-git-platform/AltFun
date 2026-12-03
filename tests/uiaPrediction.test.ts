import { describe, expect, it } from "vitest";
import { targetCentre } from "../src/main/devtools/uiaPrediction";
import type { UiaSnapshot } from "../src/main/pointing/uiaProtocol";

const controls: UiaSnapshot = {
  window: { title: "App", rect: { x: 0, y: 0, width: 1000, height: 800 } },
  elements: [
    { id: 1, name: "Save", type: "Button", rect: { x: 100, y: 20, width: 60, height: 24 } },
    { id: 2, name: "Open", type: "Button", rect: { x: 200, y: 20, width: 40, height: 24 } },
  ],
};

describe("targetCentre (the rule the real-app measurement shares with the app)", () => {
  it("is the centre of the named control in physical pixels", () => {
    expect(targetCentre(controls, 1)).toEqual({ x: 130, y: 32 });
    expect(targetCentre(controls, 2)).toEqual({ x: 220, y: 32 });
  });

  it("an invented number, no number, or no list gives nothing (never a wrong control)", () => {
    expect(targetCentre(controls, 9)).toBeNull();
    expect(targetCentre(controls, null)).toBeNull();
    expect(targetCentre(null, 1)).toBeNull();
  });
});
