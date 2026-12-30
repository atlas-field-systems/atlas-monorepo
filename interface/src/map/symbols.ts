import ms, { type DrawInstruction, type Symbol } from "milsymbol";
import type { Asset, Sighting } from "../core";

const identity = { friendly: "3", hostile: "6", neutral: "4", unknown: "1", suspect: "5" } as const;
type Affiliation = keyof typeof identity;
export const colors: Record<Affiliation, string> = {
  friendly: "#80e0ff", hostile: "#ff8080", neutral: "#aaffaa", unknown: "#ffff80", suspect: "#ffbc01",
};

/** The library draws a suspect in the hostile color, so it gets its own here. */
const colorMode = (sidc: string) => ({
  Civilian: colors.neutral, Friend: colors.friendly, Neutral: colors.neutral, Unknown: colors.unknown, Suspect: colors.suspect,
  Hostile: colors[affiliationOf(sidc) === "suspect" ? "suspect" : "hostile"],
});

/** The six colours Core allows on a Geo feature. Quieter than the affiliation colors above. */
export const featureColors = { red: "#dc8074", orange: "#d59260", yellow: "#d3c275", green: "#82bd94", blue: "#7b9bda", purple: "#ac92db" } as const;

// Symbol set and entity from MIL-STD-2525D.
const assetEntity: Record<Asset["description"]["type"], [string, string]> = {
  rover: ["10", "121900"], quadcopter: ["01", "110400"], "fixed-wing": ["01", "110300"], sensor: ["15", "220100"],
};
const sightingEntity: Record<Sighting["measurement"]["classification"]["kind"], [string, string]> = {
  person: ["27", "110100"], vehicle: ["15", "160100"], vessel: ["30", "140600"], aircraft: ["01", "120100"],
  animal: ["15", "180000"], other: ["15", "000000"],
};
const code = (affiliation: Affiliation, [set, entity]: [string, string]) => "100" + identity[affiliation] + set + "0000" + entity + "0000";

export function assetSymbol({ description }: Asset) {
  const { classification, type } = description;
  const affiliation = classification?.affiliation ?? "friendly";
  return { sidc: classification?.sidc ?? code(affiliation, assetEntity[type]), affiliation };
}
export function sightingSymbol({ measurement }: Sighting) {
  const { kind, affiliation = "unknown" } = measurement.classification;
  return { sidc: code(affiliation, sightingEntity[kind]), affiliation };
}

// The standard leaves these two frames empty, so they get a mark of their own.
const marks: Record<string, DrawInstruction> = {
  27110100: { type: "path", d: "M100,72a10,10 0 1,1 -.01,0z M81,125c0,-38 38,-38 38,0z", fill: "#0b0d0e", stroke: false },
  15000000: { type: "text", text: "?", x: 100, y: 116, textanchor: "middle", fontsize: 46, fontweight: "bold", fontfamily: "Arial", fill: "#0b0d0e", stroke: false },
};
ms.addSymbolPart(function (this: Symbol) {
  const sidc = this.getOptions().sidc!;
  const mark = marks[sidc.slice(4, 6) + sidc.slice(10, 16)];
  return { pre: [], post: mark ? [this.getStyle().fill ? mark : { ...mark, fill: colors[affiliationOf(sidc)] }] : [], bbox: new ms.BBox() };
});
const affiliationOf = (sidc: string) => (Object.keys(identity) as Affiliation[]).find(a => identity[a] === sidc[3])!;

/** Every symbol the page can draw on its own. */
export const everySymbol = (Object.keys(identity) as Affiliation[]).flatMap(affiliation => [
  ...Object.values(assetEntity).map(entity => ({ sidc: code(affiliation, entity), of: "asset" as const })),
  ...Object.values(sightingEntity).map(entity => ({ sidc: code(affiliation, entity), of: "sighting" as const })),
]);

/** Hollow marks a sighting whose exact spot is not known. */
export type Variant = "plain" | "selected" | "lost" | "ghost" | "hollow" | "hollow-selected";
const box = 52;
const ratio = Math.max(2, Math.ceil(devicePixelRatio)); // Sharp, and no bigger than that. The map copies these pictures often.

/** One symbol centred on its anchor, so the map position is exact. */
export function draw(sidc: string, variant: Variant, size: number) {
  const hollow = variant.startsWith("hollow") || variant === "ghost";
  const symbol = new ms.Symbol(sidc, {
    size: size * ratio, civilianColor: false, colorMode: colorMode(sidc), fill: !hollow, ...(hollow && { monoColor: colors[affiliationOf(sidc)] }), strokeWidth: hollow ? 5 : 4,
    outlineWidth: variant === "ghost" ? 0 : 5, outlineColor: "#0b0d0e",
  });
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = box * ratio;
  const context = canvas.getContext("2d")!;
  const anchor = symbol.getAnchor();
  const middle = (box * ratio) / 2;
  context.globalAlpha = variant === "lost" ? 0.45 : 1;
  context.drawImage(symbol.asCanvas(), middle - anchor.x, middle - anchor.y);
  if (variant.endsWith("selected")) {
    const reach = 21 * ratio, arm = 7 * ratio;
    context.lineWidth = 1.75 * ratio;
    context.strokeStyle = "#ffffff";
    context.shadowColor = "#000000";
    context.shadowBlur = 2 * ratio;
    context.beginPath();
    for (const [x, y] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
      context.moveTo(middle + x * (reach - arm), middle + y * reach);
      context.lineTo(middle + x * reach, middle + y * reach);
      context.lineTo(middle + x * reach, middle + y * (reach - arm));
    }
    context.stroke();
  }
  return { image: context.getImageData(0, 0, canvas.width, canvas.height), pixelRatio: ratio };
}

const svgs = new Map<string, string>();
/** The same symbol for lists and headings. */
export function symbolUrl(sidc: string) {
  let url = svgs.get(sidc);
  if (!url) {
    const svg = new ms.Symbol(sidc, { size: 40, civilianColor: false, colorMode: colorMode(sidc), strokeWidth: 5 }).asSVG();
    svgs.set(sidc, url = "data:image/svg+xml," + encodeURIComponent(svg));
  }
  return url;
}

function icon(size: number, paint: (context: CanvasRenderingContext2D) => void) {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size * ratio;
  const context = canvas.getContext("2d")!;
  context.scale(ratio, ratio);
  paint(context);
  return { image: context.getImageData(0, 0, canvas.width, canvas.height), pixelRatio: ratio };
}
/** Points along the heading, just outside the symbol. */
export const headingIcon = () => icon(64, c => {
  c.fillStyle = "#e8ecec";
  c.strokeStyle = "#0b0d0e";
  c.lineWidth = 1.5;
  c.beginPath();
  c.moveTo(32, 3); c.lineTo(37, 11); c.lineTo(32, 9); c.lineTo(27, 11);
  c.closePath();
  c.stroke();
  c.fill();
});
/** A numbered stop. Solid once the Asset has confirmed it, hollow before that. */
export const stopIcon = (label: string, confirmed: boolean) => icon(26, c => {
  c.font = "600 11px Archivo Variable";
  c.textAlign = "center";
  c.lineWidth = 1.5;
  c.fillStyle = confirmed ? "#e8ecec" : "#121516";
  c.strokeStyle = confirmed ? "#0b0d0e" : "#e8ecec";
  if (!confirmed) c.setLineDash([3, 2]);
  c.beginPath();
  c.rect(4, 4, 18, 18);
  c.fill();
  c.stroke();
  c.fillStyle = confirmed ? "#0b0d0e" : "#e8ecec";
  c.fillText(label, 13, 17);
});
export const targetIcon = () => icon(40, c => {
  for (const [color, width] of [["#0b0d0e", 4], ["#ffffff", 1.75]] as const) {
    c.strokeStyle = color;
    c.lineWidth = width;
    c.beginPath();
    c.arc(20, 20, 9, 0, 7);
    for (const [x, y] of [[0, -1], [1, 0], [0, 1], [-1, 0]]) {
      c.moveTo(20 + x * 5, 20 + y * 5);
      c.lineTo(20 + x * 15, 20 + y * 15);
    }
    c.stroke();
  }
});
