import {
  bezierHeadingDegrees,
  bezierPosition,
  planFlight,
  type Point,
} from "../shared/geometry";
import { auraTarget, easeToward } from "../shared/aura";
import { highlightRects } from "../shared/highlightGeometry";
import {
  Channels,
  type OverlayCursorUpdate,
  type OverlayHighlightCommand,
  type OverlayPointCommand,
  type VoiceState,
} from "../shared/ipc";

/** Where the buddy rests relative to the real cursor, so it never covers it. */
const FOLLOW_OFFSET: Point = { x: 35, y: 25 };
const DEFAULT_ROTATION_DEGREES = -35;
const HOLD_AT_TARGET_MS = 3000;
const BUBBLE_FADE_MS = 500;
/** Moving the cursor this far during the flight home cancels it. */
const CANCEL_RETURN_DISTANCE_PX = 100;

type Mode = "following" | "flying-to-target" | "pointing" | "returning";

const buddyElement = document.getElementById("buddy")!;
const triangleElement = document.getElementById("triangle")!;
const bubbleElement = document.getElementById("bubble")!;
const waveformBars = Array.from(document.querySelectorAll<HTMLElement>("#waveform i"));
const auraElement = document.getElementById("aura")!;
let voiceState: VoiceState = "idle";
let auraOpacity = 0;

let mode: Mode = "following";
let cursor: Point = { x: -200, y: -200 };
let buddyPosition: Point = { x: -200, y: -200 };
let rotationDegrees = DEFAULT_ROTATION_DEGREES;
let flightScale = 1;
let isBuddyVisible = false;
let isActiveDisplay = true;
let pointingSession = 0; // invalidates stale timers if pointing is cancelled
let cursorAtReturnStart: Point = cursor;
let audioLevel = 0;
/** Echoed back to main when this point finishes, so main can ignore a stale finish. */
let currentPointSequence = 0;

function render(): void {
  buddyElement.style.transform = `translate(${buddyPosition.x}px, ${buddyPosition.y}px)`;
  triangleElement.style.transform = `rotate(${rotationDegrees}deg) scale(${flightScale})`;
  buddyElement.classList.toggle("visible", isBuddyVisible && isActiveDisplay);
  buddyElement.classList.toggle("navigating", mode !== "following");
}

function followTarget(): Point {
  return { x: cursor.x + FOLLOW_OFFSET.x, y: cursor.y + FOLLOW_OFFSET.y };
}

// ---- main animation loop: smooth cursor following + waveform --------------
function animationFrame(): void {
  if (mode === "following") {
    const target = followTarget();
    buddyPosition = {
      x: buddyPosition.x + (target.x - buddyPosition.x) * 0.35,
      y: buddyPosition.y + (target.y - buddyPosition.y) * 0.35,
    };
    rotationDegrees = DEFAULT_ROTATION_DEGREES;
    flightScale = 1;
  }
  waveformBars.forEach((bar, index) => {
    const envelope = 0.45 + 0.55 * Math.abs(Math.sin(performance.now() / 140 + index * 1.3));
    bar.style.height = `${4 + audioLevel * 18 * envelope}px`;
  });
  // Siri-style edge light: eases toward how bright it should be (voice level while listening).
  const shownHere = isBuddyVisible && isActiveDisplay;
  auraOpacity = easeToward(auraOpacity, auraTarget(voiceState, audioLevel, shownHere));
  auraElement.style.opacity = auraOpacity.toFixed(3);
  render();
requestAnimationFrame(animationFrame);
}

// ---- flight ----------------------------------------------------------------
function flyTo(destination: Point, onArrived: () => void): void {
  const start = { ...buddyPosition };
  const plan = planFlight(start, destination);
  const startedAt = performance.now();
  const session = pointingSession;

  const step = () => {
    if (session !== pointingSession) return; // cancelled
    const progress = Math.min((performance.now() - startedAt) / (plan.durationSeconds * 1000), 1);
    // Ease in-out so the buddy accelerates and settles instead of moving linearly.
    const eased = progress < 0.5 ? 2 * progress * progress : 1 - Math.pow(-2 * progress + 2, 2) / 2;

    buddyPosition = bezierPosition(start, plan.controlPoint, destination, eased);
    rotationDegrees = bezierHeadingDegrees(start, plan.controlPoint, destination, eased);
    flightScale = 1 + Math.sin(eased * Math.PI) * 0.3; // swoop: grows mid-flight
    render();

    if (progress < 1) requestAnimationFrame(step);
    else onArrived();
  };
  requestAnimationFrame(step);
}

async function typeBubbleText(text: string, session: number): Promise<void> {
  bubbleElement.textContent = "";
  bubbleElement.classList.add("shown");
  for (const character of text) {
    if (session !== pointingSession) return;
    bubbleElement.textContent += character;
    await new Promise((resolve) => setTimeout(resolve, 30 + Math.random() * 30));
  }
}

const sleep = (milliseconds: number) => new Promise((resolve) => setTimeout(resolve, milliseconds));

async function pointAt(command: OverlayPointCommand): Promise<void> {
  const session = ++pointingSession;
  currentPointSequence = command.sequence;
  isBuddyVisible = true;
  isActiveDisplay = true;

  // If the buddy wasn't drawn on this display, start from the nearest edge-ish
  // point instead of a stale off-screen position.
  if (buddyPosition.x < 0 || buddyPosition.y < 0) buddyPosition = { x: window.innerWidth / 2, y: 0 };

  mode = "flying-to-target";
  // The triangle's tip (not its centre) should land on the target.
  const destination = { x: command.x + 8, y: command.y + 12 };
  await new Promise<void>((resolve) => flyTo(destination, resolve));
  if (session !== pointingSession) return;

  mode = "pointing";
  rotationDegrees = DEFAULT_ROTATION_DEGREES;
  flightScale = 1;
  await typeBubbleText(command.label ?? "right here!", session);
  await sleep(HOLD_AT_TARGET_MS);
  if (session !== pointingSession) return;

  bubbleElement.classList.remove("shown");
  await sleep(BUBBLE_FADE_MS);
  if (session !== pointingSession) return;

  mode = "returning";
  cursorAtReturnStart = { ...cursor };
  await new Promise<void>((resolve) => flyTo(followTarget(), resolve));
  if (session !== pointingSession) return;

  finishPointing();
}

function finishPointing(): void {
  pointingSession++;
  mode = "following";
  bubbleElement.classList.remove("shown");
  window.altfun.send(Channels.overlayPointFinished, currentPointSequence);
}

// ---- events from the main process -----------------------------------------
window.altfun.on(Channels.overlayCursor, (payload) => {
  const update = payload as OverlayCursorUpdate;
  cursor = { x: update.x, y: update.y };
  // Only the display the cursor is on records its path (other displays' overlays get isActiveDisplay=false).
  if (isTrailOn && update.isActiveDisplay) trailPoints.push({ x: update.x, y: update.y });
  // Pointing pins the buddy to its display, so don't hide it mid-flight.
  if (mode === "following") isActiveDisplay = update.isActiveDisplay;

  if (
    mode === "returning" &&
    Math.hypot(cursor.x - cursorAtReturnStart.x, cursor.y - cursorAtReturnStart.y) > CANCEL_RETURN_DISTANCE_PX
  ) {
    finishPointing(); // the user moved on; snap back to following
  }
});

window.altfun.on(Channels.overlayState, (payload) => {
  voiceState = payload as VoiceState;
  document.body.dataset.state = voiceState;
  buddyElement.dataset.state = payload as VoiceState;
});

window.altfun.on(Channels.overlayAudioLevel, (payload) => {
  audioLevel = Math.max(0, Math.min(1, Number(payload)));
});

window.altfun.on(Channels.overlayVisible, (payload) => {
  isBuddyVisible = payload === true;
});

window.altfun.on(Channels.overlayPoint, (payload) => {
  void pointAt(payload as OverlayPointCommand);
});

// ---- highlight: glow around exact controls or words ------------------------------------------------
const HIGHLIGHT_VISIBLE_MS = 6000;
const HIGHLIGHT_FADE_MS = 500;
const highlightLayer = document.getElementById("highlights")!;
let highlightTimer: ReturnType<typeof setTimeout> | null = null;

function clearHighlight(fade: boolean): void {
  if (highlightTimer) clearTimeout(highlightTimer);
  highlightTimer = null;
  const boxes = Array.from(highlightLayer.children) as HTMLElement[];
  if (!fade) return highlightLayer.replaceChildren();
  for (const box of boxes) box.classList.add("leaving");
  setTimeout(() => {
    for (const box of boxes) box.remove();
  }, HIGHLIGHT_FADE_MS);
}

window.altfun.on(Channels.overlayHighlight, (payload) => {
  const command = payload as OverlayHighlightCommand;
  if (!command || !Array.isArray(command.rects)) return;
  clearHighlight(false);
  for (const rect of highlightRects(command.rects, { width: window.innerWidth, height: window.innerHeight })) {
    const box = document.createElement("div");
    box.className = "hl";
    box.style.left = `${rect.x}px`;
    box.style.top = `${rect.y}px`;
    box.style.width = `${rect.width}px`;
    box.style.height = `${rect.height}px`;
    highlightLayer.append(box);
  }
  highlightTimer = setTimeout(() => clearHighlight(true), HIGHLIGHT_VISIBLE_MS);
});
window.altfun.on(Channels.overlayClearHighlight, () => clearHighlight(true));

// A newer point is happening on another display: stop quietly (main already knows) and let the cursor logic hide us.
window.altfun.on(Channels.overlayCancelPoint, () => {
  pointingSession++;
  mode = "following";
  bubbleElement.classList.remove("shown");
  isActiveDisplay = false;
});

// ---- "circle something": draw the path the cursor takes while the ask hotkey is held ----------------
const trailCanvas = document.getElementById("trail") as HTMLCanvasElement;
const trailContext = trailCanvas.getContext("2d")!;
let trailPoints: Point[] = [];
let isTrailOn = false;
let trailFadeStartedAt: number | null = null;
const TRAIL_FADE_MS = 450;

function sizeTrailCanvas(): void {
  const ratio = window.devicePixelRatio || 1;
  trailCanvas.width = Math.round(window.innerWidth * ratio);
  trailCanvas.height = Math.round(window.innerHeight * ratio);
  trailContext.setTransform(ratio, 0, 0, ratio, 0, 0);
}
sizeTrailCanvas();
window.addEventListener("resize", sizeTrailCanvas);

function drawTrail(now: number): void {
  trailContext.clearRect(0, 0, window.innerWidth, window.innerHeight);
  if (trailPoints.length < 2) return;
  let alpha = 1;
  if (trailFadeStartedAt !== null) {
    alpha = 1 - (now - trailFadeStartedAt) / TRAIL_FADE_MS;
    if (alpha <= 0) {
      trailPoints = [];
      trailFadeStartedAt = null;
      trailContext.clearRect(0, 0, window.innerWidth, window.innerHeight);
      return;
    }
  }
  trailContext.lineCap = "round";
  trailContext.lineJoin = "round";
  trailContext.globalAlpha = alpha;
  trailContext.strokeStyle = "rgba(96, 165, 250, 0.95)";
  trailContext.shadowColor = "rgba(59, 130, 246, 0.9)";
  trailContext.shadowBlur = 10;
  trailContext.lineWidth = 4;
  trailContext.beginPath();
  trailContext.moveTo(trailPoints[0].x, trailPoints[0].y);
  for (const point of trailPoints.slice(1)) trailContext.lineTo(point.x, point.y);
  trailContext.stroke();
  trailContext.globalAlpha = 1;
}

window.altfun.on(Channels.overlayTrailMode, (payload) => {
  if (payload === true) {
    isTrailOn = true;
    trailPoints = [];
    trailFadeStartedAt = null;
  } else {
    isTrailOn = false;
    trailFadeStartedAt = performance.now(); // fade the drawing out instead of snapping it away
  }
});

function trailFrame(now: number): void {
  drawTrail(now);
  requestAnimationFrame(trailFrame);
}
requestAnimationFrame(trailFrame);

requestAnimationFrame(animationFrame);
