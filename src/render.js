// EditPDFcore v1 — carga y renderizado de PDFs

import * as pdfjsLib from "../vendor/pdf.min.mjs";
import { ocrSupported, recognizeCanvas } from "./ocr.js";
import {
  state,
  pageById,
  annotationsForPage,
  setDirty,
  uid,
} from "./state.js";

pdfjsLib.GlobalWorkerOptions.workerSrc = new URL(
  "../vendor/pdf.worker.min.mjs",
  import.meta.url,
).href;

const CMAP_URL = new URL("../vendor/cmaps/", import.meta.url).href;
const FONT_URL = new URL("../vendor/standard_fonts/", import.meta.url).href;

/** @type {Map<string, {entry:any, viewport:any, el:HTMLElement, surface:HTMLElement, overlay:HTMLElement, index:number}>} */
export const pageViews = new Map();

const pageCache = new Map();
const textCache = new Map();
const formCache = new Map();
const advanceCache = new Map();
const ocrCache = new Map();
let renderToken = 0;
let ocrToken = 0;

// Una página con menos caracteres que esto se considera escaneada (sin capa
// de texto útil) y se le aplica OCR al abrir el documento.
const MIN_TEXT_CHARS = 12;

/** Libera las páginas y textos cacheados del documento anterior. */
export function resetRenderCaches() {
  pageCache.clear();
  textCache.clear();
  formCache.clear();
  advanceCache.clear();
  ocrCache.clear();
  ocrToken += 1;
}

function hasUsableText(items) {
  let count = 0;
  for (const item of items ?? []) {
    if (!item?.str) continue;
    count += item.str.replace(/\s+/g, "").length;
    if (count >= MIN_TEXT_CHARS) return true;
  }
  return false;
}

export function initPdfjs() {
  // Cada documento crea su propio worker a partir de workerSrc. Así se puede
  // liberar con loadingTask.destroy() sin romper el worker compartido que
  // usan los demás documentos abiertos.
}

function documentOptions(bytes, password) {
  return {
    data: bytes.slice(0),
    password: password ?? undefined,
    cMapUrl: CMAP_URL,
    cMapPacked: true,
    standardFontDataUrl: FONT_URL,
  };
}

export async function loadSource(bytes, name, { password = null, id = null } = {}) {
  const task = pdfjsLib.getDocument(documentOptions(bytes, password));
  const doc = await task.promise;
  const source = {
    id: id ?? uid("src"),
    doc,
    task,
    bytes,
    name,
    password,
    pageCount: doc.numPages,
    encrypted: Boolean(password),
    // Documento aparte solo para extraer texto. pdf.js 6 pierde la capa de
    // texto de las fuentes estándar cuando la página ya se ha renderizado,
    // así que la extracción se hace en una instancia que nunca se dibuja.
    textDoc: null,
    textTask: null,
    textLoading: null,
    // Documento aparte para medir avances con el operator list (pdf.js solo
    // devuelve las métricas completas si la página no se ha extraído antes).
    advanceDoc: null,
    advanceTask: null,
    advanceLoading: null,
  };
  state.sources.push(source);
  return source;
}

async function getTextDocument(source) {
  if (source.textDoc) return source.textDoc;
  if (!source.textLoading) {
    source.textLoading = (async () => {
      try {
        const task = pdfjsLib.getDocument(
          documentOptions(source.bytes, source.password),
        );
        source.textTask = task;
        const doc = await task.promise;
        source.textDoc = doc;
        return doc;
      } catch (error) {
        console.warn("No se pudo abrir el documento de texto:", error);
        return source.doc;
      } finally {
        source.textLoading = null;
      }
    })();
  }
  return source.textLoading;
}

async function getAdvanceDocument(source) {
  if (source.advanceDoc) return source.advanceDoc;
  if (!source.advanceLoading) {
    source.advanceLoading = (async () => {
      try {
        const task = pdfjsLib.getDocument(
          documentOptions(source.bytes, source.password),
        );
        source.advanceTask = task;
        const doc = await task.promise;
        source.advanceDoc = doc;
        return doc;
      } catch (error) {
        console.warn("No se pudo abrir el documento de métricas:", error);
        return source.doc;
      } finally {
        source.advanceLoading = null;
      }
    })();
  }
  return source.advanceLoading;
}

export async function addSourcePages(source, { at = null } = {}) {
  const entries = [];
  for (let index = 0; index < source.pageCount; index += 1) {
    const pdfPage = await getPdfPageBySource(source.id, index);
    const width = pdfPage.view[2] - pdfPage.view[0];
    const height = pdfPage.view[3] - pdfPage.view[1];
    entries.push({
      id: uid("p"),
      sourceId: source.id,
      srcIndex: index,
      rotation: 0,
      width,
      height,
      blank: false,
    });
  }
  if (at === null || at >= state.pages.length) {
    state.pages.push(...entries);
  } else {
    state.pages.splice(at, 0, ...entries);
  }
  return entries;
}

export function addBlankPage(afterIndex, size) {
  const entry = {
    id: uid("p"),
    sourceId: null,
    srcIndex: -1,
    rotation: 0,
    width: size?.width ?? 595.28,
    height: size?.height ?? 841.89,
    blank: true,
  };
  state.pages.splice(afterIndex + 1, 0, entry);
  return entry;
}

export function duplicatePage(pageId) {
  const index = state.pages.findIndex((page) => page.id === pageId);
  if (index < 0) return null;
  const source = state.pages[index];
  const copy = {
    ...source,
    id: uid("p"),
    rotation: source.rotation,
  };
  const clones = annotationsForPage(pageId).map((ann) => ({
    ...structuredClone(ann),
    id: uid("a"),
    pageId: copy.id,
  }));
  state.pages.splice(index + 1, 0, copy);
  state.annotations.push(...clones);
  return copy;
}

async function getPdfPageBySource(sourceId, index) {
  const key = `${sourceId}:${index}`;
  if (!pageCache.has(key)) {
    const source = state.sources.find((item) => item.id === sourceId);
    pageCache.set(key, source.doc.getPage(index + 1));
  }
  return pageCache.get(key);
}

export async function getPdfPage(entry) {
  if (entry.blank) return null;
  return getPdfPageBySource(entry.sourceId, entry.srcIndex);
}

export async function getTextItems(entry) {
  if (entry.blank) return [];
  const key = `${entry.sourceId}:${entry.srcIndex}`;
  if (!textCache.has(key)) {
    const source = state.sources.find((item) => item.id === entry.sourceId);
    const doc = source ? await getTextDocument(source) : null;
    const pdfPage = doc
      ? await doc.getPage(entry.srcIndex + 1)
      : await getPdfPage(entry);
    const content = await pdfPage.getTextContent();
    // Guarda el estilo de cada fragmento (familia tipográfica y métricas)
    // para poder conservarlo al editar la línea in situ.
    for (const item of content.items) {
      const style = content.styles?.[item.fontName];
      if (!style) continue;
      item.fontFamily = style.fontFamily || "";
      item.ascent = style.ascent;
      item.descent = style.descent;
    }
    textCache.set(key, content.items);
  }
  const native = textCache.get(key);
  if (!hasUsableText(native)) {
    const ocr = ocrCache.get(key);
    if (ocr?.length) return ocr;
  }
  return native;
}

/** Texto reconocido por OCR para una página, o `null` si aún no está listo. */
export function getOcrItems(entry) {
  if (entry.blank) return null;
  return ocrCache.get(`${entry.sourceId}:${entry.srcIndex}`) ?? null;
}

function ocrLineToItem(line, viewport) {
  const bbox = line?.bbox;
  if (!line?.text || !bbox) return null;
  const [ax, ay] = viewport.convertToPdfPoint(bbox.x0, bbox.y1);
  const [bx, by] = viewport.convertToPdfPoint(bbox.x1, bbox.y0);
  const minX = Math.min(ax, bx);
  const maxX = Math.max(ax, bx);
  const minY = Math.min(ay, by);
  const maxY = Math.max(ay, by);
  const width = maxX - minX;
  const height = maxY - minY;
  if (!(width > 0.5) || !(height > 0.5)) return null;
  const fontSize = Math.max(height * 0.86, 4);
  return {
    str: line.text,
    transform: [fontSize, 0, 0, fontSize, minX, minY],
    width,
    height,
    fontName: "OCR",
    fontFamily: "sans-serif",
    ascent: 0.8,
    ocr: true,
  };
}

async function ocrPage(source, entry, onProgress) {
  const pdfPage = await source.doc.getPage(entry.srcIndex + 1);
  const base = pdfPage.getViewport({ scale: 1 });
  const longest = Math.max(base.width, base.height) || 1;
  // ~2200 px en el lado mayor da una resolución cómoda para OCR sin tardar
  // demasiado en páginas grandes.
  const scale = Math.min(3, Math.max(1, 2200 / longest));
  const viewport = pdfPage.getViewport({ scale });
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.ceil(viewport.width));
  canvas.height = Math.max(1, Math.ceil(viewport.height));
  const context = canvas.getContext("2d");
  context.fillStyle = "#ffffff";
  context.fillRect(0, 0, canvas.width, canvas.height);
  onProgress?.({ phase: "render" });
  await pdfPage.render({
    canvasContext: context,
    canvas,
    viewport,
  }).promise;
  const lines = await recognizeCanvas(canvas, {
    onProgress: (message) => onProgress?.({ phase: "recognize", message }),
  });
  canvas.width = 1;
  canvas.height = 1;
  if (!lines?.length) return [];
  return lines
    .map((line) => ocrLineToItem(line, viewport))
    .filter(Boolean);
}

/**
 * Detecta las páginas sin capa de texto y las reconoce con OCR. Se ejecuta en
 * segundo plano después de abrir el documento, de modo que la interfaz sigue
 * siendo utilizable mientras llega el texto de cada página.
 */
export async function runOcrForDocument({
  onProgress,
  onPage,
  isCurrent,
} = {}) {
  if (!ocrSupported()) return { pages: 0, recognized: 0 };
  const token = ++ocrToken;
  const alive = () => token === ocrToken && isCurrent?.() !== false;

  const seen = new Set();
  const candidates = [];
  for (const entry of state.pages) {
    if (!alive()) return { pages: 0, recognized: 0 };
    if (entry.blank) continue;
    const key = `${entry.sourceId}:${entry.srcIndex}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (ocrCache.has(key)) continue;
    let items = [];
    try {
      items = await getTextItems(entry);
    } catch {
      items = [];
    }
    if (!hasUsableText(items)) candidates.push(entry);
  }

  let recognized = 0;
  for (let index = 0; index < candidates.length; index += 1) {
    if (!alive()) break;
    const entry = candidates[index];
    const key = `${entry.sourceId}:${entry.srcIndex}`;
    const source = state.sources.find((item) => item.id === entry.sourceId);
    if (!source) continue;
    onProgress?.({
      phase: "page",
      page: index + 1,
      total: candidates.length,
    });
    let items = null;
    try {
      items = await ocrPage(source, entry, (event) =>
        onProgress?.({
          ...event,
          page: index + 1,
          total: candidates.length,
        }),
      );
    } catch (error) {
      console.warn("No se pudo aplicar OCR a una página:", error);
    }
    if (!alive()) break;
    if (items?.length) {
      ocrCache.set(key, items);
      recognized += 1;
      onPage?.(entry, items);
    }
  }

  return { pages: candidates.length, recognized };
}

/**
 * Anchos de avance (en milésimas de em) de cada operación de texto de la
 * página, en el mismo orden en que aparecen en el flujo de contenido.
 *
 * pdf.js agrupa varios `Tj`/`TJ` consecutivos en un único elemento de texto.
 * Para poder borrar solo la parte reescrita de una línea hace falta el ancho
 * exacto de cada operador, que pdf.js calcula con la métrica real de la
 * fuente. Devuelve `null` si no se puede obtener.
 */
export async function getTextShows(entry) {
  if (entry.blank) return null;
  const key = `${entry.sourceId}:${entry.srcIndex}`;
  if (!advanceCache.has(key)) {
    let shows = null;
    try {
      const source = state.sources.find((item) => item.id === entry.sourceId);
      const doc = source ? await getAdvanceDocument(source) : null;
      const pdfPage = doc
        ? await doc.getPage(entry.srcIndex + 1)
        : await getPdfPage(entry);
      const ops = await pdfPage.getOperatorList();
      const showText = pdfjsLib.OPS.showText;
      shows = [];
      for (let index = 0; index < ops.fnArray.length; index += 1) {
        if (ops.fnArray[index] !== showText) continue;
        const glyphs = ops.argsArray[index]?.[0];
        if (!Array.isArray(glyphs)) continue;
        let width = 0;
        for (const glyph of glyphs) width += glyph.width || 0;
        shows.push(width);
      }
    } catch (error) {
      console.warn("No se pudieron medir los avances de texto:", error);
      shows = null;
    }
    advanceCache.set(key, shows);
  }
  return advanceCache.get(key);
}

export function formKey(entry, fieldName) {
  return `${entry.sourceId}:${entry.srcIndex}:${fieldName}`;
}

export async function getFormFields(entry) {
  if (entry.blank) return [];
  const key = `${entry.sourceId}:${entry.srcIndex}`;
  if (!formCache.has(key)) {
    const pdfPage = await getPdfPage(entry);
    const annots = await pdfPage.getAnnotations({ intent: "display" });
    const fields = [];
    for (const annot of annots) {
      if (annot.subtype !== "Widget" || !annot.fieldName) continue;
      const rect = annot.rect;
      if (!Array.isArray(rect) || rect.length !== 4) continue;
      const type =
        annot.fieldType === "Btn"
          ? annot.radioButton
            ? "radio"
            : annot.checkBox
              ? "checkbox"
              : "button"
          : annot.fieldType === "Ch"
            ? "choice"
            : annot.fieldType === "Sig"
              ? "signature"
              : "text";
      fields.push({
        key: formKey(entry, annot.fieldName),
        name: annot.fieldName,
        type,
        rect,
        options: annot.options ?? [],
        multiline: Boolean(annot.fieldFlags & 4096),
        readOnly: Boolean(annot.fieldFlags & 1),
        value: annot.fieldValue ?? annot.defaultFieldValue ?? "",
        exportValue: annot.exportValue ?? "On",
        buttonValue: annot.buttonValue ?? "",
        maxLength: annot.maxLen || 0,
      });
    }
    formCache.set(key, fields);
  }
  return formCache.get(key);
}

function blankViewport(entry) {
  const scale = state.zoom;
  return {
    width: entry.width * scale,
    height: entry.height * scale,
    convertToPdfPoint: (x, y) => [x / scale, entry.height - y / scale],
    convertToViewportPoint: (x, y) => [x * scale, (entry.height - y) * scale],
  };
}

export async function viewportFor(entry) {
  if (entry.blank) return blankViewport(entry);
  const pdfPage = await getPdfPage(entry);
  const rotation = ((pdfPage.rotate ?? 0) + entry.rotation) % 360;
  return pdfPage.getViewport({ scale: state.zoom, rotation });
}

export async function renderAll({ keepScroll = false } = {}) {
  const token = ++renderToken;
  const container = document.getElementById("pages");
  const area = document.getElementById("canvasArea");
  const previousScroll = keepScroll ? area.scrollTop : 0;
  container.innerHTML = "";
  pageViews.clear();

  if (state.pages.length === 0) {
    document.getElementById("welcome").hidden = false;
    document.getElementById("statusPage").textContent = "— / —";
    document.getElementById("pageCount").textContent = "0";
    return;
  }
  document.getElementById("welcome").hidden = true;

  const fragment = document.createDocumentFragment();
  for (let index = 0; index < state.pages.length; index += 1) {
    const entry = state.pages[index];
    const viewport = await viewportFor(entry);
    if (token !== renderToken) return;

    const section = document.createElement("section");
    section.className = "page";
    section.dataset.pageId = entry.id;

    const tag = document.createElement("div");
    tag.className = "page-tag";
    tag.textContent = `Página ${index + 1}`;

    const surface = document.createElement("div");
    surface.className = "page-surface";
    surface.style.width = `${viewport.width}px`;
    surface.style.height = `${viewport.height}px`;

    const canvas = document.createElement("canvas");
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = Math.max(1, Math.floor(viewport.width * dpr));
    canvas.height = Math.max(1, Math.floor(viewport.height * dpr));
    canvas.style.width = `${viewport.width}px`;
    canvas.style.height = `${viewport.height}px`;

    const overlay = document.createElement("div");
    overlay.className = `overlay tool-${state.tool}`;
    overlay.dataset.pageId = entry.id;

    const textLayer = document.createElement("div");
    textLayer.className = "textlayer";
    textLayer.dataset.pageId = entry.id;

    const formLayer = document.createElement("div");
    formLayer.className = "formlayer";
    formLayer.dataset.pageId = entry.id;

    surface.append(canvas, textLayer, formLayer, overlay);
    section.append(tag, surface);
    fragment.append(section);

    const ctx = canvas.getContext("2d", { alpha: false });
    if (entry.blank) {
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
    } else {
      const pdfPage = await getPdfPage(entry);
      await pdfPage.render({
        canvasContext: ctx,
        canvas,
        viewport,
        transform: dpr === 1 ? undefined : [dpr, 0, 0, dpr, 0, 0],
      }).promise;
    }

    pageViews.set(entry.id, {
      entry,
      viewport,
      el: section,
      surface,
      overlay,
      textLayer,
      formLayer,
      index,
    });
  }

  if (token !== renderToken) return;
  container.append(fragment);

  for (const entry of state.pages) renderAnnotations(entry.id);

  document.getElementById("pageCount").textContent = String(state.pages.length);
  updateCurrentPage();
  if (keepScroll) area.scrollTop = previousScroll;

  if (state.tool === "edittext") {
    await Promise.all([...pageViews.values()].map((view) => renderTextLayer(view)));
  } else if (state.tool === "form") {
    await Promise.all([...pageViews.values()].map((view) => renderFormLayer(view)));
  }
}

/* ------------------------------------------------------------------ */
/* capa de texto existente (edición in situ)                           */
/* ------------------------------------------------------------------ */

function textItemGeometry(item, viewport) {
  const m = item.transform;
  const width = Math.max(item.width || 0, 1);
  const height = Math.max(
    item.height || Math.hypot(m[2], m[3]) || 1,
    1,
  );
  const directionLength = Math.hypot(m[0], m[1]) || 1;
  const upLength = Math.hypot(m[2], m[3]) || 1;
  const dx = m[0] / directionLength;
  const dy = m[1] / directionLength;
  const ux = m[2] / upLength;
  const uy = m[3] / upLength;
  const corners = [
    [0, 0],
    [width, 0],
    [0, height],
    [width, height],
  ].map(([x, y]) => [
    m[4] + dx * x + ux * y,
    m[5] + dy * x + uy * y,
  ]);
  const xs = corners.map((point) => point[0]);
  const ys = corners.map((point) => point[1]);
  const bbox = [
    Math.min(...xs),
    Math.min(...ys),
    Math.max(...xs),
    Math.max(...ys),
  ];
  const size = Math.max(Math.hypot(m[2], m[3]), 1);

  const tx = pdfjsLib.Util.transform(viewport.transform, m);
  const fontHeight = Math.max(Math.hypot(tx[2], tx[3]), 1);
  const angle = (Math.atan2(tx[1], tx[0]) * 180) / Math.PI;
  return {
    bbox,
    size,
    left: tx[4],
    top: tx[5] - fontHeight,
    width: Math.max(width * viewport.scale, 2),
    height: fontHeight * 1.18,
    angle,
    fontHeight,
    baselineX: m[4],
    baselineY: m[5],
  };
}

export function cssFontFamily(family) {
  const raw = String(family ?? "")
    .replace(/["'\\]/g, "")
    .trim();
  const lower = raw.toLowerCase();
  if (!raw || lower === "sans-serif" || lower === "sans") {
    return "Helvetica, Arial, sans-serif";
  }
  if (lower === "serif") {
    return '"Times New Roman", Times, serif';
  }
  if (lower === "monospace") {
    return '"Courier New", Courier, monospace';
  }
  if (
    /(^|\s)(serif|times|georgia|garamond|cambria|palatino|bookman|roman)(\s|$)/.test(
      lower,
    )
  ) {
    return `"${raw}", "Times New Roman", Times, serif`;
  }
  if (/mono|courier|consolas|menlo|monaco/.test(lower)) {
    return `"${raw}", "Courier New", Courier, monospace`;
  }
  return `"${raw}", Helvetica, Arial, sans-serif`;
}

function toHex(value) {
  return Math.max(0, Math.min(255, value)).toString(16).padStart(2, "0");
}

/**
 * Deduce el color del texto original muestreando el canvas ya renderizado.
 * Se queda con el color dominante distinto del fondo dentro de la caja del
 * fragmento, de modo que una línea en negro, azul o rojo conserve su tono.
 */
export function sampleTextColor(view, bbox) {
  const canvas = view?.surface?.querySelector("canvas");
  if (!canvas || !Array.isArray(bbox) || bbox.length !== 4) return null;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) return null;

  const dpr = canvas.width / view.viewport.width || 1;
  const pad = 2;
  const [x1, yTop] = view.viewport.convertToViewportPoint(bbox[0], bbox[3]);
  const [x2, yBottom] = view.viewport.convertToViewportPoint(bbox[2], bbox[1]);
  const left = Math.max(
    0,
    Math.floor(Math.min(x1, x2) * dpr) - Math.round(pad * dpr),
  );
  const top = Math.max(
    0,
    Math.floor(Math.min(yTop, yBottom) * dpr) - Math.round(pad * dpr),
  );
  const right = Math.min(
    canvas.width,
    Math.ceil(Math.max(x1, x2) * dpr) + Math.round(pad * dpr),
  );
  const bottom = Math.min(
    canvas.height,
    Math.ceil(Math.max(yTop, yBottom) * dpr) + Math.round(pad * dpr),
  );
  if (right <= left || bottom <= top) return null;

  let data;
  try {
    data = context.getImageData(left, top, right - left, bottom - top).data;
  } catch {
    return null;
  }

  const counts = new Map();
  for (let index = 0; index < data.length; index += 4) {
    if (data[index + 3] < 16) continue;
    const key = `${data[index] >> 4},${data[index + 1] >> 4},${data[index + 2] >> 4}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  if (counts.size === 0) return null;

  const center = (key) => key.split(",").map((value) => Number(value) * 16 + 8);
  const distance = (a, b) =>
    Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

  let background = null;
  let backgroundCount = -1;
  for (const [key, count] of counts) {
    if (count > backgroundCount) {
      backgroundCount = count;
      background = key;
    }
  }

  const backgroundRgb = center(background);
  let ink = null;
  let inkCount = 0;
  for (const [key, count] of counts) {
    if (key === background) continue;
    if (distance(center(key), backgroundRgb) < 48) continue;
    if (count > inkCount) {
      inkCount = count;
      ink = key;
    }
  }
  if (!ink || inkCount < 3) return null;

  const [r, g, b] = center(ink);
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

/**
 * Divide un fragmento de texto en tramos con el mismo color real. pdf.js
 * entrega a veces en un solo elemento texto dibujado con varios operadores de
 * color (por ejemplo, "IPS:" en azul y el resto en negro), así que el color se
 * deduce del canvas ya renderizado carácter a carácter: dentro de la caja de
 * cada carácter se toma el color de los píxeles "núcleo" (los más alejados
 * del fondo), lo que evita confundir el antialiasing con otro color.
 */
export function sampleTextRuns(view, item, geo) {
  const text = String(item?.str ?? "");
  const family = item?.fontFamily ?? "";
  const size = Number(geo?.size || item?.height || 12) || 12;
  // Algunos PDFs exponen el nombre real de la fuente en fontFamily; si indica
  // negrita se conserva el peso (la familia estándar tiene variante bold).
  const bold = /\b(bold|black|heavy|semibold|demibold)\b/i.test(family);
  const fallbackColor = sampleTextColor(view, geo?.bbox) ?? "#111827";
  const single = () => [
    { text, color: fallbackColor, fontFamily: family, size, bold },
  ];
  if (!text) return [];

  const canvas = view?.surface?.querySelector("canvas");
  if (!canvas || !geo || !Array.isArray(geo.bbox)) return single();
  // El muestreo por columnas presupone texto horizontal; en texto rotado se
  // conserva al menos el color dominante del fragmento.
  if (Math.abs(Number(geo.angle) || 0) > 2) return single();

  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) return single();

  const dpr = canvas.width / view.viewport.width || 1;
  const [vx1, vyTop] = view.viewport.convertToViewportPoint(
    geo.bbox[0],
    geo.bbox[3],
  );
  const [vx2, vyBottom] = view.viewport.convertToViewportPoint(
    geo.bbox[2],
    geo.bbox[1],
  );
  const left = Math.max(
    0,
    Math.floor(Math.min(vx1, vx2) * dpr),
  );
  const top = Math.max(
    0,
    Math.floor(Math.min(vyTop, vyBottom) * dpr),
  );
  const right = Math.min(
    canvas.width,
    Math.ceil(Math.max(vx1, vx2) * dpr),
  );
  const bottom = Math.min(
    canvas.height,
    Math.ceil(Math.max(vyTop, vyBottom) * dpr),
  );
  const width = right - left;
  const height = bottom - top;
  if (width < 2 || height < 2) return single();

  let data;
  try {
    data = context.getImageData(left, top, width, height).data;
  } catch {
    return single();
  }

  // Fondo: color cuantizado más frecuente dentro del fragmento.
  const counts = new Map();
  for (let index = 0; index < data.length; index += 4) {
    if (data[index + 3] < 16) continue;
    const key = `${data[index] >> 4},${data[index + 1] >> 4},${data[index + 2] >> 4}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  let backgroundKey = null;
  let backgroundCount = -1;
  for (const [key, count] of counts) {
    if (count > backgroundCount) {
      backgroundCount = count;
      backgroundKey = key;
    }
  }
  if (!backgroundKey) return single();
  const background = backgroundKey
    .split(",")
    .map((value) => Number(value) * 16 + 8);

  // Ancho natural de cada carácter para repartir el ancho real del fragmento.
  const measure = document.createElement("canvas").getContext("2d");
  const fontPx = Math.max(Number(geo.fontHeight) || size, 1);
  measure.font = `${fontPx}px ${cssFontFamily(family)}`;
  const chars = Array.from(text);
  const natural = chars.map((char) =>
    Math.max(measure.measureText(char).width, 0.2),
  );
  const naturalTotal = natural.reduce((sum, value) => sum + value, 0) || 1;
  const unit = Math.max(Number(geo.width) || 0, 1) / naturalTotal;
  const leftCss = Math.min(vx1, vx2);

  let cursor = 0;
  const colors = [];
  for (let index = 0; index < chars.length; index += 1) {
    const cssWidth = Math.max(natural[index] * unit, 0.5);
    const startX = Math.max(
      0,
      Math.floor((leftCss + cursor) * dpr) - left,
    );
    const endX = Math.min(
      width,
      Math.max(startX + 1, Math.ceil((leftCss + cursor + cssWidth) * dpr) - left),
    );
    cursor += cssWidth;

    // Los espacios no tienen tinta propia: se dejan sin color para que
    // hereden el del texto vecino en vez de muestrear píxeles antialias.
    if (!chars[index].trim()) {
      colors.push(null);
      continue;
    }

    let maxDistance = 0;
    let core = [];
    for (let py = 0; py < height; py += 1) {
      for (let px = startX; px < endX; px += 1) {
        const offset = (py * width + px) * 4;
        if (data[offset + 3] < 16) continue;
        const dr = background[0] - data[offset];
        const dg = background[1] - data[offset + 1];
        const db = background[2] - data[offset + 2];
        const distance = Math.hypot(dr, dg, db);
        if (distance < 40) continue;
        if (distance > maxDistance) {
          maxDistance = distance;
          core = [[data[offset], data[offset + 1], data[offset + 2]]];
        } else if (distance >= maxDistance * 0.86) {
          core.push([data[offset], data[offset + 1], data[offset + 2]]);
        }
      }
    }

    if (maxDistance < 50 || core.length === 0) {
      colors.push(null);
      continue;
    }
    let red = 0;
    let green = 0;
    let blue = 0;
    for (const [r, g, b] of core) {
      red += r;
      green += g;
      blue += b;
    }
    colors.push(
      `#${toHex(Math.round(red / core.length))}${toHex(
        Math.round(green / core.length),
      )}${toHex(Math.round(blue / core.length))}`,
    );
  }

  // Espacios y huecos sin tinta heredan el color del carácter más cercano.
  // Se rellena primero hacia atrás para que un espacio entre dos colores tome
  // el del texto que empieza después (evita tramos de color espurios).
  let next = null;
  for (let index = colors.length - 1; index >= 0; index -= 1) {
    if (colors[index]) next = colors[index];
    else if (next) colors[index] = next;
  }
  let last = null;
  for (let index = 0; index < colors.length; index += 1) {
    if (colors[index]) last = colors[index];
    else if (last) colors[index] = last;
  }
  for (let index = 0; index < colors.length; index += 1) {
    if (!colors[index]) colors[index] = fallbackColor;
  }

  const runs = [];
  for (let index = 0; index < chars.length; index += 1) {
    const color = colors[index];
    const current = runs[runs.length - 1];
    if (current && colorDistance(current.color, color) <= 56) {
      current.text += chars[index];
    } else {
      runs.push({ text: chars[index], color, fontFamily: family, size, bold });
    }
  }
  return runs.length ? runs : single();
}

function colorDistance(a, b) {
  const parse = (value) => {
    const hex = String(value ?? "").replace("#", "");
    if (hex.length !== 6) return [0, 0, 0];
    return [
      Number.parseInt(hex.slice(0, 2), 16),
      Number.parseInt(hex.slice(2, 4), 16),
      Number.parseInt(hex.slice(4, 6), 16),
    ];
  };
  const [r1, g1, b1] = parse(a);
  const [r2, g2, b2] = parse(b);
  return Math.hypot(r1 - r2, g1 - g2, b1 - b2);
}

export async function renderTextLayer(view) {
  const layer = view?.textLayer;
  if (!layer) return;
  layer.innerHTML = "";
  if (state.tool !== "edittext" || view.entry.blank) return;

  let items = [];
  try {
    items = await getTextItems(view.entry);
  } catch {
    return;
  }
  const covered = new Set(
    state.annotations
      .filter((ann) => ann.coverKey)
      .map((ann) => ann.coverKey),
  );
  const fragment = document.createDocumentFragment();
  items.forEach((item, index) => {
    if (!item.str || !item.str.trim()) return;
    const key = `${view.entry.sourceId}:${view.entry.srcIndex}:${index}`;
    if (covered.has(key)) return;
    const geo = textItemGeometry(item, view.viewport);
    const span = document.createElement("span");
    span.className = "text-item";
    span.dataset.textKey = key;
    span.dataset.bbox = geo.bbox.join(",");
    span.dataset.size = String(geo.size);
    span.dataset.original = item.str;
    span.dataset.font = item.fontFamily || "";
    span.dataset.baseline = `${geo.baselineX},${geo.baselineY}`;
    span.dataset.ascent = String(item.ascent ?? "");
    span.style.fontFamily = cssFontFamily(item.fontFamily);
    span.style.left = `${geo.left}px`;
    span.style.top = `${geo.top}px`;
    span.style.width = `${geo.width}px`;
    span.style.height = `${geo.height}px`;
    span.style.fontSize = `${geo.fontHeight}px`;
    span.style.transform = `rotate(${geo.angle}deg)`;
    span.textContent = item.str;
    // Se guarda la geometría y el fragmento para muestrear los colores de
    // cada tramo solo cuando el usuario pulse la línea.
    span._textItem = item;
    span._textGeometry = geo;
    fragment.append(span);
  });
  layer.append(fragment);
}

/* ------------------------------------------------------------------ */
/* capa de formularios                                                */
/* ------------------------------------------------------------------ */

function fieldStoredValue(field) {
  if (Object.prototype.hasOwnProperty.call(state.formValues, field.key)) {
    return state.formValues[field.key];
  }
  if (field.type === "checkbox") {
    return Boolean(field.value) && field.value !== "Off";
  }
  if (field.type === "radio") {
    return field.value === "Off" ? "" : field.value || "";
  }
  if (Array.isArray(field.value)) return field.value[0] ?? "";
  return field.value ?? "";
}

function applyFormGeometry(el, rect, viewport) {
  const [x1, y1, x2, y2] = rect;
  const [tx, ty] = viewport.convertToViewportPoint(x1, y2);
  const [rx, ry] = viewport.convertToViewportPoint(x2, y2);
  const [bx, by] = viewport.convertToViewportPoint(x1, y1);
  const vx = { x: rx - tx, y: ry - ty };
  const vy = { x: bx - tx, y: by - ty };
  const width = Math.max(Math.hypot(vx.x, vx.y), 4);
  const height = Math.max(Math.hypot(vy.x, vy.y), 4);
  const angle = (Math.atan2(vx.y, vx.x) * 180) / Math.PI;
  el.style.left = `${tx}px`;
  el.style.top = `${ty}px`;
  el.style.width = `${width}px`;
  el.style.height = `${height}px`;
  el.style.transform = `rotate(${angle}deg)`;
  el.style.fontSize = `${Math.max(9, Math.min(16, height * 0.52))}px`;
}

export async function renderFormLayer(view) {
  const layer = view?.formLayer;
  if (!layer) return;
  layer.innerHTML = "";
  if (state.tool !== "form" || view.entry.blank) return;

  let fields = [];
  try {
    fields = await getFormFields(view.entry);
  } catch {
    return;
  }
  const fragment = document.createDocumentFragment();
  for (const field of fields) {
    const box = document.createElement("div");
    box.className = `form-field form-${field.type}`;
    box.dataset.formKey = field.key;
    box.dataset.formType = field.type;
    box.dataset.formName = field.name;
    box.dataset.rect = field.rect.join(",");
    applyFormGeometry(box, field.rect, view.viewport);

    if (field.type === "checkbox" || field.type === "radio") {
      const input = document.createElement("input");
      input.type = field.type;
      input.name = field.key;
      const radioValue = field.buttonValue || field.exportValue;
      input.value = field.type === "radio" ? radioValue : field.exportValue;
      const current = fieldStoredValue(field);
      input.checked =
        field.type === "checkbox"
          ? Boolean(current)
          : String(current) === String(radioValue);
      input.disabled = field.readOnly;
      input.addEventListener("change", () => {
        state.formValues[field.key] =
          field.type === "checkbox" ? input.checked : input.value;
        setDirty(true);
      });
      box.append(input);
    } else if (field.type === "choice") {
      const select = document.createElement("select");
      const current = String(fieldStoredValue(field));
      for (const option of field.options) {
        const value =
          typeof option === "string"
            ? option
            : (option.exportValue ?? option.displayValue ?? "");
        const label =
          typeof option === "string"
            ? option
            : (option.displayValue ?? option.exportValue ?? value);
        const el = document.createElement("option");
        el.value = String(value);
        el.textContent = String(label);
        if (String(value) === current) el.selected = true;
        select.append(el);
      }
      select.disabled = field.readOnly;
      select.addEventListener("change", () => {
        state.formValues[field.key] = select.value;
        setDirty(true);
      });
      box.append(select);
    } else if (field.type === "signature") {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "form-sign";
      const signed = state.annotations.some(
        (ann) => ann.type === "image" && ann.fieldKey === field.key,
      );
      button.textContent = signed ? "Firmado · cambiar" : "Firmar";
      button.title = signed
        ? "Reemplazar la firma de este campo"
        : "Colocar una firma visual en este campo";
      button.addEventListener("click", () => {
        box.dispatchEvent(
          new CustomEvent("editpdfcore:sign", {
            bubbles: true,
            detail: { key: field.key, rect: field.rect },
          }),
        );
      });
      box.append(button);
    } else {
      const input = document.createElement(
        field.multiline ? "textarea" : "input",
      );
      if (!field.multiline) input.type = "text";
      input.value = String(fieldStoredValue(field));
      input.maxLength = field.maxLength || 0;
      input.disabled = field.readOnly;
      input.placeholder = field.name;
      input.addEventListener("input", () => {
        state.formValues[field.key] = input.value;
        setDirty(true);
      });
      box.append(input);
    }
    fragment.append(box);
  }
  layer.append(fragment);
}

export function buildTextLayers() {
  return Promise.all([...pageViews.values()].map((view) => renderTextLayer(view)));
}

export function buildFormLayers() {
  return Promise.all([...pageViews.values()].map((view) => renderFormLayer(view)));
}

export function renderAnnotations(pageId) {
  const view = pageViews.get(pageId);
  if (!view) return;
  view.overlay.innerHTML = "";
  for (const ann of annotationsForPage(pageId)) {
    view.overlay.append(createAnnElement(ann, view));
  }
  if (state.tool === "edittext") renderTextLayer(view);
}

function inkPath(ann) {
  const local = ann.points.map(([x, y]) => [
    x - ann.x,
    ann.y + ann.h - y,
  ]);
  if (local.length === 1) {
    const [x, y] = local[0];
    return `M${x} ${y} L${x + 0.1} ${y}`;
  }
  return local
    .map(([x, y], index) => `${index === 0 ? "M" : "L"}${x.toFixed(2)} ${y.toFixed(2)}`)
    .join(" ");
}

function createAnnElement(ann, view) {
  const el = document.createElement("div");
  el.className = `ann ann-${ann.type}`;
  el.dataset.annId = ann.id;
  if (ann.id === state.selectedId) el.classList.add("selected");
  if (ann.type === "text" && ann.cover) el.classList.add("ann-cover");

  if (ann.type === "text") {
    const inner = document.createElement("div");
    inner.className = "ann-text-inner";
    if (Array.isArray(ann.runs) && ann.runs.length) {
      for (const run of ann.runs) {
        const span = document.createElement("span");
        span.className = "ann-text-run";
        span.dataset.runColor = run.color ?? ann.color;
        span.dataset.runFont = run.fontFamily ?? ann.fontFamily ?? "";
        span.dataset.runSize = String(run.size ?? ann.size);
        if (run.bold) span.dataset.runBold = "1";
        span.textContent = run.text ?? "";
        inner.append(span);
      }
    } else {
      inner.textContent = ann.text;
    }
    el.append(inner);
  } else if (ann.type === "ink") {
    el.innerHTML = `<svg viewBox="0 0 ${ann.w} ${ann.h}" preserveAspectRatio="none">
      <path d="${inkPath(ann)}" fill="none" stroke="${ann.color}" stroke-width="${ann.lineWidth}" stroke-linecap="round" stroke-linejoin="round" />
    </svg>`;
  } else if (ann.type === "image") {
    const img = document.createElement("img");
    img.src = ann.dataUrl;
    img.alt = "imagen";
    img.draggable = false;
    el.append(img);
  }

  // Las imágenes se pueden redimensionar desde cualquiera de sus cuatro
  // esquinas; el resto de anotaciones conserva un único tirador inferior.
  const directions = ann.type === "image" ? ["nw", "ne", "sw", "se"] : ["se"];
  for (const direction of directions) {
    const handle = document.createElement("div");
    handle.className = `resize-handle resize-${direction}`;
    handle.dataset.handle = "resize";
    handle.dataset.dir = direction;
    el.append(handle);
  }

  applyGeometry(el, ann, view.viewport);
  applyStyle(el, ann);
  return el;
}

export function applyGeometry(el, ann, viewport) {
  const [tx, ty] = viewport.convertToViewportPoint(ann.x, ann.y + ann.h);
  const [rx, ry] = viewport.convertToViewportPoint(ann.x + ann.w, ann.y + ann.h);
  const [bx, by] = viewport.convertToViewportPoint(ann.x, ann.y);

  const vx = { x: rx - tx, y: ry - ty };
  const vy = { x: bx - tx, y: by - ty };
  const width = Math.hypot(vx.x, vx.y);
  const height = Math.hypot(vy.x, vy.y);
  const angle = (Math.atan2(vx.y, vx.x) * 180) / Math.PI;

  el.style.left = `${tx}px`;
  el.style.top = `${ty}px`;
  el.style.width = `${Math.max(width, 1)}px`;
  el.style.height = `${Math.max(height, 1)}px`;
  el.style.transform = `rotate(${angle}deg)`;
}

export function applyStyle(el, ann) {
  const scale = state.zoom;
  if (ann.type === "text") {
    const family = cssFontFamily(ann.fontFamily);
    const style = /italic|oblique/i.test(String(ann.fontFamily ?? ""))
      ? "italic"
      : "normal";
    el.style.color = ann.color;
    el.style.fontSize = `${ann.size * scale}px`;
    el.style.fontFamily = family;
    el.style.fontStyle = style;
    el.style.lineHeight = "1.25";
    el.style.fontWeight = ann.bold ? "700" : "400";
    el.style.background = ann.cover ? "#ffffff" : "transparent";
    const inner = el.querySelector(".ann-text-inner");
    if (inner) {
      inner.style.fontFamily = family;
      inner.style.fontStyle = style;
      // Las líneas originales se editan sobre una caja que empieza en el
      // borde superior de su caja pdf.js. El interlineado de 1.25 deja la
      // línea base un poco más abajo que la original; este desplazamiento
      // relativo a la fuente la devuelve a su renglón exacto y coincide con
      // la línea base que usa la exportación.
      inner.style.transform = ann.cover ? "translateY(-0.126em)" : "";
      const runEls = inner.querySelectorAll(".ann-text-run");
      for (const runEl of runEls) {
        const runSize = Number(runEl.dataset.runSize) || ann.size;
        runEl.style.color = runEl.dataset.runColor || ann.color;
        runEl.style.fontFamily = cssFontFamily(
          runEl.dataset.runFont || ann.fontFamily,
        );
        runEl.style.fontStyle = /italic|oblique/i.test(
          String(runEl.dataset.runFont || ann.fontFamily || ""),
        )
          ? "italic"
          : "normal";
        runEl.style.fontSize = `${runSize * scale}px`;
        runEl.style.fontWeight =
          runEl.dataset.runBold === "1" || ann.bold ? "700" : "400";
      }
    }
  } else if (ann.type === "rect") {
    el.style.border = `${Math.max(ann.lineWidth * scale, 1)}px solid ${ann.color}`;
    el.style.background = "transparent";
  } else if (ann.type === "whiteout") {
    el.style.background = "#ffffff";
  } else if (ann.type === "highlight") {
    const { r, g, b } = hexRgb(ann.color);
    el.style.background = `rgba(${r}, ${g}, ${b}, ${ann.opacity})`;
    el.style.mixBlendMode = "multiply";
  } else if (ann.type === "ink") {
    const path = el.querySelector("path");
    if (path) {
      path.setAttribute("stroke", ann.color);
      path.setAttribute("stroke-width", String(ann.lineWidth));
      path.setAttribute("d", inkPath(ann));
    }
  }
}

export function updateAnnElement(ann) {
  const el = document.querySelector(`[data-ann-id="${ann.id}"]`);
  const view = pageViews.get(ann.pageId);
  if (!el || !view) return;
  applyGeometry(el, ann, view.viewport);
  if (ann.type === "ink") {
    const svg = el.querySelector("svg");
    if (svg) {
      svg.setAttribute("viewBox", `0 0 ${ann.w} ${ann.h}`);
      const path = svg.querySelector("path");
      path.setAttribute("d", inkPath(ann));
    }
  }
  applyStyle(el, ann);
}

function hexRgb(hex) {
  const value = hex.replace("#", "");
  const int = Number.parseInt(
    value.length === 3
      ? value
          .split("")
          .map((char) => char + char)
          .join("")
      : value,
    16,
  );
  return {
    r: (int >> 16) & 255,
    g: (int >> 8) & 255,
    b: int & 255,
  };
}

export function selectAnnotation(id) {
  document
    .querySelectorAll(".ann.selected")
    .forEach((el) => el.classList.remove("selected"));
  state.selectedId = id;
  if (id !== null) {
    document.querySelector(`[data-ann-id="${id}"]`)?.classList.add("selected");
  }
}

export async function renderThumbnails() {
  const container = document.getElementById("thumbs");
  container.innerHTML = "";
  const limit = Math.min(state.pages.length, 150);

  for (let index = 0; index < limit; index += 1) {
    const entry = state.pages[index];
    const item = document.createElement("div");
    item.className = "thumb";
    item.dataset.pageId = entry.id;
    item.dataset.index = String(index);
    if (index === state.current) item.classList.add("active");

    const canvas = document.createElement("canvas");
    item.append(canvas);

    const num = document.createElement("span");
    num.className = "thumb-num";
    num.textContent = String(index + 1);
    item.append(num);

    const tools = document.createElement("div");
    tools.className = "thumb-tools";
    tools.innerHTML = `
      <button data-action="up" title="Subir página">↑</button>
      <button data-action="down" title="Bajar página">↓</button>
      <button data-action="rotate" title="Rotar 90°">⟳</button>
      <button data-action="duplicate" title="Duplicar página">⧉</button>
      <button data-action="delete" class="del" title="Eliminar página">✕</button>`;
    item.append(tools);

    container.append(item);

    try {
      const viewport = await viewportFor(entry);
      const scale = 132 / (viewport.width / state.zoom);
      const thumbViewport = entry.blank
        ? blankThumbViewport(entry, scale)
        : (await getPdfPage(entry)).getViewport({
            scale,
            rotation: ((await getPdfPage(entry)).rotate + entry.rotation) % 360,
          });
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.max(1, Math.floor(thumbViewport.width * dpr));
      canvas.height = Math.max(1, Math.floor(thumbViewport.height * dpr));
      const ctx = canvas.getContext("2d", { alpha: false });
      if (entry.blank) {
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, 0, canvas.width, canvas.height);
      } else {
        await (await getPdfPage(entry)).render({
          canvasContext: ctx,
          canvas,
          viewport: thumbViewport,
          transform: [dpr, 0, 0, dpr, 0, 0],
        }).promise;
      }
    } catch {
      /* miniatura no disponible */
    }
  }
}

function blankThumbViewport(entry, scale) {
  return { width: entry.width * scale, height: entry.height * scale };
}

export function updateCurrentPage() {
  const area = document.getElementById("canvasArea");
  if (state.pages.length === 0) return;
  const areaRect = area.getBoundingClientRect();
  const center = areaRect.top + area.clientHeight * 0.35;
  let best = 0;
  let bestDistance = Infinity;
  for (const [index, entry] of state.pages.entries()) {
    const view = pageViews.get(entry.id);
    if (!view) continue;
    const top = view.el.getBoundingClientRect().top;
    const distance = Math.abs(top - center);
    if (distance < bestDistance) {
      bestDistance = distance;
      best = index;
    }
  }
  state.current = best;
  const bestId = state.pages[best]?.id;
  document.querySelectorAll(".page").forEach((el) => {
    el.classList.toggle("current", el.dataset.pageId === bestId);
  });
  document.querySelectorAll(".thumb").forEach((el) => {
    el.classList.toggle("active", el.dataset.pageId === bestId);
  });
  document.getElementById("statusPage").textContent =
    `${best + 1} / ${state.pages.length}`;
}

export function scrollToPage(index) {
  const entry = state.pages[index];
  if (!entry) return;
  const view = pageViews.get(entry.id);
  if (!view) return;
  const area = document.getElementById("canvasArea");
  const areaRect = area.getBoundingClientRect();
  const top =
    view.el.getBoundingClientRect().top - areaRect.top + area.scrollTop - 24;
  area.scrollTo({ top, behavior: "smooth" });
  state.current = index;
}

export function refreshToolClasses() {
  document.querySelectorAll(".overlay").forEach((overlay) => {
    overlay.className = `overlay tool-${state.tool}`;
  });
  const textActive = state.tool === "edittext";
  const formActive = state.tool === "form";
  document
    .querySelectorAll(".textlayer")
    .forEach((layer) => layer.classList.toggle("active", textActive));
  document
    .querySelectorAll(".formlayer")
    .forEach((layer) => layer.classList.toggle("active", formActive));
  if (textActive) buildTextLayers();
  if (formActive) buildFormLayers();
}
