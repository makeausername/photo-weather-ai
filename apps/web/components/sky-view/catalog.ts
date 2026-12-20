// Unmodified HYG and Stellarium data compiled by DarkHours. See /sky/credits.txt.
type FigureFile = { stars: [number, number, number][]; constellations: { lines: number[][] }[] };
export type Star = { x: number; y: number; z: number; mag: number; color: string; name?: string };
const labels: Record<string, string> = {
  Sirius: "天狼星",
  Canopus: "老人星",
  Arcturus: "大角星",
  Vega: "织女星",
  Capella: "五车二",
  Rigel: "参宿七",
  Procyon: "南河三",
  Betelgeuse: "参宿四",
  Altair: "牛郎星",
  Aldebaran: "毕宿五",
  Antares: "心宿二",
  Deneb: "天津四",
  Spica: "角宿一",
  Polaris: "北极星",
  Regulus: "轩辕十四",
  Fomalhaut: "北落师门",
  Pollux: "北河三",
  Castor: "北河二",
  Dubhe: "天枢",
  Merak: "天璇",
  Alkaid: "摇光",
};
function vector(ra: number, dec: number) {
  return { x: Math.cos(ra) * Math.cos(dec), y: Math.sin(ra) * Math.cos(dec), z: Math.sin(dec) };
}
export function parseCatalog(buffer: ArrayBuffer, figures: FigureFile) {
  const view = new DataView(buffer),
    n = view.getUint32(8, true),
    offset = view.getUint32(12, true);
  if (
    view.getUint32(0, true) !== 0x314b534e ||
    view.getUint16(4, true) !== 2 ||
    view.getUint16(6, true) !== 8 ||
    offset !== 16 + 8 * n
  )
    throw new Error("无效的星表");
  const names = new Map<number, string>(
    JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, offset))).names,
  );
  const stars: Star[] = Array.from({ length: n }, (_, i) => {
    const start = 16 + i * 8,
      ra = (view.getUint16(start, true) * Math.PI * 2) / 65535,
      dec = (view.getInt16(start + 2, true) * Math.PI) / 65534;
    const bv = view.getUint8(start + 6);
    return {
      ...vector(ra, dec),
      mag: view.getInt16(start + 4, true) / 100,
      color: bv > 145 ? "#ffd2a0" : bv > 65 ? "#fff8ea" : "#d0e5ff",
      name: labels[names.get(i) ?? ""],
    };
  });
  const vertices = figures.stars.map(([ra, dec]) =>
    vector((ra * Math.PI) / 180, (dec * Math.PI) / 180),
  );
  return { stars, vertices, lines: figures.constellations.flatMap((f) => f.lines) };
}
export type Catalog = ReturnType<typeof parseCatalog>;
let cached: Promise<Catalog> | undefined;
export function loadCatalog() {
  return (cached ??= Promise.all([fetch("/sky/stars.v2.bin"), fetch("/sky/constellations.v1.json")])
    .then(async ([stars, figures]) => {
      if (!stars.ok || !figures.ok) throw new Error("星表加载失败");
      return parseCatalog(await stars.arrayBuffer(), await figures.json());
    })
    .catch((error) => {
      cached = undefined;
      throw error;
    }));
}
