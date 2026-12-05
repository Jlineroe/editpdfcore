// EditPDFcore v1 — estado central y utilidades

export const A4 = { width: 595.28, height: 841.89 };

export const state = {
  fileName: "documento.pdf",
  sources: [], // { id, doc, bytes, name, pageCount }
  pages: [], // { id, sourceId, srcIndex, rotation, width, height, blank }
  annotations: [], // orden de dibujado
  current: 0,
  zoom: 1.1,
  tool: "select",
  selectedId: null,
  dirty: false,
  meta: { title: "", author: "", subject: "", keywords: "" },
  formValues: {}, // `${sourceId}:${srcIndex}:${fieldName}` -> valor
  style: {
    color: "#ef4444",
    highlight: "#facc15",
    size: 16,
    stroke: 3,
    opacity: 0.35,
    bold: false,
  },
};

let sequence = 1;

export const uid = (prefix = "o") =>
  `${prefix}${sequence++}_${Math.random().toString(36).slice(2, 7)}`;

export const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

export const pageById = (id) => state.pages.find((page) => page.id === id);

export const annotationsForPage = (pageId) =>
  state.annotations.filter((ann) => ann.pageId === pageId);

export const selectedAnnotation = () =>
  state.annotations.find((ann) => ann.id === state.selectedId) ?? null;

export const currentPage = () => state.pages[state.current] ?? null;

export function setDirty(value = true) {
  state.dirty = value;
  document.getElementById("dirtyDot")?.toggleAttribute("hidden", !value);
}

export function hexToRgb(hex) {
  const value = hex.replace("#", "");
  const full =
    value.length === 3
      ? value
          .split("")
          .map((char) => char + char)
          .join("")
      : value;
  const int = Number.parseInt(full, 16);
  return {
    r: ((int >> 16) & 255) / 255,
    g: ((int >> 8) & 255) / 255,
    b: (int & 255) / 255,
  };
}

/** Caja en espacio PDF (origen abajo-izquierda) a partir de dos esquinas. */
export function boxFromPoints(a, b) {
  const x = Math.min(a[0], b[0]);
  const y = Math.min(a[1], b[1]);
  return {
    x,
    y,
    w: Math.abs(b[0] - a[0]),
    h: Math.abs(b[1] - a[1]),
  };
}

export function translateAnnotation(ann, dx, dy) {
  ann.x += dx;
  ann.y += dy;
  if (ann.type === "ink") {
    ann.points = ann.points.map(([x, y]) => [x + dx, y + dy]);
  }
}

export function boundsOfPoints(points) {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const [x, y] of points) {
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
  }
  return {
    x: minX,
    y: minY,
    w: Math.max(maxX - minX, 0.5),
    h: Math.max(maxY - minY, 0.5),
  };
}

export const TYPE_LABELS = {
  text: "Texto",
  highlight: "Resaltado",
  rect: "Rectángulo",
  whiteout: "Borrado",
  ink: "Trazo",
  image: "Imagen",
};
