/**
 * The "glass" look of the panel and the answer pop-up: a translucent window with Windows' own acrylic blur
 * behind it. Pure and Electron-free so the decision is unit tested.
 *
 * Windows 11 22H2 (build 22621) is the first version where Electron's \`backgroundMaterial\` works; on anything
 * older the windows keep the solid dark background they always had, and the page's glass styling stays off
 * (it is switched on only when the page is told \`?glass=1\`).
 */
export const ACRYLIC_MIN_BUILD = 22621;

/** "10.0.26300" -> 26300; anything unreadable -> 0 (treated as unsupported). */
export function windowsBuild(systemVersion: string): number {
  const parts = systemVersion.split(".");
  const build = Number(parts[2]);
  return Number.isInteger(build) && build > 0 ? build : 0;
}

export function supportsAcrylic(systemVersion: string, platform: string = process.platform): boolean {
  return platform === "win32" && windowsBuild(systemVersion) >= ACRYLIC_MIN_BUILD;
}

export interface GlassWindowOptions {
  backgroundColor: string;
  backgroundMaterial?: "acrylic";
}

export const SOLID_BACKGROUND = "#16181d";

/** Window options for a glass window, or the solid fallback. */
export function glassWindowOptions(glass: boolean): GlassWindowOptions {
  return glass ? { backgroundColor: "#00000000", backgroundMaterial: "acrylic" } : { backgroundColor: SOLID_BACKGROUND };
}
