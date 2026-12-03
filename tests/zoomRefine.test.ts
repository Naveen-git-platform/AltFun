import { describe, expect, it } from "vitest";
import { refineByZoom, shouldRefine, wipeCapturePixels, type PixelFrame } from "../src/main/pointing/zoomRefine";
import type { ChatProvider, StreamChatRequest } from "../src/main/providers/types";

/** A 2000x1000 "physical" display shown at 1000x500 DIP (scale 2). */
function makeFrame(): PixelFrame {
  const width = 2000;
  const height = 1000;
  return { bitmap: Buffer.alloc(width * height * 4), width, height };
}

function fakeChat(reply: string) {
  const requests: StreamChatRequest[] = [];
  const chat: ChatProvider = {
    id: "gemini",
    modelName: "fake",
    isConfigured: () => true,
    streamChat: async (request) => {
      requests.push(request);
      return reply;
    },
  };
  return { chat, requests };
}

function fakeEncoder() {
  const sizes: Array<{ width: number; height: number; maxEdge: number }> = [];
  return {
    sizes,
    encodeJpeg: (_bitmap: Buffer, size: { width: number; height: number }, maxEdge: number) => {
      sizes.push({ ...size, maxEdge });
      return { jpeg: Buffer.from("JPEGDATA"), width: size.width, height: size.height };
    },
  };
}

const displayBounds = { x: 0, y: 0, width: 1000, height: 500 };

describe("refineByZoom", () => {
  it("crops the region around the first answer and maps the model's box back to screen coordinates", async () => {
    const { chat, requests } = fakeChat("[BOX:400,400,600,600:button]"); // centre of the crop
    const encoder = fakeEncoder();
    const point = await refineByZoom({
      chat, frame: makeFrame(), displayBounds, coarse: { x: 500, y: 250 }, question: "where is save", encodeJpeg: encoder.encodeJpeg,
    });
    // the crop is 520x340 DIP around (500,250), so its centre is (500,250)
    expect(point).toEqual({ x: 500, y: 250 });
    // the crop is cut at full resolution: 520x340 DIP at scale 2 = 1040x680 pixels
    expect(encoder.sizes[0]).toMatchObject({ width: 1040, height: 680 });
    expect(requests[0].userPrompt).toBe("where is save");
    expect(requests[0].history).toEqual([]);
    expect(requests[0].images).toHaveLength(1);
  });

  it("a box in the crop's top-left maps to the right place on the screen", async () => {
    const { chat } = fakeChat("[BOX:0,0,100,100:x]"); // crop-local centre (5%,5%) = (26,17) DIP
    const point = await refineByZoom({
      chat, frame: makeFrame(), displayBounds, coarse: { x: 500, y: 250 }, question: "q", encodeJpeg: fakeEncoder().encodeJpeg,
    });
    expect(point?.x).toBeCloseTo(240 + 26);
    expect(point?.y).toBeCloseTo(80 + 17);
  });

  it("keeps the crop inside the screen when the first answer is near an edge", async () => {
    const { chat } = fakeChat("[BOX:0,0,1000,1000:x]");
    const point = await refineByZoom({
      chat, frame: makeFrame(), displayBounds, coarse: { x: 5, y: 5 }, question: "q", encodeJpeg: fakeEncoder().encodeJpeg,
    });
    // the crop is pinned to the top-left corner, so the centre of the whole crop is (260,170)
    expect(point).toEqual({ x: 260, y: 170 });
  });

  it("works on a display that does not start at the origin", async () => {
    const { chat } = fakeChat("[BOX:400,400,600,600:x]");
    const point = await refineByZoom({
      chat,
      frame: makeFrame(),
      displayBounds: { x: -1000, y: 0, width: 1000, height: 500 },
      coarse: { x: -500, y: 250 },
      question: "q",
      encodeJpeg: fakeEncoder().encodeJpeg,
    });
    expect(point).toEqual({ x: -500, y: 250 });
  });

  it("returns null when the close-up has nothing, so the caller keeps the first answer", async () => {
    for (const reply of ["[BOX:none]", "I cannot see it", "[BOX:900,10,100,20:bad]"]) {
      const point = await refineByZoom({
        chat: fakeChat(reply).chat, frame: makeFrame(), displayBounds, coarse: { x: 500, y: 250 }, question: "q",
        encodeJpeg: fakeEncoder().encodeJpeg,
      });
      expect(point).toBeNull();
    }
  });

  it("zeroes the crop it made and the JPEG it sent, and leaves the full frame to its owner", async () => {
    const frame = makeFrame();
    frame.bitmap.fill(9);
    let croppedSeen: Buffer | null = null;
    let jpegSeen: Buffer | null = null;
    await refineByZoom({
      chat: fakeChat("[BOX:1,1,2,2]").chat, frame, displayBounds, coarse: { x: 500, y: 250 }, question: "q",
      encodeJpeg: (bitmap, size) => {
        croppedSeen = bitmap;
        jpegSeen = Buffer.from("JPEGDATA");
        return { jpeg: jpegSeen, width: size.width, height: size.height };
      },
    });
    expect(croppedSeen!.every((byte) => byte === 0)).toBe(true);
    expect(jpegSeen!.every((byte) => byte === 0)).toBe(true);
    expect(frame.bitmap.every((byte) => byte === 9)).toBe(true);
  });

  it("zeroes the JPEG even when the model call fails", async () => {
    let jpegSeen: Buffer | null = null;
    const chat: ChatProvider = {
      id: "gemini",
      modelName: "fake",
      isConfigured: () => true,
      streamChat: async () => {
        throw new Error("down");
      },
    };
    await expect(
      refineByZoom({
        chat, frame: makeFrame(), displayBounds, coarse: { x: 500, y: 250 }, question: "q",
        encodeJpeg: (_bitmap, size) => {
          jpegSeen = Buffer.from("JPEGDATA");
          return { jpeg: jpegSeen, width: size.width, height: size.height };
        },
      }),
    ).rejects.toThrow("down");
    expect(jpegSeen!.every((byte) => byte === 0)).toBe(true);
  });
});

describe("shouldRefine", () => {
  const display = { width: 1920, height: 1080 };
  it("refines small targets", () => {
    expect(shouldRefine({ ymin: 400, xmin: 400, ymax: 440, xmax: 450 }, display)).toBe(true);
  });
  it("skips a target at least 400x200 DIP", () => {
    expect(shouldRefine({ ymin: 100, xmin: 100, ymax: 500, xmax: 500 }, display)).toBe(false);
  });
  it("still refines a wide but short target (a menu bar)", () => {
    expect(shouldRefine({ ymin: 0, xmin: 0, ymax: 30, xmax: 1000 }, display)).toBe(true);
  });
});

describe("wipeCapturePixels", () => {
  it("zeroes every frame and removes it, and is safe to call twice", () => {
    const withFrame = { pixels: { bitmap: Buffer.alloc(8, 5), width: 2, height: 1 } as PixelFrame | undefined };
    const kept = withFrame.pixels!.bitmap;
    const without = {} as { pixels?: PixelFrame };
    wipeCapturePixels([withFrame, without]);
    wipeCapturePixels([withFrame, without]);
    expect(withFrame.pixels).toBeUndefined();
    expect(kept.every((byte) => byte === 0)).toBe(true);
  });
});
