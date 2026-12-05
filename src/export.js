// EditPDFcore v1 — exportación a PDF con pdf-lib
//
// Dos modos:
//  - flatten: dibuja todo en la página (máxima compatibilidad).
//  - annotations: conserva resaltados, formas, trazos, textos e imágenes
//    como anotaciones PDF estándar con apariencia propia.
//
// Las páginas de PDFs cifrados (que pdf-lib no puede descifrar) se
// rasterizan a la calidad elegida para que la exportación nunca falle.

import { state, hexToRgb, annotationsForPage } from "./state.js";
import { getFormFields, getPdfPage, getTextItems, getTextShows, getOcrItems } from "./render.js";

const {
  PDFDocument,
  StandardFonts,
  rgb,
  degrees,
  BlendMode,
  LineCapStyle,
  PDFName,
  PDFArray,
  PDFDict,
  PDFRef,
  PDFString,
  PDFHexString,
  decodePDFRawStream,
} = window.PDFLib;

const PADDING_X = 4;
const PADDING_Y = 2;
const FONT_REGULAR_URL = new URL("../vendor/DejaVuSans.ttf", import.meta.url);
const FONT_BOLD_URL = new URL("../vendor/DejaVuSans-Bold.ttf", import.meta.url);

let fontDataPromise = null;

function color(hex) {
  const { r, g, b } = hexToRgb(hex);
  return rgb(r, g, b);
}

function colorParts(hex) {
  const { r, g, b } = hexToRgb(hex);
  return `${r.toFixed(4)} ${g.toFixed(4)} ${b.toFixed(4)}`;
}

function normalizeAngle(angle) {
  return ((Math.round(angle / 90) * 90) % 360 + 360) % 360;
}

function num(value) {
  return Number(value.toFixed(3));
}

function pdfDate(date = new Date()) {
  const pad = (value) => String(value).padStart(2, "0");
  return `D:${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(
    date.getUTCDate(),
  )}${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(
    date.getUTCSeconds(),
  )}Z`;
}

function splitLongWord(font, word, size, maxWidth) {
  const parts = [];
  let current = "";
  for (const char of word) {
    const candidate = current + char;
    if (current && font.widthOfTextAtSize(candidate, size) > maxWidth) {
      parts.push(current);
      current = char;
    } else {
      current = candidate;
    }
  }
  if (current) parts.push(current);
  return parts.length ? parts : [word];
}

function wrapLine(font, text, size, maxWidth) {
  if (!text) return [""];
  const words = text.split(/\s+/);
  const lines = [];
  let line = "";
  for (const word of words) {
    const pieces =
      font.widthOfTextAtSize(word, size) > maxWidth
        ? splitLongWord(font, word, size, maxWidth)
        : [word];
    for (const piece of pieces) {
      const candidate = line ? `${line} ${piece}` : piece;
      if (font.widthOfTextAtSize(candidate, size) <= maxWidth || line === "") {
        line = candidate;
      } else {
        lines.push(line);
        line = piece;
      }
    }
  }
  lines.push(line);
  return lines;
}

function wrapText(font, text, size, maxWidth) {
  const paragraphs = String(text ?? "").split("\n");
  const lines = [];
  for (const paragraph of paragraphs) {
    if (paragraph === "") {
      lines.push("");
      continue;
    }
    lines.push(...wrapLine(font, paragraph, size, Math.max(maxWidth, size)));
  }
  return lines;
}

function sanitizeText(font, text) {
  let result = "";
  for (const char of String(text ?? "")) {
    if (char === "\n" || char === "\r") {
      result += "\n";
      continue;
    }
    if (char === "\t") {
      result += "    ";
      continue;
    }
    try {
      font.encodeText(char);
      result += char;
    } catch {
      result += "?";
    }
  }
  return result;
}

function isSerifFamily(family) {
  const value = String(family ?? "").toLowerCase();
  if (!value) return false;
  if (
    /(sans|grotesk|gothic|helvetica|arial|verdana|tahoma|calibri|segoe)/.test(
      value,
    )
  ) {
    return false;
  }
  return /(serif|times|georgia|garamond|cambria|palatino|bookman|roman|baskerville|constantia)/.test(
    value,
  );
}

function isMonoFamily(family) {
  return /mono|courier|consolas|menlo|monaco|lucida console/i.test(
    String(family ?? ""),
  );
}

function canEncode(font, text) {
  for (const char of String(text ?? "")) {
    try {
      font.encodeText(char);
    } catch {
      return false;
    }
  }
  return true;
}

/**
 * Elige la fuente de exportación más parecida a la del fragmento original.
 * Se prefieren las fuentes estándar equivalentes (Helvetica, Times, Courier)
 * porque sus métricas coinciden con las que usa el navegador y con el ancho
 * de la línea original. Solo si el texto tiene caracteres que la fuente
 * estándar no admite se usa la fuente Unicode integrada.
 */
function pickFont(ann, fonts, text) {
  const bold = Boolean(ann.bold);
  const family = ann.fontFamily ?? "";
  const unicode = bold ? fonts.bold : fonts.regular;
  let preferred;
  if (isMonoFamily(family)) {
    preferred = bold ? fonts.monoBold : fonts.mono;
  } else if (isSerifFamily(family)) {
    preferred = bold ? fonts.serifBold : fonts.serif;
  } else {
    preferred = bold ? fonts.helvBold : fonts.helv;
  }
  return canEncode(preferred, text) ? preferred : unicode;
}

function fontKey(font, fonts) {
  if (font === fonts.serif) return "F3";
  if (font === fonts.serifBold) return "F4";
  if (font === fonts.mono) return "F5";
  if (font === fonts.monoBold) return "F6";
  if (font === fonts.helv) return "F7";
  if (font === fonts.helvBold) return "F8";
  return font === fonts.bold ? "F2" : "F1";
}

function truncateToWidth(font, text, size, maxWidth) {
  let value = String(text ?? "");
  if (font.widthOfTextAtSize(value, size) <= maxWidth) return value;
  while (value.length > 1 && font.widthOfTextAtSize(`${value}…`, size) > maxWidth) {
    value = value.slice(0, -1);
  }
  return `${value}…`;
}

async function loadFontData() {
  if (!fontDataPromise) {
    fontDataPromise = Promise.all([
      fetch(FONT_REGULAR_URL).then((response) => {
        if (!response.ok) throw new Error("No se pudo cargar la fuente Unicode.");
        return response.arrayBuffer();
      }),
      fetch(FONT_BOLD_URL).then((response) => {
        if (!response.ok) throw new Error("No se pudo cargar la fuente Unicode.");
        return response.arrayBuffer();
      }),
    ]).then(([regular, bold]) => ({
      regular: new Uint8Array(regular),
      bold: new Uint8Array(bold),
    }));
  }
  return fontDataPromise;
}

async function embedFonts(doc) {
  if (!window.fontkit) {
    throw new Error("No se pudo cargar el motor de fuentes Unicode.");
  }
  doc.registerFontkit(window.fontkit);
  const data = await loadFontData();
  return {
    regular: await doc.embedFont(data.regular, { subset: true }),
    bold: await doc.embedFont(data.bold, { subset: true }),
    // Equivalentes estándar para conservar el aspecto de líneas originales
    // con tipografía sans, serif o monoespaciada.
    helv: await doc.embedFont(StandardFonts.Helvetica),
    helvBold: await doc.embedFont(StandardFonts.HelveticaBold),
    serif: await doc.embedFont(StandardFonts.TimesRoman),
    serifBold: await doc.embedFont(StandardFonts.TimesRomanBold),
    mono: await doc.embedFont(StandardFonts.Courier),
    monoBold: await doc.embedFont(StandardFonts.CourierBold),
  };
}

async function embedImage(doc, ann, cache) {
  if (cache.has(ann.dataUrl)) return cache.get(ann.dataUrl);
  const base64 = ann.dataUrl.split(",")[1] ?? "";
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  const isPng = /^data:image\/png/i.test(ann.dataUrl);
  const embedded = isPng
    ? await doc.embedPng(bytes)
    : await doc.embedJpg(bytes);
  cache.set(ann.dataUrl, embedded);
  return embedded;
}

function runsForAnnotation(ann) {
  if (Array.isArray(ann.runs) && ann.runs.length) {
    return ann.runs.map((run) => ({
      text: String(run.text ?? ""),
      color: run.color ?? ann.color ?? "#111827",
      fontFamily: run.fontFamily ?? ann.fontFamily ?? "",
      size: Number(run.size) || ann.size,
      bold: Boolean(run.bold ?? ann.bold),
    }));
  }
  return [
    {
      text: String(ann.text ?? ""),
      color: ann.color ?? "#111827",
      fontFamily: ann.fontFamily ?? "",
      size: ann.size,
      bold: Boolean(ann.bold),
    },
  ];
}

function splitRunsIntoLines(runs) {
  const lines = [[]];
  for (const run of runs) {
    const parts = String(run.text ?? "").split("\n");
    parts.forEach((part, index) => {
      if (index > 0) lines.push([]);
      if (part) lines[lines.length - 1].push({ ...run, text: part });
    });
  }
  // Conserva las líneas en blanco intermedias (saltos dobles), pero no las
  // vacías del final.
  while (lines.length && lines[lines.length - 1].length === 0) lines.pop();
  return lines;
}

function lineHeightOf(line, ann) {
  return Math.max(...line.map((run) => run.size), ann.size) * 1.25;
}

function drawTextAnnotation(page, ann, fonts, strippedKeys) {
  // Si el texto original se eliminó del content stream no hace falta taparlo.
  if (ann.cover && !strippedKeys?.has(ann.coverKey)) {
    page.drawRectangle({
      x: ann.x,
      y: ann.y,
      width: ann.w,
      height: ann.h,
      color: rgb(1, 1, 1),
    });
  }

  // Texto original reeditado: cada tramo conserva su color, fuente y tamaño.
  if (Array.isArray(ann.runs) && ann.runs.length) {
    const lines = splitRunsIntoLines(runsForAnnotation(ann));
    let baseline = ann.y + ann.h - PADDING_Y - ann.size * 0.82;
    for (let index = 0; index < lines.length; index += 1) {
      if (index > 0) baseline -= lineHeightOf(lines[index - 1], ann);
      let cursor = ann.x + PADDING_X;
      for (const run of lines[index]) {
        const font = pickFont(run, fonts, run.text);
        const safe = sanitizeText(font, run.text);
        if (!safe) continue;
        page.drawText(safe, {
          x: cursor,
          y: baseline,
          size: run.size,
          font,
          color: color(run.color),
        });
        cursor += font.widthOfTextAtSize(safe, run.size);
      }
    }
    return;
  }

  const font = pickFont(ann, fonts, ann.text);
  const size = ann.size;
  const maxWidth = Math.max(ann.w - PADDING_X * 2, size);
  const safeText = sanitizeText(font, ann.text);
  const lines = wrapText(font, safeText, size, maxWidth);
  const lineHeight = size * 1.25;
  let baseline = ann.y + ann.h - PADDING_Y - size * 0.82;
  for (const line of lines) {
    if (line) {
      page.drawText(line, {
        x: ann.x + PADDING_X,
        y: baseline,
        size,
        font,
        color: color(ann.color),
      });
    }
    baseline -= lineHeight;
  }
}

function appendRunsAppearance(parts, ann, fonts, height) {
  const lines = splitRunsIntoLines(runsForAnnotation(ann));
  parts.push("BT");
  let baseline = height - PADDING_Y - ann.size * 0.82;
  for (let index = 0; index < lines.length; index += 1) {
    if (index > 0) baseline -= lineHeightOf(lines[index - 1], ann);
    let cursor = PADDING_X;
    for (const run of lines[index]) {
      const font = pickFont(run, fonts, run.text);
      const safe = sanitizeText(font, run.text);
      if (!safe) continue;
      parts.push(
        `/${fontKey(font, fonts)} ${num(run.size)} Tf`,
        `${colorParts(run.color)} rg`,
        `1 0 0 1 ${num(cursor)} ${num(baseline)} Tm`,
        `${font.encodeText(safe).toString()} Tj`,
      );
      cursor += font.widthOfTextAtSize(safe, run.size);
    }
  }
  parts.push("ET");
}

/**
 * Añade una capa de texto invisible con el resultado del OCR para que las
 * páginas escaneadas se puedan buscar y seleccionar también en el PDF
 * exportado. Las líneas reescritas por el usuario se omiten porque ya tienen
 * su texto visible.
 */
function drawSearchableOcrText(page, items, covered, fonts) {
  if (!items?.length) return;
  const font = fonts.regular;
  for (let index = 0; index < items.length; index += 1) {
    if (covered?.has(index)) continue;
    const item = items[index];
    if (!item?.str?.trim()) continue;
    const transform = item.transform;
    if (!Array.isArray(transform) || transform.length < 6) continue;
    const size = Math.max(item.height || transform[3] || 8, 1) * 0.86;
    const text = sanitizeText(font, item.str);
    page.drawText(text, {
      x: transform[4],
      y: transform[5] + (item.height || size) * 0.16,
      size,
      font,
      color: rgb(0, 0, 0),
      opacity: 0,
    });
  }
}

function removeWidgets(out, page) {
  const annots = page.node.lookupMaybe(PDFName.of("Annots"), PDFArray);
  if (!annots) return;
  const kept = annots.asArray().filter((item) => {
    const dict = out.context.lookup(item, PDFDict);
    if (!dict) return true;
    const subtype = dict.lookup(PDFName.of("Subtype"), PDFName);
    if (!subtype) return true;
    const name = subtype.asString();
    return name !== "Widget" && name !== "/Widget";
  });
  const next = out.context.obj([]);
  for (const item of kept) next.push(item);
  page.node.set(PDFName.of("Annots"), next);
}

function storedFieldValue(field) {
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

async function drawFormValues(page, entry, fonts, includeForms) {
  if (!includeForms) return;
  let fields = [];
  try {
    fields = await getFormFields(entry);
  } catch {
    return;
  }
  for (const field of fields) {
    const value = storedFieldValue(field);
    if (value === undefined || value === null || value === "" || value === false) {
      continue;
    }
    if (
      field.type === "radio" &&
      String(value) !== String(field.buttonValue || field.exportValue)
    ) {
      continue;
    }
    const [x1, y1, x2, y2] = field.rect;
    const x = Math.min(x1, x2);
    const y = Math.min(y1, y2);
    const w = Math.abs(x2 - x1);
    const h = Math.abs(y2 - y1);
    if (w < 1 || h < 1) continue;

    page.drawRectangle({
      x,
      y,
      width: w,
      height: h,
      color: rgb(1, 1, 1),
    });

    if (field.type === "checkbox" || field.type === "radio") {
      if (field.type === "radio") {
        page.drawCircle({
          x: x + w / 2,
          y: y + h / 2,
          size: Math.max(Math.min(w, h) * 0.28, 1),
          color: rgb(0.05, 0.05, 0.08),
        });
      } else {
        const size = Math.max(Math.min(h * 0.8, 12), 6);
        page.drawText("X", {
          x: x + Math.max(w * 0.2, 1),
          y: y + Math.max((h - size) / 2, 0),
          size,
          font: fonts.bold,
          color: rgb(0.05, 0.05, 0.08),
        });
      }
      page.drawRectangle({
        x,
        y,
        width: w,
        height: h,
        borderColor: rgb(0.25, 0.28, 0.35),
        borderWidth: 0.7,
      });
    } else {
      const size = Math.max(Math.min(h * 0.58, 12), 6);
      const maxWidth = Math.max(w - 4, size);
      const raw = String(value);
      if (field.multiline) {
        const lines = wrapText(fonts.regular, raw, size, maxWidth);
        const lineHeight = size * 1.18;
        const maxLines = Math.max(Math.floor((h - 3) / lineHeight), 1);
        let yLine = y + h - 3 - size * 0.82;
        for (const line of lines.slice(0, maxLines)) {
          if (line) {
            page.drawText(sanitizeText(fonts.regular, line), {
              x: x + 2,
              y: yLine,
              size,
              font: fonts.regular,
              color: rgb(0.05, 0.05, 0.08),
            });
          }
          yLine -= lineHeight;
        }
      } else {
        const text = sanitizeText(
          fonts.regular,
          truncateToWidth(fonts.regular, raw, size, maxWidth),
        );
        page.drawText(text, {
          x: x + 2,
          y: y + Math.max((h - size) / 2, 0) + size * 0.16,
          size,
          font: fonts.regular,
          color: rgb(0.05, 0.05, 0.08),
        });
      }
      page.drawRectangle({
        x,
        y,
        width: w,
        height: h,
        borderColor: rgb(0.25, 0.28, 0.35),
        borderWidth: 0.6,
      });
    }
  }
}

/* ------------------------------------------------------------------ */
/* anotaciones PDF nativas                                            */
/* ------------------------------------------------------------------ */

function addAnnot(out, page, dict) {
  const ref = out.context.register(dict);
  let annots = page.node.lookupMaybe(PDFName.of("Annots"), PDFArray);
  if (!annots) {
    annots = out.context.obj([]);
    page.node.set(PDFName.of("Annots"), annots);
  }
  annots.push(ref);
  return ref;
}

function makeAppearance(out, content, width, height, resources) {
  const stream = out.context.stream(content, {
    Type: "XObject",
    Subtype: "Form",
    BBox: [0, 0, num(width), num(height)],
    Matrix: [1, 0, 0, 1, 0, 0],
    Resources: resources ?? {},
  });
  return out.context.register(stream);
}

function baseAnnotation(out, ann, subtype, appearanceRef) {
  const author = state.meta.author || "EditPDFcore";
  return out.context.obj({
    Type: "Annot",
    Subtype: subtype,
    Rect: [num(ann.x), num(ann.y), num(ann.x + ann.w), num(ann.y + ann.h)],
    F: 4,
    T: PDFHexString.fromText(author),
    Contents: PDFHexString.fromText(ann.text ?? ""),
    M: PDFString.of(pdfDate()),
    AP: { N: appearanceRef },
  });
}

function addNativeAnnotation(
  out,
  page,
  ann,
  fonts,
  imageCache,
  helv,
  strippedKeys,
) {
  const { r, g, b } = hexToRgb(ann.color ?? "#111827");
  const width = Math.max(ann.w, 1);
  const height = Math.max(ann.h, 1);

  if (ann.type === "text") {
    const parts = [];
    const size = ann.size;
    if (ann.cover && !strippedKeys?.has(ann.coverKey)) {
      parts.push("1 1 1 rg", `0 0 ${num(width)} ${num(height)} re f`);
    }
    if (Array.isArray(ann.runs) && ann.runs.length) {
      appendRunsAppearance(parts, ann, fonts, height);
    } else {
      const font = pickFont(ann, fonts, ann.text);
      const key = fontKey(font, fonts);
      const maxWidth = Math.max(width - PADDING_X * 2, size);
      const lines = wrapText(
        font,
        sanitizeText(font, ann.text),
        size,
        maxWidth,
      );
      const lineHeight = size * 1.25;
      parts.push(
        "BT",
        `/${key} ${num(size)} Tf`,
        `${colorParts(ann.color ?? "#111827")} rg`,
      );
      let baseline = height - PADDING_Y - size * 0.82;
      for (const line of lines) {
        if (line) {
          parts.push(
            `1 0 0 1 ${num(PADDING_X)} ${num(baseline)} Tm`,
            `${font.encodeText(line).toString()} Tj`,
          );
        }
        baseline -= lineHeight;
      }
      parts.push("ET");
    }
    const ap = makeAppearance(out, parts.join("\n"), width, height, {
      Font: {
        F1: fonts.regular.ref,
        F2: fonts.bold.ref,
        F3: fonts.serif.ref,
        F4: fonts.serifBold.ref,
        F5: fonts.mono.ref,
        F6: fonts.monoBold.ref,
        F7: fonts.helv.ref,
        F8: fonts.helvBold.ref,
      },
    });
    const dict = baseAnnotation(out, ann, "FreeText", ap);
    dict.set(PDFName.of("DA"), PDFString.of(`/Helv ${num(size)} Tf 0 0 0 rg`));
    dict.set(PDFName.of("Q"), out.context.obj(0));
    dict.set(PDFName.of("C"), out.context.obj([r, g, b]));
    if (helv) {
      dict.set(PDFName.of("DR"), out.context.obj({ Font: { Helv: helv.ref } }));
    }
    addAnnot(out, page, dict);
    return;
  }

  if (ann.type === "highlight") {
    const opacity = ann.opacity ?? 0.35;
    const gs = out.context.obj({
      Type: "ExtGState",
      ca: opacity,
      CA: opacity,
      BM: "Multiply",
    });
    const ap = makeAppearance(
      out,
      [
        "q",
        "/GS0 gs",
        `${colorParts(ann.color)} rg`,
        `0 0 ${num(width)} ${num(height)} re f`,
        "Q",
      ].join("\n"),
      width,
      height,
      { ExtGState: { GS0: gs } },
    );
    const dict = baseAnnotation(out, ann, "Highlight", ap);
    dict.set(PDFName.of("C"), out.context.obj([r, g, b]));
    dict.set(PDFName.of("CA"), out.context.obj(opacity));
    dict.set(PDFName.of("BM"), PDFName.of("Multiply"));
    dict.set(
      PDFName.of("QuadPoints"),
      out.context.obj([
        num(ann.x),
        num(ann.y + height),
        num(ann.x + width),
        num(ann.y + height),
        num(ann.x),
        num(ann.y),
        num(ann.x + width),
        num(ann.y),
      ]),
    );
    addAnnot(out, page, dict);
    return;
  }

  if (ann.type === "rect") {
    const lineWidth = Math.max(ann.lineWidth ?? 2, 0.5);
    const inset = lineWidth / 2;
    const ap = makeAppearance(
      out,
      [
        "q",
        `${colorParts(ann.color)} RG`,
        `${num(lineWidth)} w`,
        `${num(inset)} ${num(inset)} ${num(Math.max(width - lineWidth, 0.1))} ${num(
          Math.max(height - lineWidth, 0.1),
        )} re S`,
        "Q",
      ].join("\n"),
      width,
      height,
      {},
    );
    const dict = baseAnnotation(out, ann, "Square", ap);
    dict.set(PDFName.of("C"), out.context.obj([r, g, b]));
    dict.set(PDFName.of("BS"), out.context.obj({ W: lineWidth, S: "S" }));
    addAnnot(out, page, dict);
    return;
  }

  if (ann.type === "whiteout") {
    const ap = makeAppearance(
      out,
      ["1 1 1 rg", `0 0 ${num(width)} ${num(height)} re f`].join("\n"),
      width,
      height,
      {},
    );
    const dict = baseAnnotation(out, ann, "Square", ap);
    dict.set(PDFName.of("C"), out.context.obj([1, 1, 1]));
    dict.set(PDFName.of("IC"), out.context.obj([1, 1, 1]));
    dict.set(PDFName.of("BS"), out.context.obj({ W: 0 }));
    addAnnot(out, page, dict);
    return;
  }

  if (ann.type === "ink") {
    const points = ann.points ?? [];
    if (points.length < 2) return;
    const local = points.map(([x, y]) => [x - ann.x, y - ann.y]);
    const path = local
      .map(([x, y], index) => `${num(x)} ${num(y)} ${index === 0 ? "m" : "l"}`)
      .join("\n");
    const lineWidth = Math.max(ann.lineWidth ?? 2, 0.5);
    const ap = makeAppearance(
      out,
      [
        "q",
        `${colorParts(ann.color)} RG`,
        `${num(lineWidth)} w`,
        "1 J",
        "1 j",
        path,
        "S",
        "Q",
      ].join("\n"),
      width,
      height,
      {},
    );
    const dict = baseAnnotation(out, ann, "Ink", ap);
    dict.set(PDFName.of("C"), out.context.obj([r, g, b]));
    dict.set(PDFName.of("BS"), out.context.obj({ W: lineWidth, S: "S" }));
    dict.set(
      PDFName.of("InkList"),
      out.context.obj([
        points.flatMap(([x, y]) => [num(x), num(y)]),
      ]),
    );
    addAnnot(out, page, dict);
    return;
  }

  if (ann.type === "image") {
    // La imagen se embebe de forma asíncrona antes de llamar a esta función.
    const image = imageCache.get(ann.dataUrl);
    if (!image) return;
    const ap = makeAppearance(
      out,
      ["q", `${num(width)} 0 0 ${num(height)} 0 0 cm`, "/Im0 Do", "Q"].join(
        "\n",
      ),
      width,
      height,
      { XObject: { Im0: image.ref } },
    );
    const dict = baseAnnotation(out, ann, "Stamp", ap);
    dict.set(PDFName.of("Name"), PDFName.of("Draft"));
    addAnnot(out, page, dict);
  }
}

async function setupAcroForm(out) {
  const helv = await out.embedFont(StandardFonts.Helvetica);
  const catalog = out.catalog;
  let acro = catalog.lookupMaybe(PDFName.of("AcroForm"), PDFDict);
  if (!acro) {
    acro = out.context.obj({ Fields: [] });
    catalog.set(PDFName.of("AcroForm"), acro);
  }
  let dr = acro.lookupMaybe(PDFName.of("DR"), PDFDict);
  if (!dr) {
    dr = out.context.obj({});
    acro.set(PDFName.of("DR"), dr);
  }
  let fonts = dr.lookupMaybe(PDFName.of("Font"), PDFDict);
  if (!fonts) {
    fonts = out.context.obj({});
    dr.set(PDFName.of("Font"), fonts);
  }
  fonts.set(PDFName.of("Helv"), helv.ref);
  return helv;
}

/* ------------------------------------------------------------------ */
/* rasterizado de respaldo                                            */
/* ------------------------------------------------------------------ */

async function rasterizeEntry(entry, quality) {
  const pdfPage = await getPdfPage(entry);
  const viewport = pdfPage.getViewport({ scale: quality, rotation: 0 });
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(viewport.width));
  canvas.height = Math.max(1, Math.round(viewport.height));
  const context = canvas.getContext("2d", { alpha: false });
  context.fillStyle = "#ffffff";
  context.fillRect(0, 0, canvas.width, canvas.height);
  await pdfPage.render({
    canvasContext: context,
    canvas,
    viewport,
    // "print" evita la dependencia de requestAnimationFrame y no dibuja
    // anotaciones interactivas: solo el contenido real de la página.
    intent: "print",
    annotationMode: 0,
  }).promise;
  return canvas;
}

function canvasToJpegBytes(canvas) {
  const dataUrl = canvas.toDataURL("image/jpeg", 0.92);
  const binary = atob(dataUrl.split(",")[1] ?? "");
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

async function addRasterPage(out, entry, quality) {
  const pdfPage = entry.blank ? null : await getPdfPage(entry);
  const intrinsicRotation = pdfPage?.rotate ?? 0;
  const canvas = await rasterizeEntry(entry, quality);
  const image = await out.embedJpg(canvasToJpegBytes(canvas));
  const page = out.addPage([entry.width, entry.height]);
  page.drawImage(image, {
    x: 0,
    y: 0,
    width: entry.width,
    height: entry.height,
  });
  page.setRotation(
    degrees(normalizeAngle(intrinsicRotation + entry.rotation)),
  );
  return page;
}

async function addPageForEntry(
  out,
  entry,
  { loaded, rasterSources, quality, includeForms, deletedText },
) {
  if (entry.blank) {
    const page = out.addPage([entry.width, entry.height]);
    page.setRotation(degrees(normalizeAngle(entry.rotation)));
    return { page, stripped: new Set() };
  }

  if (!rasterSources.has(entry.sourceId)) {
    try {
      const source = loaded.get(entry.sourceId);
      const [copied] = await out.copyPages(source, [entry.srcIndex]);
      const page = out.addPage(copied);
      const base = page.getRotation().angle ?? 0;
      page.setRotation(degrees(normalizeAngle(base + entry.rotation)));
      let stripped = new Set();
      if (deletedText?.size) {
        let items = [];
        let shows = null;
        try {
          items = await getTextItems(entry);
          shows = await getTextShows(entry);
        } catch (error) {
          console.warn("No se pudo leer la capa de texto original:", error);
        }
        stripped = stripCoveredText(out, page, items, deletedText, shows);
      }
      if (includeForms) removeWidgets(out, page);
      return { page, stripped };
    } catch (error) {
      // Algunas páginas usan recursos que pdf-lib no puede copiar; se
      // rasterizan para que la exportación nunca se detenga.
      console.warn("Página rasterizada por incompatibilidad:", error);
      rasterSources.add(entry.sourceId);
    }
  }

  return { page: await addRasterPage(out, entry, quality), stripped: new Set() };
}

function clearAcroFields(out) {
  const acro = out.catalog.lookupMaybe(PDFName.of("AcroForm"), PDFDict);
  if (!acro) return;
  acro.set(PDFName.of("Fields"), out.context.obj([]));
  acro.delete(PDFName.of("NeedAppearances"));
  acro.delete(PDFName.of("CO"));
  acro.delete(PDFName.of("XFA"));
}

/**
 * pdf-lib copia las anotaciones/widgets de cada página pero no el AcroForm
 * del catálogo. Al no aplanar los formularios reconstruimos el AcroForm con
 * los campos raíz que siguen enlazados a esos widgets, para que el PDF
 * conserve formularios rellenables.
 */
function restoreAcroForm(out) {
  const fields = [];
  const seen = new Set();
  for (const page of out.getPages()) {
    const annots = page.node.lookupMaybe(PDFName.of("Annots"), PDFArray);
    if (!annots) continue;
    for (const item of annots.asArray()) {
      const widget = out.context.lookup(item, PDFDict);
      if (!widget) continue;
      const subtype = widget.lookup(PDFName.of("Subtype"), PDFName);
      if (!subtype) continue;
      const name = subtype.asString();
      if (name !== "Widget" && name !== "/Widget") continue;
      let field = widget;
      let fieldRef = out.context.getObjectRef(field);
      for (let depth = 0; depth < 32; depth += 1) {
        const parent = field.lookupMaybe(PDFName.of("Parent"), PDFDict);
        if (!parent) break;
        field = parent;
        const ref = out.context.getObjectRef(field);
        if (ref) fieldRef = ref;
      }
      if (!fieldRef) continue;
      const key = fieldRef.toString();
      if (seen.has(key)) continue;
      seen.add(key);
      fields.push(fieldRef);
    }
  }
  if (fields.length === 0) return;
  let acro = out.catalog.lookupMaybe(PDFName.of("AcroForm"), PDFDict);
  if (!acro) {
    acro = out.context.obj({});
    out.catalog.set(PDFName.of("AcroForm"), acro);
  }
  acro.set(PDFName.of("Fields"), out.context.obj(fields));
  acro.delete(PDFName.of("NeedAppearances"));
  acro.delete(PDFName.of("CO"));
  acro.delete(PDFName.of("XFA"));
}

/* ------------------------------------------------------------------ */
/* borrado real del texto original                                     */
/* ------------------------------------------------------------------ */

const CONTENT_WS = new Uint8Array(256);
for (const code of [0, 9, 10, 12, 13, 32]) CONTENT_WS[code] = 1;
const CONTENT_DELIM = new Uint8Array(256);
for (const code of [37, 40, 41, 47, 60, 62, 91, 93, 123, 125]) {
  CONTENT_DELIM[code] = 1;
}

function latin1FromBytes(bytes) {
  let result = "";
  const chunk = 8192;
  for (let index = 0; index < bytes.length; index += chunk) {
    result += String.fromCharCode(...bytes.subarray(index, index + chunk));
  }
  return result;
}

function bytesFromLatin1(text) {
  const bytes = new Uint8Array(text.length);
  for (let index = 0; index < text.length; index += 1) {
    bytes[index] = text.charCodeAt(index) & 0xff;
  }
  return bytes;
}

function skipContentSpace(bytes, index) {
  const length = bytes.length;
  let cursor = index;
  while (cursor < length) {
    const code = bytes[cursor];
    if (CONTENT_WS[code]) {
      cursor += 1;
      continue;
    }
    if (code === 37) {
      cursor += 1;
      while (
        cursor < length &&
        bytes[cursor] !== 10 &&
        bytes[cursor] !== 13
      ) {
        cursor += 1;
      }
      continue;
    }
    break;
  }
  return cursor;
}

function skipContentLiteral(bytes, index) {
  const length = bytes.length;
  let cursor = index + 1;
  let depth = 0;
  while (cursor < length) {
    const code = bytes[cursor];
    if (code === 92) {
      cursor += 2;
      if (bytes[cursor - 1] === 13 && bytes[cursor] === 10) cursor += 1;
      continue;
    }
    if (code === 40) depth += 1;
    else if (code === 41) {
      if (depth === 0) return cursor + 1;
      depth -= 1;
    }
    cursor += 1;
  }
  return cursor;
}

function skipContentHex(bytes, index) {
  const length = bytes.length;
  let cursor = index + 1;
  while (cursor < length && bytes[cursor] !== 62) cursor += 1;
  return cursor < length ? cursor + 1 : cursor;
}

function skipContentDict(bytes, index) {
  const length = bytes.length;
  let cursor = index + 2;
  let depth = 1;
  while (cursor < length && depth > 0) {
    const code = bytes[cursor];
    if (code === 37) {
      while (
        cursor < length &&
        bytes[cursor] !== 10 &&
        bytes[cursor] !== 13
      ) {
        cursor += 1;
      }
      continue;
    }
    if (code === 40) {
      cursor = skipContentLiteral(bytes, cursor);
      continue;
    }
    if (code === 60) {
      if (bytes[cursor + 1] === 60) {
        depth += 1;
        cursor += 2;
      } else {
        cursor = skipContentHex(bytes, cursor);
      }
      continue;
    }
    if (code === 62 && bytes[cursor + 1] === 62) {
      depth -= 1;
      cursor += 2;
      continue;
    }
    cursor += 1;
  }
  return cursor;
}

function skipContentInlineImage(bytes, index) {
  const length = bytes.length;
  let cursor = skipContentSpace(bytes, index + 2);
  // Cabecera de la imagen inline: pares clave/valor hasta la palabra ID.
  while (cursor < length) {
    cursor = skipContentSpace(bytes, cursor);
    const code = bytes[cursor];
    if (code === 40) {
      cursor = skipContentLiteral(bytes, cursor);
      continue;
    }
    if (code === 60) {
      cursor =
        bytes[cursor + 1] === 60
          ? skipContentDict(bytes, cursor)
          : skipContentHex(bytes, cursor);
      continue;
    }
    const start = cursor;
    while (
      cursor < length &&
      !CONTENT_WS[bytes[cursor]] &&
      !CONTENT_DELIM[bytes[cursor]]
    ) {
      cursor += 1;
    }
    if (cursor === start) {
      cursor += 1;
      continue;
    }
    if (latin1FromBytes(bytes.subarray(start, cursor)) === "ID") {
      if (cursor < length) cursor += 1;
      break;
    }
  }
  // Datos binarios hasta EI delimitado por espacios.
  while (cursor < length) {
    if (CONTENT_WS[bytes[cursor]]) {
      let next = cursor;
      while (next < length && CONTENT_WS[bytes[next]]) next += 1;
      if (
        bytes[next] === 69 &&
        bytes[next + 1] === 73 &&
        (next + 2 >= length ||
          CONTENT_WS[bytes[next + 2]] ||
          CONTENT_DELIM[bytes[next + 2]])
      ) {
        return next + 2;
      }
    }
    cursor += 1;
  }
  return length;
}

function nextContentToken(bytes, index) {
  const length = bytes.length;
  let cursor = skipContentSpace(bytes, index);
  if (cursor >= length) return { done: true, next: cursor };
  const code = bytes[cursor];
  const start = cursor;

  if (code === 91) {
    const items = [];
    cursor += 1;
    for (;;) {
      const result = nextContentToken(bytes, cursor);
      cursor = result.next;
      if (result.endArray || result.done) break;
      items.push(result.token);
    }
    return {
      token: {
        kind: "arr",
        items,
        raw: `[${items.map((item) => item.raw).join(" ")}]`,
      },
      next: cursor,
    };
  }
  if (code === 93) return { endArray: true, next: cursor + 1 };
  if (code === 60 && bytes[cursor + 1] === 60) {
    const end = skipContentDict(bytes, cursor);
    return {
      token: { kind: "dict", raw: latin1FromBytes(bytes.subarray(start, end)) },
      next: end,
    };
  }
  if (code === 60) {
    const end = skipContentHex(bytes, cursor);
    return {
      token: { kind: "str", raw: latin1FromBytes(bytes.subarray(start, end)) },
      next: end,
    };
  }
  if (code === 40) {
    const end = skipContentLiteral(bytes, cursor);
    return {
      token: { kind: "str", raw: latin1FromBytes(bytes.subarray(start, end)) },
      next: end,
    };
  }
  if (code === 47) {
    cursor += 1;
    while (
      cursor < length &&
      !CONTENT_WS[bytes[cursor]] &&
      !CONTENT_DELIM[bytes[cursor]]
    ) {
      cursor += 1;
    }
    return {
      token: { kind: "name", raw: latin1FromBytes(bytes.subarray(start, cursor)) },
      next: cursor,
    };
  }
  if (
    (code >= 48 && code <= 57) ||
    code === 43 ||
    code === 45 ||
    code === 46
  ) {
    cursor += 1;
    while (cursor < length) {
      const digit = bytes[cursor];
      if ((digit >= 48 && digit <= 57) || digit === 46) cursor += 1;
      else break;
    }
    return {
      token: { kind: "num", raw: latin1FromBytes(bytes.subarray(start, cursor)) },
      next: cursor,
    };
  }

  while (
    cursor < length &&
    !CONTENT_WS[bytes[cursor]] &&
    !CONTENT_DELIM[bytes[cursor]]
  ) {
    cursor += 1;
  }
  if (cursor === start) cursor += 1;
  const raw = latin1FromBytes(bytes.subarray(start, cursor));
  if (raw === "BI") {
    const end = skipContentInlineImage(bytes, start);
    return {
      token: { kind: "inline", raw: latin1FromBytes(bytes.subarray(start, end)) },
      next: end,
    };
  }
  return { token: { kind: "word", raw }, next: cursor };
}

function parseContentOperators(bytes) {
  const operators = [];
  let operands = [];
  let index = 0;
  for (;;) {
    const result = nextContentToken(bytes, index);
    index = result.next;
    if (result.done) break;
    if (result.endArray) continue;
    const token = result.token;
    if (token.kind === "word") {
      if (
        token.raw === "true" ||
        token.raw === "false" ||
        token.raw === "null"
      ) {
        operands.push(token);
        continue;
      }
      operators.push({ op: token.raw, operands });
      operands = [];
    } else if (token.kind === "inline") {
      operators.push({ op: "INLINE", operands: [], raw: token.raw });
    } else {
      operands.push(token);
    }
  }
  if (operands.length > 0) operators.push({ op: "", operands });
  return operators;
}

function serializeContentOperators(operators) {
  return operators
    .filter((operator) => !operator.drop)
    .map((operator) => {
      if (operator.raw !== undefined) return operator.raw;
      const parts = operator.operands.map((token) => token.raw);
      if (operator.op) parts.push(operator.op);
      return parts.join(" ");
    })
    .join("\n");
}

const IDENTITY_MATRIX = [1, 0, 0, 1, 0, 0];

function multiplyMatrix(first, second) {
  return [
    first[0] * second[0] + first[2] * second[1],
    first[1] * second[0] + first[3] * second[1],
    first[0] * second[2] + first[2] * second[3],
    first[1] * second[2] + first[3] * second[3],
    first[4] * second[0] + first[5] * second[2] + second[4],
    first[4] * second[1] + first[5] * second[3] + second[5],
  ];
}

function translationMatrix(x, y) {
  return [1, 0, 0, 1, x, y];
}

function transformPoint(matrix, x, y) {
  return [
    matrix[0] * x + matrix[2] * y + matrix[4],
    matrix[1] * x + matrix[3] * y + matrix[5],
  ];
}

function operandsToNumbers(operands, count) {
  return operands
    .slice(-count)
    .map((token) => {
      const value = Number.parseFloat(token?.raw);
      return Number.isFinite(value) ? value : 0;
    });
}

/**
 * Elimina del content stream los operadores de texto que pdf.js identifica
 * con los elementos que el usuario ha reescrito. Devuelve el conjunto de
 * índices de elementos realmente eliminados.
 *
 * Se empareja cada Tj/TJ con su elemento por posición y tamaño de fuente.
 * En los TJ se puede quitar un fragmento y compensar el avance con un número
 * para que el resto de la línea no se desplace.
 */
function decodedStringLength(raw) {
  if (typeof raw !== "string") return 0;
  if (raw.startsWith("<")) {
    let digits = 0;
    for (let index = 1; index < raw.length - 1; index += 1) {
      if (/[0-9a-fA-F]/.test(raw[index])) digits += 1;
    }
    return Math.floor(digits / 2);
  }
  if (!raw.startsWith("(")) return 0;
  let count = 0;
  for (let index = 1; index < raw.length - 1; index += 1) {
    const char = raw[index];
    if (char !== "\\") {
      count += 1;
      continue;
    }
    const next = raw[index + 1];
    index += 1;
    if (next === "\r") {
      if (raw[index + 1] === "\n") index += 1;
      continue;
    }
    if (next === "\n") continue;
    if (next >= "0" && next <= "7") {
      let extra = 0;
      while (extra < 2 && raw[index + 1] >= "0" && raw[index + 1] <= "7") {
        index += 1;
        extra += 1;
      }
    }
    count += 1;
  }
  return count;
}

function itemContainsPoint(item, x, y, height) {
  const transform = item.transform;
  if (!Array.isArray(transform) || transform.length < 6) return false;
  if (height > 0) {
    const itemHeight = Math.hypot(transform[2], transform[3]);
    if (itemHeight > 0 && Math.abs(itemHeight - height) > 0.8) return false;
  }
  const axisLength = Math.hypot(transform[0], transform[1]) || 1;
  const axisX = transform[0] / axisLength;
  const axisY = transform[1] / axisLength;
  const dx = x - transform[4];
  const dy = y - transform[5];
  const along = dx * axisX + dy * axisY;
  const perpendicular = Math.abs(-dx * axisY + dy * axisX);
  const width = Math.max(item.width || 0, 0);
  return perpendicular <= 1.5 && along >= -1 && along <= width + 1;
}

/**
 * Elimina del content stream los operadores de texto que pdf.js identifica
 * con los elementos que el usuario ha reescrito. Devuelve el conjunto de
 * índices de elementos realmente eliminados.
 *
 * Se empareja cada Tj/TJ con su elemento por posición y tamaño de fuente.
 * En los TJ se puede quitar un fragmento y compensar el avance con un número
 * para que el resto de la línea no se desplace.
 */
function stripTextOperators(operators, items, deleted, shows) {
  const removed = new Set();
  if (!deleted?.size || !items?.length) return removed;

  let ctm = IDENTITY_MATRIX.slice();
  let textMatrix = IDENTITY_MATRIX.slice();
  let lineMatrix = IDENTITY_MATRIX.slice();
  const stack = [];
  let fontSize = 0;
  let leading = 0;
  let horizontalScale = 1;
  let textRise = 0;

  const currentMatrix = () => multiplyMatrix(ctm, textMatrix);
  const currentOrigin = () =>
    transformPoint(
      ctm,
      textMatrix[4] + textMatrix[2] * textRise,
      textMatrix[5] + textMatrix[3] * textRise,
    );
  const effectiveHeight = () => {
    if (fontSize <= 0) return 0;
    const matrix = currentMatrix();
    return fontSize * Math.hypot(matrix[2], matrix[3]);
  };
  const currentAxis = () => {
    const matrix = currentMatrix();
    const length = Math.hypot(matrix[0], matrix[1]) || 1;
    return [matrix[0] / length, matrix[1] / length, length];
  };
  const unitAdvance = () => {
    if (fontSize <= 0) return 0;
    return fontSize * horizontalScale * currentAxis()[2];
  };
  const compensationNumber = (width, unit) => {
    if (!(width > 0) || !(unit > 0)) return null;
    return { kind: "num", raw: String(num((-width * 1000) / unit)) };
  };
  // El texto mostrado avanza la matriz de texto. Sin este avance dos Tj
  // consecutivos en la misma línea no se podrían emparejar con su elemento.
  const advanceShow = (userAdvance) => {
    if (!(userAdvance > 0)) return;
    const matrix = currentMatrix();
    const axis = Math.hypot(matrix[0], matrix[1]) || 1;
    textMatrix = multiplyMatrix(
      textMatrix,
      translationMatrix(userAdvance / axis, 0),
    );
  };
  const arrayNumberAdvance = (arrayToken) => {
    const unit = unitAdvance();
    let total = 0;
    for (const token of arrayToken.items) {
      if (token.kind !== "num") continue;
      const value = Number.parseFloat(token.raw);
      if (Number.isFinite(value) && unit > 0) {
        total += (-value / 1000) * unit;
      }
    }
    return total;
  };

  // pdf.js puede agrupar varios Tj/TJ seguidos en un único elemento visible.
  // Los anchos exactos de cada operación (calculados por pdf.js con la métrica
  // real de la fuente) permiten avanzar por el flujo de contenido sin perder
  // el emparejamiento, y así borrar también esos fragmentos.
  let showWidths = null;
  if (Array.isArray(shows)) {
    let expected = 0;
    for (const operator of operators) {
      if (
        operator.op === "Tj" ||
        operator.op === "'" ||
        operator.op === '"'
      ) {
        expected += 1;
      } else if (operator.op === "TJ") {
        const array = operator.operands[operator.operands.length - 1];
        if (array?.kind === "arr") {
          expected += array.items.filter((token) => token.kind === "str")
            .length;
        }
      }
    }
    // Si el orden o el número de operaciones no coincide (por ejemplo, texto
    // dentro de XObjects) se descartan para no borrar el fragmento erróneo.
    if (expected > 0 && shows.length === expected) showWidths = shows;
  }
  let showIndex = 0;
  const nextShowWidth = () => {
    if (!showWidths) return null;
    const raw = showWidths[showIndex];
    showIndex += 1;
    if (!Number.isFinite(raw) || raw <= 0) return 0;
    return (raw / 1000) * unitAdvance();
  };

  // Devuelve el elemento de pdf.js cuyo intervalo de línea contiene el punto.
  const itemAt = (x, y) => {
    const height = effectiveHeight();
    let best = -1;
    let bestScore = Infinity;
    for (let index = 0; index < items.length; index += 1) {
      const item = items[index];
      if (!item || !item.str || !item.str.trim()) continue;
      if (!itemContainsPoint(item, x, y, height)) continue;
      const transform = item.transform;
      const axisLength = Math.hypot(transform[0], transform[1]) || 1;
      const along =
        ((x - transform[4]) * transform[0] +
          (y - transform[5]) * transform[1]) /
        axisLength;
      const width = Math.max(item.width || 0, 0);
      const score =
        Math.abs(along) <= 0.75
          ? Math.abs(along)
          : Math.abs(along - width);
      if (score <= bestScore) {
        best = index;
        bestScore = score;
      }
    }
    return best;
  };

  const dropSingle = () => {
    const [x, y] = currentOrigin();
    const index = itemAt(x, y);
    const width = nextShowWidth();
    if (index >= 0) {
      advanceShow(width ?? Math.max(items[index].width || 0, 0));
      if (deleted.has(index)) {
        removed.add(index);
        return true;
      }
      return false;
    }
    if (width) advanceShow(width);
    return false;
  };

  const rewriteArray = (operator, arrayToken) => {
    if (!arrayToken || arrayToken.kind !== "arr") return;
    const strings = arrayToken.items.filter((token) => token.kind === "str");
    if (strings.length === 0) return;
    const [originX, originY] = currentOrigin();
    const [axisX, axisY] = currentAxis();
    const unit = unitAdvance();
    const firstIndex = itemAt(originX, originY);

    // Consume el ancho exacto de cada fragmento mostrado por el TJ.
    const fragmentWidths = strings.map(() => nextShowWidth());
    const measuredTotal = fragmentWidths.every((value) => value != null)
      ? fragmentWidths.reduce((sum, value) => sum + value, 0)
      : null;

    if (firstIndex < 0) {
      const total = (measuredTotal ?? 0) + arrayNumberAdvance(arrayToken);
      if (total > 0) advanceShow(total);
      return;
    }

    const firstItem = items[firstIndex];
    const firstBytes = decodedStringLength(strings[0].raw);
    const firstLength = (firstItem.str || "").length;
    const splitFirst =
      strings.length > 1 &&
      firstLength > 0 &&
      (firstLength === firstBytes ||
        firstLength === Math.ceil(firstBytes / 2));

    if (!splitFirst) {
      // El TJ completo forma un único elemento visible de pdf.js.
      const totalAdvance =
        (measuredTotal ?? Math.max(firstItem.width || 0, 0)) +
        arrayNumberAdvance(arrayToken);
      advanceShow(totalAdvance);
      if (!deleted.has(firstIndex)) return;
      removed.add(firstIndex);
      const compensation = compensationNumber(totalAdvance, unit);
      operator.operands = [
        {
          kind: "arr",
          items: compensation ? [compensation] : [],
          raw: `[${compensation?.raw ?? ""}]`,
        },
      ];
      operator.raw = undefined;
      return;
    }

    const simpleBytes = firstLength === firstBytes;
    const used = new Set();
    let advance = 0;
    let changed = false;
    let unknown = false;
    let stringIndex = 0;
    const nextItems = [];
    for (const token of arrayToken.items) {
      if (token.kind === "num") {
        const number = Number.parseFloat(token.raw);
        if (Number.isFinite(number) && unit > 0) {
          advance += (-number / 1000) * unit;
        }
        nextItems.push(token);
        continue;
      }
      if (token.kind !== "str" || unknown) {
        nextItems.push(token);
        continue;
      }
      const measured = fragmentWidths[stringIndex];
      stringIndex += 1;
      const index = itemAt(
        originX + axisX * advance,
        originY + axisY * advance,
      );
      if (index < 0 || used.has(index)) {
        // Sin referencia fiable dejamos el resto intacto: es más seguro
        // conservar texto que borrar el fragmento equivocado.
        unknown = true;
        nextItems.push(token);
        continue;
      }
      used.add(index);
      const item = items[index];
      const fragmentAdvance = measured != null
        ? Math.max(measured, 0)
        : Math.max(item.width || 0, 0);
      if (deleted.has(index)) {
        const elementBytes = decodedStringLength(token.raw);
        const elementGlyphs = simpleBytes
          ? elementBytes
          : Math.ceil(elementBytes / 2);
        const itemGlyphs = (item.str || "").length;
        if (measured == null && itemGlyphs > elementGlyphs + 1) {
          // Sin el ancho exacto no se puede saber si este fragmento cubre una
          // parte de un elemento combinado; se conserva y queda la cobertura.
          unknown = true;
          nextItems.push(token);
          continue;
        }
        removed.add(index);
        changed = true;
        const compensation = compensationNumber(fragmentAdvance, unit);
        if (compensation) nextItems.push(compensation);
      } else {
        nextItems.push(token);
      }
      advance += fragmentAdvance;
    }
    if (!unknown) advanceShow(advance);
    if (!changed) return;
    operator.operands = [
      {
        kind: "arr",
        items: nextItems,
        raw: `[${nextItems.map((token) => token.raw).join(" ")}]`,
      },
    ];
    operator.raw = undefined;
  };

  for (const operator of operators) {
    const operands = operator.operands;
    switch (operator.op) {
      case "q":
        stack.push(ctm.slice());
        break;
      case "Q":
        if (stack.length > 0) ctm = stack.pop();
        break;
      case "cm": {
        if (operands.length >= 6) {
          ctm = multiplyMatrix(ctm, operandsToNumbers(operands, 6));
        }
        break;
      }
      case "BT":
        textMatrix = IDENTITY_MATRIX.slice();
        lineMatrix = IDENTITY_MATRIX.slice();
        break;
      case "Tm": {
        if (operands.length >= 6) {
          textMatrix = operandsToNumbers(operands, 6);
          lineMatrix = textMatrix.slice();
        }
        break;
      }
      case "Td":
      case "TD": {
        const [tx, ty] = operandsToNumbers(operands, 2);
        if (operator.op === "TD") leading = -ty;
        lineMatrix = multiplyMatrix(translationMatrix(tx, ty), lineMatrix);
        textMatrix = lineMatrix.slice();
        break;
      }
      case "T*": {
        lineMatrix = multiplyMatrix(
          translationMatrix(0, -leading),
          lineMatrix,
        );
        textMatrix = lineMatrix.slice();
        break;
      }
      case "TL":
        leading = operandsToNumbers(operands, 1)[0];
        break;
      case "Tf":
        fontSize = operandsToNumbers(operands, 1)[0];
        break;
      case "Tz":
        horizontalScale = operandsToNumbers(operands, 1)[0] / 100;
        break;
      case "Ts":
        textRise = operandsToNumbers(operands, 1)[0];
        break;
      case "Tj": {
        if (dropSingle()) operator.drop = true;
        break;
      }
      case "TJ":
        rewriteArray(operator, operands[operands.length - 1]);
        break;
      case "'": {
        lineMatrix = multiplyMatrix(
          translationMatrix(0, -leading),
          lineMatrix,
        );
        textMatrix = lineMatrix.slice();
        if (dropSingle()) {
          operator.op = "T*";
          operator.operands = [];
          operator.raw = undefined;
        }
        break;
      }
      case '"': {
        const [wordSpacing, charSpacing] = operandsToNumbers(operands, 3);
        lineMatrix = multiplyMatrix(
          translationMatrix(0, -leading),
          lineMatrix,
        );
        textMatrix = lineMatrix.slice();
        if (dropSingle()) {
          operator.op = "INLINE";
          operator.operands = [];
          operator.raw = `${num(wordSpacing)} Tw\n${num(
            charSpacing,
          )} Tc\nT*`;
        }
        break;
      }
      default:
        break;
    }
  }
  return removed;
}

function pageContentBytes(out, page) {
  const resolve = (value) =>
    value instanceof PDFRef ? out.context.lookup(value) : value;
  const contents = resolve(page.node.Contents());
  if (!contents) return null;
  const chunks = [];
  const pushStream = (raw) => {
    const stream = resolve(raw);
    if (!stream) return false;
    const dict = stream.dict;
    let contentsBytes = null;
    if (stream.contents instanceof Uint8Array) {
      contentsBytes = stream.contents;
    } else if (typeof stream.getContents === "function") {
      try {
        contentsBytes = stream.getContents();
      } catch {
        return false;
      }
    }
    if (!contentsBytes) return false;
    try {
      chunks.push(
        decodePDFRawStream({ dict, contents: contentsBytes }).decode(),
      );
    } catch {
      // Sin descifrar el filtro no se puede reescribir con seguridad.
      return false;
    }
    return true;
  };

  let ok = true;
  if (contents instanceof PDFArray) {
    for (const entry of contents.asArray()) {
      ok = pushStream(entry) && ok;
    }
  } else {
    ok = pushStream(contents);
  }
  if (!ok) return null;
  if (chunks.length === 0) return null;
  const total = chunks.reduce((sum, chunk) => sum + chunk.length + 1, 0);
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.length;
    merged[offset] = 10;
    offset += 1;
  }
  return merged;
}

function stripCoveredText(out, page, items, deleted, shows) {
  if (!deleted?.size || !items?.length) return new Set();
  const bytes = pageContentBytes(out, page);
  if (!bytes) return new Set();
  let operators = [];
  try {
    operators = parseContentOperators(bytes);
  } catch (error) {
    console.warn("No se pudo analizar el contenido de la página:", error);
    return new Set();
  }
  const removed = stripTextOperators(operators, items, deleted, shows);
  if (removed.size === 0) return removed;
  const text = serializeContentOperators(operators);
  if (!text.trim()) return new Set();
  const stream = out.context.stream(bytesFromLatin1(text));
  page.node.set(PDFName.of("Contents"), out.context.register(stream));
  return removed;
}

function coveredItemIndexes(entry, annotations) {
  const result = new Set();
  if (entry.blank) return result;
  const prefix = `${entry.sourceId}:${entry.srcIndex}:`;
  for (const ann of annotations) {
    if (!ann.coverKey || !ann.coverKey.startsWith(prefix)) continue;
    const index = Number(ann.coverKey.slice(prefix.length));
    if (Number.isInteger(index) && index >= 0) result.add(index);
  }
  return result;
}

/* ------------------------------------------------------------------ */
/* exportación                                                         */
/* ------------------------------------------------------------------ */

export async function exportPdf({
  mode = "flatten",
  quality = 2,
  includeForms = true,
} = {}) {
  const out = await PDFDocument.create();
  const fonts = await embedFonts(out);
  const imageCache = new Map();
  const loaded = new Map();
  const rasterSources = new Set();

  for (const source of state.sources) {
    try {
      loaded.set(source.id, await PDFDocument.load(source.bytes));
    } catch {
      rasterSources.add(source.id);
    }
  }

  let helv = null;
  if (mode === "annotations") {
    helv = await setupAcroForm(out);
  }

  for (const entry of state.pages) {
    const pageAnnotations = annotationsForPage(entry.id);
    const deletedText = coveredItemIndexes(entry, pageAnnotations);
    const { page, stripped } = await addPageForEntry(out, entry, {
      loaded,
      rasterSources,
      quality,
      includeForms,
      deletedText,
    });
    const strippedKeys = new Set(
      [...stripped].map(
        (index) => `${entry.sourceId}:${entry.srcIndex}:${index}`,
      ),
    );

    if (mode === "annotations") {
      for (const ann of pageAnnotations) {
        if (ann.type === "image") {
          const image = await embedImage(out, ann, imageCache);
          imageCache.set(ann.dataUrl, image);
        }
        addNativeAnnotation(
          out,
          page,
          ann,
          fonts,
          imageCache,
          helv,
          strippedKeys,
        );
      }
    } else {
      for (const ann of pageAnnotations) {
        if (ann.type === "text") {
          drawTextAnnotation(page, ann, fonts, strippedKeys);
        } else if (ann.type === "highlight") {
          page.drawRectangle({
            x: ann.x,
            y: ann.y,
            width: ann.w,
            height: ann.h,
            color: color(ann.color),
            opacity: ann.opacity,
            blendMode: BlendMode.Multiply,
          });
        } else if (ann.type === "whiteout") {
          page.drawRectangle({
            x: ann.x,
            y: ann.y,
            width: ann.w,
            height: ann.h,
            color: rgb(1, 1, 1),
          });
        } else if (ann.type === "rect") {
          page.drawRectangle({
            x: ann.x,
            y: ann.y,
            width: ann.w,
            height: ann.h,
            borderColor: color(ann.color),
            borderWidth: ann.lineWidth,
            borderOpacity: 1,
          });
        } else if (ann.type === "ink") {
          const points = ann.points ?? [];
          for (let index = 1; index < points.length; index += 1) {
            page.drawLine({
              start: { x: points[index - 1][0], y: points[index - 1][1] },
              end: { x: points[index][0], y: points[index][1] },
              thickness: ann.lineWidth,
              color: color(ann.color),
              lineCap: LineCapStyle.Round,
            });
          }
        } else if (ann.type === "image") {
          const image = await embedImage(out, ann, imageCache);
          page.drawImage(image, {
            x: ann.x,
            y: ann.y,
            width: ann.w,
            height: ann.h,
          });
        }
      }
    }
    const ocrItems = getOcrItems(entry);
    if (ocrItems?.length) {
      drawSearchableOcrText(page, ocrItems, deletedText, fonts);
    }

    if (includeForms && !entry.blank) {
      await drawFormValues(page, entry, fonts, includeForms);
    }
  }

  if (includeForms) {
    if (mode === "annotations") {
      clearAcroFields(out);
    } else {
      out.catalog.delete(PDFName.of("AcroForm"));
    }
  } else {
    restoreAcroForm(out);
  }

  const meta = state.meta;
  if (meta.title) out.setTitle(meta.title);
  if (meta.author) out.setAuthor(meta.author);
  if (meta.subject) out.setSubject(meta.subject);
  if (meta.keywords) {
    out.setKeywords(
      meta.keywords
        .split(",")
        .map((keyword) => keyword.trim())
        .filter(Boolean),
    );
  }
  out.setCreator("EditPDFcore v1");
  out.setProducer("EditPDFcore v1");
  out.setModificationDate(new Date());

  return out.save({ useObjectStreams: true });
}

export function downloadBytes(bytes, fileName) {
  const blob = new Blob([bytes], { type: "application/pdf" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}
