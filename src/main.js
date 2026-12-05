// EditPDFcore v1 — lógica de interfaz e interacción

import {
  state,
  uid,
  clamp,
  boxFromPoints,
  boundsOfPoints,
  selectedAnnotation,
  currentPage,
  pageById,
  setDirty,
  TYPE_LABELS,
} from "./state.js";
import {
  initPdfjs,
  loadSource,
  addSourcePages,
  addBlankPage,
  duplicatePage,
  renderAll,
  renderThumbnails,
  renderAnnotations,
  resetRenderCaches,
  pageViews,
  viewportFor,
  updateAnnElement,
  selectAnnotation,
  updateCurrentPage,
  refreshToolClasses,
  scrollToPage,
  getFormFields,
  renderTextLayer,
  runOcrForDocument,
  sampleTextColor,
  sampleTextRuns,
  cssFontFamily,
} from "./render.js";
import { exportPdf, downloadBytes } from "./export.js";
import {
  pushHistory,
  discardHistoryIfUnchanged,
  undo,
  redo,
  resetHistory,
  canUndo,
  canRedo,
  onHistoryChange,
} from "./history.js";

const $ = (id) => document.getElementById(id);
const pagesEl = $("pages");
const area = $("canvasArea");

let action = null;
let pendingImagePoint = null;
let pendingSignature = null;
// Evita que el mismo clic que cierra la edición de un texto cree otro texto.
let committedOnPointerDown = false;
let passwordResolver = null;
let formInfoTimer = null;

const lastExport = { mode: "flatten", quality: 2, includeForms: true };

/* ------------------------------------------------------------------ */
/* utilidades de UI                                                    */
/* ------------------------------------------------------------------ */

function toast(message, kind = "") {
  const holder = $("toasts");
  const el = document.createElement("div");
  el.className = `toast ${kind}`;
  el.textContent = message;
  holder.append(el);
  setTimeout(() => el.remove(), 4200);
}

function busy(text) {
  $("busyText").textContent = text;
  $("busy").hidden = false;
}

function idle() {
  $("busy").hidden = true;
}

function statusHint(text) {
  $("statusHint").textContent = text;
}

function updateStatus() {
  $("statusPage").textContent =
    state.pages.length === 0
      ? "— / —"
      : `${state.current + 1} / ${state.pages.length}`;
  $("statusObjects").textContent = `${state.annotations.length} objetos`;
  $("pageCount").textContent = String(state.pages.length);
  $("fileName").textContent = state.pages.length
    ? state.fileName
    : "Sin documento";
  refreshHistoryButtons();
}

function refreshHistoryButtons() {
  $("btnUndo").disabled = !canUndo();
  $("btnRedo").disabled = !canRedo();
}

/* ------------------------------------------------------------------ */
/* modales, proyecto y formularios                                     */
/* ------------------------------------------------------------------ */

function askPassword(fileName, retry) {
  return new Promise((resolve) => {
    passwordResolver = resolve;
    $("passwordTitle").textContent = retry
      ? "Contraseña incorrecta"
      : "PDF protegido";
    $("passwordText").textContent = `«${fileName}» está protegido. Introduce la contraseña para abrirlo.`;
    $("passwordError").hidden = !retry;
    $("passwordInput").value = "";
    $("passwordModal").hidden = false;
    setTimeout(() => $("passwordInput").focus(), 40);
  });
}

function finishPassword(value) {
  const resolve = passwordResolver;
  passwordResolver = null;
  $("passwordModal").hidden = true;
  $("passwordError").hidden = true;
  resolve?.(value);
}

function submitPassword() {
  const value = $("passwordInput").value;
  if (!value) {
    $("passwordError").textContent = "Escribe la contraseña.";
    $("passwordError").hidden = false;
    return;
  }
  finishPassword(value);
}

function openExportDialog() {
  if (state.pages.length === 0) {
    toast("Abre un PDF antes de exportar.", "err");
    return;
  }
  document
    .querySelectorAll('input[name="exportMode"]')
    .forEach((input) => {
      input.checked = input.value === lastExport.mode;
    });
  $("exportForms").checked = lastExport.includeForms;
  $("exportQuality").value = String(lastExport.quality);
  $("exportQualityText").textContent = `${lastExport.quality}×`;
  $("exportModal").hidden = false;
}

function closeExportDialog() {
  $("exportModal").hidden = true;
}

function syncMetaInputs() {
  $("metaTitle").value = state.meta.title ?? "";
  $("metaAuthor").value = state.meta.author ?? "";
  $("metaSubject").value = state.meta.subject ?? "";
  $("metaKeywords").value = state.meta.keywords ?? "";
}

async function updateFormInfo() {
  const fieldKeys = new Set();
  const filledKeys = new Set();
  for (const entry of state.pages) {
    let fields = [];
    try {
      fields = await getFormFields(entry);
    } catch {
      fields = [];
    }
    for (const field of fields) {
      fieldKeys.add(field.key);
      const value = state.formValues[field.key];
      const signed = state.annotations.some(
        (ann) => ann.type === "image" && ann.fieldKey === field.key,
      );
      if (signed || (value !== undefined && value !== "" && value !== false)) {
        filledKeys.add(field.key);
      }
    }
  }
  const count = fieldKeys.size;
  const filled = filledKeys.size;
  $("formEmpty").hidden = count > 0;
  $("formInfo").hidden = count === 0;
  $("formCount").textContent = `${count} campo${count === 1 ? "" : "s"}`;
  $("formFilled").textContent = filled
    ? `${filled} rellenado${filled === 1 ? "" : "s"}`
    : "";
}

function scheduleFormInfo() {
  clearTimeout(formInfoTimer);
  formInfoTimer = setTimeout(updateFormInfo, 250);
}

function bytesToBase64(bytes) {
  let binary = "";
  const chunk = 0x8000;
  for (let index = 0; index < bytes.length; index += chunk) {
    binary += String.fromCharCode(...bytes.subarray(index, index + chunk));
  }
  return btoa(binary);
}

function base64ToBytes(base64) {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

async function saveProject() {
  commitActiveText();
  if (state.pages.length === 0) {
    toast("No hay ninguna página que guardar.", "err");
    return;
  }
  busy("Guardando proyecto…");
  try {
    const payload = {
      format: "editpdfcore-project",
      version: 2,
      app: "EditPDFcore v1",
      savedAt: new Date().toISOString(),
      fileName: state.fileName,
      meta: state.meta,
      current: state.current,
      pages: state.pages,
      annotations: state.annotations,
      formValues: state.formValues,
      sources: state.sources.map((source) => ({
        id: source.id,
        name: source.name,
        encrypted: Boolean(source.encrypted),
        bytes: bytesToBase64(source.bytes),
      })),
    };
    const blob = new Blob([JSON.stringify(payload)], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `${state.fileName.replace(/\.pdf$/i, "") || "documento"}.epdfcore`;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    setDirty(false);
    toast("Proyecto guardado. Podrás seguir editándolo después.", "ok");
  } catch (error) {
    console.error(error);
    toast(`No se pudo guardar el proyecto: ${error.message ?? error}`, "err");
  } finally {
    idle();
  }
}

async function openProject(file) {
  if (!file) return;
  busy("Abriendo proyecto…");
  try {
    const data = JSON.parse(await file.text());
    if (data.format !== "editpdfcore-project") {
      throw new Error("El archivo no es un proyecto de EditPDFcore.");
    }
    resetDocument();
    for (const sourceData of data.sources ?? []) {
      const bytes = base64ToBytes(sourceData.bytes);
      const source = await loadSourceInteractive(
        bytes,
        sourceData.name ?? "documento.pdf",
        sourceData.id,
      );
      if (sourceData.encrypted) source.encrypted = true;
    }
    state.pages = data.pages ?? [];
    state.annotations = data.annotations ?? [];
    state.formValues = data.formValues ?? {};
    state.meta = data.meta ?? { title: "", author: "", subject: "", keywords: "" };
    state.current = Math.min(
      data.current ?? 0,
      Math.max(state.pages.length - 1, 0),
    );
    state.fileName = data.fileName ?? "documento.pdf";
    state.dirty = false;
    setDirty(false);
    resetHistory();
    syncMetaInputs();
    await renderAll();
    await renderThumbnails();
    updateStatus();
    await updateFormInfo();
    toast("Proyecto abierto. Puedes seguir editando.", "ok");
    void startOcr();
  } catch (error) {
    console.error(error);
    toast(`No se pudo abrir el proyecto: ${error.message ?? error}`, "err");
  } finally {
    idle();
  }
}

function setTool(tool) {
  commitActiveText();
  state.tool = tool;
  document
    .querySelectorAll(".tool")
    .forEach((button) =>
      button.classList.toggle("active", button.dataset.tool === tool),
    );
  refreshToolClasses();
  const hints = {
    select: "Arrastra para mover. Usa las esquinas para redimensionar. Doble clic en un texto para editarlo.",
    edittext: "Haz clic sobre un texto del PDF para editarlo in situ. Arrastra el tirador de la esquina para redimensionarlo.",
    text: "Haz clic en la página para escribir. La caja crece automáticamente al escribir.",
    highlight: "Arrastra sobre la zona a resaltar.",
    rect: "Arrastra para dibujar un rectángulo.",
    whiteout: "Arrastra para tapar una zona con blanco.",
    ink: "Dibuja con el ratón o el dedo.",
    image: "Haz clic para colocar una imagen o firma.",
    form: "Rellena los campos del formulario. Los valores se guardan al exportar.",
  };
  statusHint(hints[tool] ?? "");
}

/* ------------------------------------------------------------------ */
/* documento                                                           */
/* ------------------------------------------------------------------ */

function resetDocument() {
  const destroyTask = (task) => {
    try {
      const result = task?.destroy?.();
      if (result && typeof result.catch === "function") {
        result.catch(() => {});
      }
    } catch {
      // El documento ya estaba liberado.
    }
  };
  for (const source of state.sources) {
    destroyTask(source.advanceTask);
    destroyTask(source.textTask);
    destroyTask(source.task);
  }
  state.sources = [];
  resetRenderCaches();
  ocrRunId += 1;
  state.pages = [];
  state.annotations = [];
  state.current = 0;
  state.selectedId = null;
  state.dirty = false;
  state.meta = { title: "", author: "", subject: "", keywords: "" };
  state.formValues = {};
  setDirty(false);
  resetHistory();
  $("metaTitle").value = "";
  $("metaAuthor").value = "";
  $("metaSubject").value = "";
  $("metaKeywords").value = "";
}

async function loadSourceInteractive(bytes, name, id = null) {
  try {
    return await loadSource(bytes, name, { id });
  } catch (error) {
    if (error?.name !== "PasswordException") throw error;
    let wrong = error.code === 2;
    for (;;) {
      const password = await askPassword(name, wrong);
      if (password === null) throw new Error("Apertura cancelada.");
      try {
        return await loadSource(bytes, name, { password, id });
      } catch (retryError) {
        if (retryError?.name !== "PasswordException") throw retryError;
        wrong = true;
      }
    }
  }
}

let ocrRunId = 0;

/**
 * Reconoce el texto de las páginas escaneadas en segundo plano. No bloquea la
 * apertura: la interfaz queda lista y cada página va apareciendo en la capa de
 * texto a medida que termina su OCR.
 */
async function startOcr() {
  if (state.pages.length === 0) return;
  const run = ++ocrRunId;
  try {
    const result = await runOcrForDocument({
      isCurrent: () => run === ocrRunId,
      onProgress: ({ phase, page, total, message }) => {
        if (phase === "page") {
          statusHint(`OCR: página ${page} de ${total}…`);
        } else if (phase === "render") {
          statusHint(`OCR: preparando página ${page} de ${total}…`);
        } else if (phase === "recognize" && message?.status) {
          const percent = Math.round((message.progress ?? 0) * 100);
          statusHint(`OCR: ${message.status} ${percent}%`);
        }
      },
      onPage: (entry) => {
        if (state.tool !== "edittext") return;
        const view = pageViews.get(entry.id);
        if (view) renderTextLayer(view);
      },
    });
    if (run !== ocrRunId) return;
    statusHint("");
    if (result.recognized > 0) {
      toast(
        `OCR aplicado en ${result.recognized} página(s) escaneada(s).`,
        "ok",
      );
    }
  } catch (error) {
    if (run === ocrRunId) statusHint("");
    console.warn("OCR no disponible:", error);
  }
}

async function openFile(file) {
  if (!file) return;
  if (!/\.pdf$/i.test(file.name) && file.type !== "application/pdf") {
    toast("El archivo debe ser un PDF.", "err");
    return;
  }
  busy("Abriendo PDF…");
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    resetDocument();
    const source = await loadSourceInteractive(bytes, file.name);
    await addSourcePages(source);
    state.fileName = file.name;
    await renderAll();
    await renderThumbnails();
    updateStatus();
    updateFormInfo();
    toast(`«${file.name}» abierto (${state.pages.length} páginas).`, "ok");
    void startOcr();
  } catch (error) {
    console.error(error);
    toast(`No se pudo abrir el PDF: ${error.message ?? error}`, "err");
  } finally {
    idle();
  }
}

async function mergeFile(file) {
  if (!file) return;
  busy("Añadiendo páginas…");
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const source = await loadSourceInteractive(bytes, file.name);
    pushHistory();
    await addSourcePages(source);
    setDirty(true);
    await renderAll({ keepScroll: true });
    await renderThumbnails();
    updateStatus();
    updateFormInfo();
    toast(`Se añadieron ${source.pageCount} páginas de «${file.name}».`, "ok");
    void startOcr();
  } catch (error) {
    console.error(error);
    toast(`No se pudo unir el PDF: ${error.message ?? error}`, "err");
  } finally {
    idle();
  }
}

async function saveFile(options = lastExport) {
  commitActiveText();
  if (state.pages.length === 0) {
    toast("No hay ninguna página que guardar.", "err");
    return;
  }
  const mode = options.mode ?? lastExport.mode;
  const quality = Number(options.quality ?? lastExport.quality);
  const includeForms = options.includeForms ?? lastExport.includeForms;
  Object.assign(lastExport, { mode, quality, includeForms });
  busy(
    mode === "annotations"
      ? "Generando PDF con anotaciones editables…"
      : "Generando el PDF final…",
  );
  try {
    const bytes = await exportPdf({ mode, quality, includeForms });
    const base = state.fileName.replace(/\.pdf$/i, "") || "documento";
    downloadBytes(bytes, `${base}-editpdfcore.pdf`);
    state.dirty = false;
    setDirty(false);
    toast(
      mode === "annotations"
        ? "PDF exportado con anotaciones editables."
        : "PDF exportado correctamente.",
      "ok",
    );
  } catch (error) {
    console.error(error);
    toast(`No se pudo generar el PDF: ${error.message ?? error}`, "err");
  } finally {
    idle();
  }
}

/* ------------------------------------------------------------------ */
/* anotaciones                                                         */
/* ------------------------------------------------------------------ */

function addAnnotation(ann) {
  pushHistory();
  state.annotations.push(ann);
  renderAnnotations(ann.pageId);
  selectAnnotation(ann.id);
  updateInspector();
  setDirty(true);
  updateStatus();
}

function removeAnnotation(id, { record = true } = {}) {
  const ann = state.annotations.find((item) => item.id === id);
  if (!ann) return;
  if (record) pushHistory();
  state.annotations = state.annotations.filter((item) => item.id !== id);
  state.selectedId = null;
  selectAnnotation(null);
  renderAnnotations(ann.pageId);
  updateInspector();
  setDirty(true);
  updateStatus();
}

function startTextAt(view, px, py) {
  const size = state.style.size;
  const height = Math.max(26, size * 1.25 + 4);
  const page = pageById(view.entry.id);
  const width = Math.min(230, page ? Math.max(60, page.width - 12) : 230);
  const x = page ? clamp(px, 6, Math.max(6, page.width - width - 6)) : px;
  const y = page
    ? clamp(py - height, 0, Math.max(0, page.height - height))
    : py - height;
  const ann = {
    id: uid("a"),
    pageId: view.entry.id,
    type: "text",
    x,
    y,
    w: width,
    h: height,
    text: "",
    size,
    color: state.style.color,
    bold: state.style.bold,
  };
  addAnnotation(ann);
  const inner = document.querySelector(
    `[data-ann-id="${ann.id}"] .ann-text-inner`,
  );
  if (inner) {
    inner.setAttribute("contenteditable", "true");
    inner.textContent = "";
    inner.focus();
    const range = document.createRange();
    range.selectNodeContents(inner);
    range.collapse(false);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    statusHint("Escribe el texto y pulsa fuera para confirmar.");
  }
}

function estimateTextWidth(text, size, family) {
  const canvas = document.createElement("canvas");
  const context = canvas.getContext("2d");
  context.font = `${size}px ${cssFontFamily(family)}`;
  return context.measureText(text || " ").width;
}

function textEdgeNode(node, fromEnd) {
  const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
  let found = null;
  let current = walker.nextNode();
  if (!fromEnd) {
    while (current && !current.nodeValue) current = walker.nextNode();
    return current;
  }
  while (current) {
    if (current.nodeValue) found = current;
    current = walker.nextNode();
  }
  return found;
}

/**
 * Coloca el cursor en el punto donde se hizo clic. Es lo que permite editar
 * una palabra de la línea conservando el color y la fuente del resto de
 * fragmentos: al escribir solo cambia el tramo donde está el cursor.
 */
function placeCaretAtPoint(inner, x, y) {
  if (!inner || !Number.isFinite(x) || !Number.isFinite(y)) return;
  let range = null;
  try {
    if (document.caretRangeFromPoint) {
      range = document.caretRangeFromPoint(x, y);
    } else if (document.caretPositionFromPoint) {
      const position = document.caretPositionFromPoint(x, y);
      if (position?.offsetNode) {
        range = document.createRange();
        range.setStart(position.offsetNode, position.offset);
      }
    }
  } catch {
    range = null;
  }
  if (!range || !inner.contains(range.startContainer)) return;
  if (range.startContainer === inner) {
    // El clic cayó en el hueco de la caja: se usa el extremo del texto.
    const atEnd = range.startOffset > 0;
    const runs = inner.querySelectorAll(".ann-text-run");
    const run = atEnd ? runs[runs.length - 1] : runs[0];
    const node = run ? textEdgeNode(run, atEnd) : null;
    if (!node) return;
    const next = document.createRange();
    next.setStart(node, atEnd ? node.nodeValue.length : 0);
    range = next;
  }
  range.collapse(true);
  const selection = window.getSelection();
  selection.removeAllRanges();
  selection.addRange(range);
}

function startExistingTextEdit(view, span, event) {
  const key = span.dataset.textKey;
  // Si se estaba editando otra línea, ciérrala antes de crear la nueva caja;
  // así el re-render de una edición sin cambios no se lleva por delante la
  // edición que se acaba de abrir.
  const active = document.activeElement;
  if (
    active instanceof HTMLElement &&
    active.isContentEditable &&
    active.classList.contains("ann-text-inner")
  ) {
    const activeAnn = state.annotations.find(
      (item) => item.id === active.closest(".ann")?.dataset.annId,
    );
    if (activeAnn?.coverKey !== key) commitActiveText();
  }
  const existing = state.annotations.find((ann) => ann.coverKey === key);
  if (existing) {
    selectAnnotation(existing.id);
    updateInspector();
    editText(existing);
    placeCaretAtPoint(
      document.querySelector(
        `[data-ann-id="${existing.id}"] .ann-text-inner`,
      ),
      event?.clientX,
      event?.clientY,
    );
    return;
  }
  const bbox = String(span.dataset.bbox || "")
    .split(",")
    .map(Number);
  if (bbox.length !== 4 || bbox.some((value) => !Number.isFinite(value))) return;
  const size = Number(span.dataset.size) || 12;
  const text = span.dataset.original ?? "";
  const [baselineX, baselineY] = String(span.dataset.baseline || "")
    .split(",")
    .map(Number);
  const width =
    Math.max(
      bbox[2] - bbox[0],
      estimateTextWidth(text, size, span.dataset.font),
      size * 2,
    ) + 12;
  const height = Math.max(bbox[3] - bbox[1] + 8, size * 1.3);
  // Coloca la caja de forma que la línea base del texto coincida con la del
  // fragmento original. Así el texto editado no sube ni baja de su renglón.
  const x = (Number.isFinite(baselineX) ? baselineX : bbox[0]) - 4;
  const y =
    (Number.isFinite(baselineY) ? baselineY : bbox[1]) -
    height +
    2 +
    size * 0.82;
  const ann = {
    id: uid("a"),
    pageId: view.entry.id,
    type: "text",
    x,
    y,
    w: width,
    h: height,
    text,
    originalText: text,
    cover: true,
    coverKey: key,
    size,
    fontFamily: span.dataset.font || "",
    color: sampleTextColor(view, bbox) ?? "#111827",
    bold: false,
  };
  // Conserva el color real de cada tramo del fragmento original (pdf.js puede
  // devolver en un solo elemento texto con varios colores).
  const item =
    span._textItem ?? {
      str: text,
      fontFamily: span.dataset.font || "",
      height: size,
    };
  const geo =
    span._textGeometry ?? {
      bbox,
      size,
      angle: 0,
      width: Math.max(bbox[2] - bbox[0], 1) * (state.zoom || 1),
      fontHeight: size * (state.zoom || 1),
    };
  let runs = sampleTextRuns(view, item, geo);
  if (!Array.isArray(runs) || runs.length === 0) {
    runs = [
      {
        text,
        color: ann.color,
        fontFamily: ann.fontFamily,
        size,
      },
    ];
  }
  ann.runs = runs.map((run) => ({
    text: run.text,
    color: run.color ?? ann.color,
    fontFamily: run.fontFamily ?? ann.fontFamily,
    size: Number(run.size) || size,
    bold: Boolean(run.bold),
  }));
  ann.text = ann.runs.map((run) => run.text).join("");
  const firstInk = ann.runs.find((run) => run.text.trim());
  if (firstInk) ann.color = firstInk.color;
  addAnnotation(ann);
  editText(ann, { record: false });
  placeCaretAtPoint(
    document.querySelector(`[data-ann-id="${ann.id}"] .ann-text-inner`),
    event?.clientX,
    event?.clientY,
  );
}

function editText(ann, { record = true } = {}) {
  const el = document.querySelector(`[data-ann-id="${ann.id}"]`);
  const inner = el?.querySelector(".ann-text-inner");
  if (!inner) return;
  if (record) pushHistory();
  inner.setAttribute("contenteditable", "true");
  inner.focus();
  const range = document.createRange();
  range.selectNodeContents(inner);
  const selection = window.getSelection();
  selection.removeAllRanges();
  selection.addRange(range);
}

function sameRunStyle(a, b) {
  return (
    a.color === b.color &&
    a.fontFamily === b.fontFamily &&
    Math.abs(a.size - b.size) < 0.01 &&
    Boolean(a.bold) === Boolean(b.bold)
  );
}

/**
 * Convierte el contenido editable (con un span por tramo de color) en una
 * lista de tramos con su estilo. Los textos escritos dentro de un tramo
 * heredan su color, fuente y tamaño; los saltos de línea se conservan.
 */
function serializeTextRuns(inner, ann) {
  const base = {
    color: ann.color ?? "#111827",
    fontFamily: ann.fontFamily ?? "",
    size: ann.size,
    bold: Boolean(ann.bold),
  };
  const runs = [];
  const add = (text, style) => {
    const value = String(text ?? "")
      .replace(/\u00a0/g, " ")
      .replace(/\u200b/gi, "");
    if (!value) return;
    const last = runs[runs.length - 1];
    if (last && sameRunStyle(last, style)) {
      last.text += value;
    } else {
      runs.push({ ...style, text: value });
    }
  };
  const walk = (node, style) => {
    if (node.nodeType === Node.TEXT_NODE) {
      add(node.nodeValue, style);
      return;
    }
    if (!(node instanceof HTMLElement)) return;
    if (node.tagName === "BR") {
      add("\n", style);
      return;
    }
    const isRun = node.classList?.contains("ann-text-run");
    const next = isRun
      ? {
          color: node.dataset.runColor || style.color,
          fontFamily: node.dataset.runFont ?? style.fontFamily,
          size: Number(node.dataset.runSize) || style.size,
          bold: node.dataset.runBold === "1",
        }
      : style;
    const block = node !== inner && /^(DIV|P)$/.test(node.tagName);
    if (block) {
      const before = runs.length;
      // El salto pertenece visualmente a la línea anterior: se añade a su
      // tramo para no crear un tramo de color espurio.
      if (before && !runs[before - 1].text.endsWith("\n")) {
        runs[before - 1].text += "\n";
      }
      for (const child of node.childNodes) walk(child, next);
      if (runs.length === before) {
        const last = runs[runs.length - 1];
        if (last) last.text += "\n";
        else runs.push({ ...next, text: "\n" });
      }
      return;
    }
    for (const child of node.childNodes) walk(child, next);
  };
  for (const child of inner.childNodes) walk(child, base);
  if (runs.length && runs[runs.length - 1].text.endsWith("\n")) {
    runs[runs.length - 1].text = runs[runs.length - 1].text.replace(/\n+$/, "");
  }
  return runs.filter((run) => run.text.length);
}

function finishText(inner, { keepUnchanged = false } = {}) {
  if (!inner.isContentEditable) return;
  const el = inner.closest(".ann");
  const ann = state.annotations.find((item) => item.id === el?.dataset.annId);
  inner.removeAttribute("contenteditable");
  if (!ann) return;
  const hadRuns =
    Array.isArray(ann.runs) || Boolean(inner.querySelector(".ann-text-run"));
  if (hadRuns) {
    const runs = serializeTextRuns(inner, ann);
    ann.runs = runs.length ? runs : null;
    ann.text = runs.map((run) => run.text).join("");
  } else {
    ann.text = inner.innerText
      .replace(/\u00a0/g, " ")
      .replace(/\u200b/gi, "");
  }
  if (!ann.text.trim()) {
    removeAnnotation(ann.id, { record: false });
    discardHistoryIfUnchanged();
    return;
  }
  if (!keepUnchanged && ann.coverKey && ann.text === ann.originalText) {
    removeAnnotation(ann.id, { record: false });
    discardHistoryIfUnchanged();
    return;
  }
  fitTextBox(ann);
  setDirty(true);
  updateInspector();
  updateStatus();
  discardHistoryIfUnchanged();
}

/** Confirma el texto que se esté editando, si lo hay. */
function commitActiveText({ keepUnchanged = false } = {}) {
  const active = document.activeElement;
  if (
    active instanceof HTMLElement &&
    active.isContentEditable &&
    active.classList.contains("ann-text-inner")
  ) {
    finishText(active, { keepUnchanged });
  }
}

/**
 * Convierte un texto con tramos de color en un texto uniforme. Se usa cuando
 * el usuario cambia el color, el tamaño o la negrita desde el inspector: el
 * cambio se aplica a toda la caja y se reconstruye su contenido.
 */
function flattenTextRuns(ann, { rerender = true } = {}) {
  if (!ann?.runs?.length) return false;
  commitActiveText({ keepUnchanged: true });
  ann.text = ann.text || ann.runs.map((run) => run.text).join("");
  ann.runs = null;
  if (rerender) {
    const view = pageViews.get(ann.pageId);
    if (view) renderAnnotations(ann.pageId);
  }
  return true;
}

/**
 * Ajusta el ancho y el alto de un texto para que su contenido quepa, sin
 * encoger nunca por debajo del tamaño que ya tenía: en los textos que tapan
 * una línea original, reducir la caja dejaría ver el texto antiguo.
 */
function fitTextBox(ann) {
  if (ann.type !== "text") return;
  const el = document.querySelector(`[data-ann-id="${ann.id}"]`);
  const inner = el?.querySelector(".ann-text-inner");
  const page = pageById(ann.pageId);
  const zoom = state.zoom || 1;

  // Ancho natural del texto en unidades PDF (el tamaño de fuente ya está en
  // unidades PDF, así que la medida del canvas es directamente comparable).
  // Con varios tramos cada uno puede tener su propia fuente y tamaño.
  const sourceRuns =
    Array.isArray(ann.runs) && ann.runs.length
      ? ann.runs
      : [
          {
            text: ann.text,
            fontFamily: ann.fontFamily,
            size: ann.size,
            bold: Boolean(ann.bold),
          },
        ];
  const lineRuns = [[]];
  for (const run of sourceRuns) {
    const parts = String(run.text ?? "").split("\n");
    parts.forEach((part, index) => {
      if (index > 0) lineRuns.push([]);
      if (part) lineRuns[lineRuns.length - 1].push({ text: part, run });
    });
  }
  const context = document.createElement("canvas").getContext("2d");
  let natural = 0;
  for (const line of lineRuns) {
    let lineWidth = 0;
    for (const segment of line) {
      const run = segment.run;
      const runSize = Number(run.size) || ann.size;
      context.font = `${run.bold ? "700 " : ""}${runSize}px ${cssFontFamily(
        run.fontFamily ?? ann.fontFamily,
      )}`;
      lineWidth += context.measureText(segment.text).width;
    }
    natural = Math.max(natural, lineWidth || context.measureText(" ").width);
  }

  const padding = 10 / zoom;
  const maxWidth = page
    ? Math.max(40, page.width - ann.x - 6)
    : Number.POSITIVE_INFINITY;
  const targetWidth = Math.min(
    Math.max(ann.w, natural + padding, 40),
    maxWidth,
  );
  const top = ann.y + ann.h;
  let changed = false;

  if (targetWidth > ann.w + 0.5) {
    ann.w = targetWidth;
    changed = true;
  }

  if (inner) {
    if (changed) updateAnnElement(ann);
    const minimum = ann.size * 1.25 + 4;
    const needed = Math.max(inner.scrollHeight / zoom, minimum);
    if (needed > ann.h + 0.5) {
      ann.h = needed;
      ann.y = top - needed;
      changed = true;
    }
  }

  if (changed) updateAnnElement(ann);
}

/* ------------------------------------------------------------------ */
/* interacción sobre las páginas                                       */
/* ------------------------------------------------------------------ */

function viewFromOverlay(overlay) {
  return pageViews.get(overlay.dataset.pageId);
}

function capturePointer(overlay, event) {
  try {
    overlay.setPointerCapture?.(event.pointerId);
  } catch {
    /* captura no disponible para eventos sintéticos */
  }
}

function pointOf(event, view) {
  const rect = view.surface.getBoundingClientRect();
  const x = event.clientX - rect.left;
  const y = event.clientY - rect.top;
  const [px, py] = view.viewport.convertToPdfPoint(x, y);
  return { x, y, px, py };
}

function onPointerDown(event) {
  if (event.button !== 0) return;
  if (state.pages.length === 0) return;

  const overlay = event.target.closest(".overlay");
  if (!overlay) return;
  const view = viewFromOverlay(overlay);
  if (!view) return;

  const handle = event.target.closest('[data-handle="resize"]');
  const annEl = event.target.closest(".ann");
  const point = pointOf(event, view);

  // Si ya se está editando un texto, deja que el navegador coloque el cursor
  // en el punto pulsado en vez de volver a seleccionar toda la caja.
  if (
    event.target instanceof Element &&
    event.target.closest('.ann-text-inner[contenteditable="true"]')
  ) {
    return;
  }

  if (state.tool === "form") return;

  // El tirador de tamaño funciona con cualquier herramienta, también al
  // editar texto; de lo contrario el objeto no se podría redimensionar.
  if (handle && state.selectedId) {
    const ann = selectedAnnotation();
    if (ann && ann.type !== "ink") {
      event.preventDefault();
      pushHistory();
      action = {
        kind: "resize",
        ann,
        view,
        dir: handle.dataset.dir ?? "se",
        start: point,
        orig: { x: ann.x, y: ann.y, w: ann.w, h: ann.h },
        pageId: ann.pageId,
      };
      capturePointer(overlay, event);
    }
    return;
  }

  if (state.tool === "edittext") {
    if (annEl) {
      const ann = state.annotations.find(
        (item) => item.id === annEl.dataset.annId,
      );
      if (ann?.type === "text") {
        event.preventDefault();
        selectAnnotation(ann.id);
        updateInspector();
        editText(ann);
        placeCaretAtPoint(
          annEl.querySelector(".ann-text-inner"),
          event.clientX,
          event.clientY,
        );
      }
    }
    return;
  }

  if (state.tool === "select") {
    if (annEl) {
      const ann = state.annotations.find(
        (item) => item.id === annEl.dataset.annId,
      );
      if (!ann) return;
      selectAnnotation(ann.id);
      updateInspector();
      event.preventDefault();
      pushHistory();
      action = {
        kind: "drag",
        ann,
        view,
        start: point,
        orig: {
          x: ann.x,
          y: ann.y,
          points: ann.points ? structuredClone(ann.points) : null,
        },
        moved: false,
      };
    } else {
      selectAnnotation(null);
      updateInspector();
    }
    return;
  }

  if (state.tool === "image") {
    pendingImagePoint = { view, px: point.px, py: point.py };
    $("imageInput").value = "";
    $("imageInput").click();
    return;
  }

  if (state.tool === "text") {
    if (annEl) {
      const ann = state.annotations.find(
        (item) => item.id === annEl.dataset.annId,
      );
      if (ann?.type === "text") {
        const active = document.activeElement;
        const editingThis =
          active instanceof HTMLElement &&
          active.isContentEditable &&
          annEl.contains(active);
        event.preventDefault();
        if (editingThis) return;
        selectAnnotation(ann.id);
        updateInspector();
        pushHistory();
        action = {
          kind: "drag",
          ann,
          view,
          start: point,
          orig: { x: ann.x, y: ann.y, points: null },
          moved: false,
        };
        capturePointer(overlay, event);
        return;
      }
    }
    // El clic que cierra la edición de un texto no debe crear otro cuadro.
    if (committedOnPointerDown) return;
    // Sin esto, el foco del navegador pasa al overlay al soltar el botón y el
    // cuadro de texto recién creado se cierra por quedar vacío.
    event.preventDefault();
    startTextAt(view, point.px, point.py);
    return;
  }

  const ann = {
    id: uid("a"),
    pageId: view.entry.id,
    type: state.tool,
    ...boxFromPoints([point.px, point.py], [point.px, point.py]),
    color:
      state.tool === "highlight" ? state.style.highlight : state.style.color,
    lineWidth: state.style.stroke,
    opacity: state.style.opacity,
  };
  if (state.tool === "ink") {
    ann.points = [[point.px, point.py]];
  }
  addAnnotation(ann);
  action = {
    kind: state.tool === "ink" ? "ink" : "create",
    ann,
    view,
    start: point,
    pageId: view.entry.id,
  };
  capturePointer(overlay, event);
}

function onPointerMove(event) {
  if (!action) return;
  const { view } = action;
  const point = pointOf(event, view);
  const { ann } = action;

  if (action.kind === "drag") {
    const dx = point.px - action.start.px;
    const dy = point.py - action.start.py;
    if (Math.abs(dx) > 0.2 || Math.abs(dy) > 0.2) action.moved = true;
    ann.x = action.orig.x + dx;
    ann.y = action.orig.y + dy;
    if (ann.type === "ink" && action.orig.points) {
      ann.points = action.orig.points.map(([x, y]) => [x + dx, y + dy]);
    }
    updateAnnElement(ann);
    setDirty(true);
    return;
  }

  if (action.kind === "resize") {
    const dpx = point.px - action.start.px;
    const dpy = point.py - action.start.py;
    const dir = action.dir ?? "se";
    const minSize = 8;

    // Cada esquina mueve sus dos lados. En coordenadas PDF, y crece hacia
    // arriba: el lado inferior se desplaza con dpy y el superior permanece
    // anclado, o al revés según la esquina.
    let x = action.orig.x;
    let y = action.orig.y;
    let w = action.orig.w;
    let h = action.orig.h;

    if (dir.includes("w")) {
      w = action.orig.w - dpx;
      x = action.orig.x + dpx;
      if (w < minSize) {
        x = action.orig.x + action.orig.w - minSize;
        w = minSize;
      }
    } else if (dir.includes("e")) {
      w = Math.max(minSize, action.orig.w + dpx);
    }

    if (dir.includes("n")) {
      h = Math.max(minSize, action.orig.h + dpy);
    } else if (dir.includes("s")) {
      h = action.orig.h - dpy;
      y = action.orig.y + dpy;
      if (h < minSize) {
        y = action.orig.y + action.orig.h - minSize;
        h = minSize;
      }
    }

    ann.x = x;
    ann.y = y;
    ann.w = w;
    ann.h = h;
    updateAnnElement(ann);
    setDirty(true);
    return;
  }

  if (action.kind === "ink") {
    ann.points.push([point.px, point.py]);
    Object.assign(ann, boundsOfPoints(ann.points));
    updateAnnElement(ann);
    return;
  }

  if (action.kind === "create") {
    Object.assign(
      ann,
      boxFromPoints([action.start.px, action.start.py], [point.px, point.py]),
    );
    updateAnnElement(ann);
  }
}

function onPointerUp() {
  if (!action) return;
  const { ann, kind, moved } = action;
  let changed = kind === "create" || kind === "ink" || kind === "resize";
  if (kind === "drag") changed = Boolean(moved);

  if (kind === "create" && (ann.w < 4 || ann.h < 4)) {
    state.annotations = state.annotations.filter((item) => item.id !== ann.id);
    renderAnnotations(ann.pageId);
    state.selectedId = null;
    selectAnnotation(null);
    changed = false;
  }
  if (kind === "ink" && ann.points.length < 2) {
    state.annotations = state.annotations.filter((item) => item.id !== ann.id);
    renderAnnotations(ann.pageId);
    state.selectedId = null;
    selectAnnotation(null);
    changed = false;
  }

  discardHistoryIfUnchanged();
  action = null;
  // En la herramienta de texto, un clic sin arrastre abre el texto para
  // editarlo (como en un procesador de textos); arrastrar lo mueve.
  if (kind === "drag" && !moved && state.tool === "text" && ann.type === "text") {
    editText(ann);
  }
  updateInspector();
  updateStatus();
  if (changed) setDirty(true);
}

/* ------------------------------------------------------------------ */
/* inspector                                                           */
/* ------------------------------------------------------------------ */

function updateInspector() {
  const ann = selectedAnnotation();
  $("selectionEmpty").hidden = Boolean(ann);
  $("selectionBody").hidden = !ann;
  if (!ann) return;

  const pageIndex = state.pages.findIndex((page) => page.id === ann.pageId);
  $("selType").textContent = TYPE_LABELS[ann.type] ?? ann.type;
  $("selPage").textContent = pageIndex >= 0 ? `Página ${pageIndex + 1}` : "";

  const colorField = $("selColorField");
  const sizeField = $("selSizeField");
  const strokeField = $("selStrokeField");
  const boldField = $("selBoldField");

  colorField.hidden = ann.type === "whiteout";
  $("selColor").value = ann.color ?? "#ef4444";

  sizeField.hidden = ann.type !== "text";
  boldField.hidden = ann.type !== "text";
  if (ann.type === "text") {
    $("selSize").value = String(ann.size);
    $("selSizeText").textContent = `${ann.size} pt`;
    $("selBold").checked = Boolean(ann.bold);
  }

  strokeField.hidden = !["rect", "ink"].includes(ann.type);
  if (["rect", "ink"].includes(ann.type)) {
    $("selStroke").value = String(ann.lineWidth);
    $("selStrokeText").textContent = `${ann.lineWidth} pt`;
  }
}

/* ------------------------------------------------------------------ */
/* operaciones de página                                               */
/* ------------------------------------------------------------------ */

async function rerender({ thumbs = true } = {}) {
  commitActiveText();
  await renderAll({ keepScroll: true });
  if (thumbs) await renderThumbnails();
  updateStatus();
  updateCurrentPage();
  scheduleFormInfo();
}

async function rotatePage(pageId) {
  const entry = pageById(pageId);
  if (!entry) return;
  pushHistory();
  if (entry.blank) {
    [entry.width, entry.height] = [entry.height, entry.width];
  } else {
    entry.rotation = (entry.rotation + 90) % 360;
  }
  setDirty(true);
  await rerender();
}

async function deletePage(pageId) {
  const index = state.pages.findIndex((page) => page.id === pageId);
  if (index < 0) return;
  pushHistory();
  state.pages.splice(index, 1);
  state.annotations = state.annotations.filter((ann) => ann.pageId !== pageId);
  state.current = clamp(index, 0, Math.max(state.pages.length - 1, 0));
  setDirty(true);
  await rerender();
  if (state.pages.length === 0) {
    state.fileName = "documento.pdf";
    state.selectedId = null;
    $("welcome").hidden = false;
    updateInspector();
  }
}

async function movePage(pageId, direction) {
  const index = state.pages.findIndex((page) => page.id === pageId);
  const target = index + direction;
  if (index < 0 || target < 0 || target >= state.pages.length) return;
  pushHistory();
  const [entry] = state.pages.splice(index, 1);
  state.pages.splice(target, 0, entry);
  state.current = target;
  setDirty(true);
  await rerender();
}

async function duplicatePageAction(pageId) {
  pushHistory();
  duplicatePage(pageId);
  setDirty(true);
  await rerender();
}

async function addBlank() {
  pushHistory();
  const page = currentPage();
  const size = page ? { width: page.width, height: page.height } : undefined;
  addBlankPage(state.current, size);
  setDirty(true);
  await rerender();
}

/* ------------------------------------------------------------------ */
/* zoom                                                                */
/* ------------------------------------------------------------------ */

let zoomTimer = null;

function applyZoom(next) {
  commitActiveText();
  const zoom = clamp(next, 0.25, 4);
  if (Math.abs(zoom - state.zoom) < 0.001) return;
  state.zoom = zoom;
  $("btnZoomFit").textContent = `${Math.round(zoom * 100)} %`;
  clearTimeout(zoomTimer);
  zoomTimer = setTimeout(() => {
    renderAll({ keepScroll: true }).then(() => {
      selectAnnotation(state.selectedId);
      updateCurrentPage();
    });
  }, 120);
}

async function fitWidth() {
  commitActiveText();
  const entry = currentPage() ?? state.pages[0];
  if (!entry) return;
  const viewport = await viewportFor(entry);
  const target = (area.clientWidth - 100) / (viewport.width / state.zoom);
  state.zoom = clamp(target, 0.25, 4);
  $("btnZoomFit").textContent = `${Math.round(state.zoom * 100)} %`;
  await renderAll({ keepScroll: true });
  updateCurrentPage();
}

/* ------------------------------------------------------------------ */
/* eventos                                                             */
/* ------------------------------------------------------------------ */

function bindEvents() {
  document.addEventListener(
    "pointerdown",
    (event) => {
      const active = document.activeElement;
      if (
        active instanceof HTMLElement &&
        active.isContentEditable &&
        !active.contains(event.target)
      ) {
        committedOnPointerDown = true;
        commitActiveText();
        setTimeout(() => {
          committedOnPointerDown = false;
        }, 0);
      }
    },
    true,
  );

  $("btnOpen").addEventListener("click", () => $("fileInput").click());
  $("btnOpenWelcome").addEventListener("click", () => $("fileInput").click());
  $("btnMerge").addEventListener("click", () => $("mergeInput").click());
  $("btnSave").addEventListener("click", saveFile);
  $("btnExport").addEventListener("click", openExportDialog);
  $("btnCloseExport").addEventListener("click", closeExportDialog);
  $("btnCancelExport").addEventListener("click", closeExportDialog);
  $("btnConfirmExport").addEventListener("click", () => {
    const mode =
      document.querySelector('input[name="exportMode"]:checked')?.value ??
      "flatten";
    const quality = Number($("exportQuality").value);
    const includeForms = $("exportForms").checked;
    closeExportDialog();
    saveFile({ mode, quality, includeForms });
  });
  $("btnSaveProject").addEventListener("click", saveProject);
  $("btnOpenProject").addEventListener("click", () => $("projectInput").click());
  $("exportQuality").addEventListener("input", () => {
    $("exportQualityText").textContent = `${$("exportQuality").value}×`;
  });
  $("btnConfirmPassword").addEventListener("click", submitPassword);
  $("btnCancelPassword").addEventListener("click", () => finishPassword(null));
  $("passwordInput").addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      submitPassword();
    } else if (event.key === "Escape") {
      event.preventDefault();
      finishPassword(null);
    }
  });
  $("passwordInput").addEventListener("input", () => {
    $("passwordError").hidden = true;
  });
  $("btnAddBlank").addEventListener("click", addBlank);
  $("btnDuplicatePage").addEventListener("click", () => {
    const page = currentPage();
    if (page) duplicatePageAction(page.id);
  });
  $("btnUndo").addEventListener("click", () => {
    if (undo()) afterHistory();
  });
  $("btnRedo").addEventListener("click", () => {
    if (redo()) afterHistory();
  });

  $("fileInput").addEventListener("change", (event) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    openFile(file);
  });
  $("mergeInput").addEventListener("change", (event) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    mergeFile(file);
  });
  $("imageInput").addEventListener("change", (event) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (file) {
      placeImage(file).catch((error) => {
        console.error(error);
        toast("No se pudo cargar la imagen.", "err");
      });
    }
  });
  $("projectInput").addEventListener("change", (event) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (file) openProject(file);
  });

  document.querySelectorAll(".tool").forEach((button) => {
    button.addEventListener("click", () => setTool(button.dataset.tool));
  });

  pagesEl.addEventListener("pointerdown", onPointerDown);
  window.addEventListener("pointermove", onPointerMove);
  window.addEventListener("pointerup", onPointerUp);

  pagesEl.addEventListener("input", (event) => {
    const inner = event.target.closest?.(".ann-text-inner");
    if (inner?.isContentEditable) {
      const el = inner.closest(".ann");
      const ann = state.annotations.find(
        (item) => item.id === el?.dataset.annId,
      );
      if (ann) {
        const hadRuns =
          Array.isArray(ann.runs) ||
          Boolean(inner.querySelector(".ann-text-run"));
        if (hadRuns) {
          const runs = serializeTextRuns(inner, ann);
          ann.runs = runs.length ? runs : ann.runs;
          ann.text = runs.length
            ? runs.map((run) => run.text).join("")
            : inner.innerText
                .replace(/\u00a0/g, " ")
                .replace(/\u200b/gi, "");
        } else {
          ann.text = inner.innerText
            .replace(/\u00a0/g, " ")
            .replace(/\u200b/gi, "");
        }
        fitTextBox(ann);
        setDirty(true);
      }
      return;
    }
    if (event.target.closest?.(".form-field")) scheduleFormInfo();
  });
  pagesEl.addEventListener("change", (event) => {
    if (event.target.closest?.(".form-field")) scheduleFormInfo();
  });

  pagesEl.addEventListener("dblclick", (event) => {
    const inner = event.target.closest(".ann-text-inner");
    if (!inner) return;
    // Mientras se edita, el doble clic debe seleccionar la palabra nativa.
    if (inner.isContentEditable) return;
    const el = inner.closest(".ann");
    const ann = state.annotations.find((item) => item.id === el?.dataset.annId);
    if (ann) editText(ann);
  });

  pagesEl.addEventListener("focusout", (event) => {
    const inner = event.target.closest?.(".ann-text-inner");
    if (inner) finishText(inner);
    const field = event.target.closest?.(".form-field");
    if (field) {
      discardHistoryIfUnchanged();
      delete field.dataset.historyPushed;
    }
  });

  pagesEl.addEventListener("focusin", (event) => {
    const field = event.target.closest?.(".form-field");
    if (!field || field.dataset.historyPushed) return;
    pushHistory();
    field.dataset.historyPushed = "1";
  });

  pagesEl.addEventListener("click", (event) => {
    const span = event.target.closest(".text-item");
    if (!span || state.tool !== "edittext") return;
    const layer = span.closest(".textlayer");
    const view = pageViews.get(layer?.dataset.pageId);
    if (view) startExistingTextEdit(view, span, event);
  });

  pagesEl.addEventListener("editpdfcore:sign", (event) => {
    const field = event.target.closest?.(".form-field");
    if (!field) return;
    const layer = field.closest(".formlayer");
    const view = pageViews.get(layer?.dataset.pageId);
    if (!view) return;
    const rect = String(field.dataset.rect || "")
      .split(",")
      .map(Number);
    if (rect.length !== 4) return;
    pendingSignature = {
      view,
      rect,
      key: field.dataset.formKey,
    };
    $("imageInput").value = "";
    $("imageInput").click();
  });

  pagesEl.addEventListener("click", (event) => {
    const page = event.target.closest(".page");
    if (!page) return;
    const index = state.pages.findIndex(
      (item) => item.id === page.dataset.pageId,
    );
    if (index >= 0 && index !== state.current) {
      state.current = index;
      document
        .querySelectorAll(".page")
        .forEach((el) => el.classList.remove("current"));
      page.classList.add("current");
      updateStatus();
    }
  });

  $("thumbs").addEventListener("click", async (event) => {
    const button = event.target.closest("button[data-action]");
    const thumb = event.target.closest(".thumb");
    if (!thumb) return;
    const pageId = thumb.dataset.pageId;
    if (!button) {
      const index = state.pages.findIndex((page) => page.id === pageId);
      scrollToPage(index);
      return;
    }
    const actionName = button.dataset.action;
    if (actionName === "up") await movePage(pageId, -1);
    else if (actionName === "down") await movePage(pageId, 1);
    else if (actionName === "rotate") await rotatePage(pageId);
    else if (actionName === "duplicate") await duplicatePageAction(pageId);
    else if (actionName === "delete") await deletePage(pageId);
  });

  area.addEventListener("scroll", () => {
    if (area.dataset.raf) return;
    area.dataset.raf = "1";
    requestAnimationFrame(() => {
      delete area.dataset.raf;
      updateCurrentPage();
    });
  });

  ["dragenter", "dragover"].forEach((name) =>
    area.addEventListener(name, (event) => {
      event.preventDefault();
      area.classList.add("dragover");
    }),
  );
  ["dragleave", "drop"].forEach((name) =>
    area.addEventListener(name, (event) => {
      event.preventDefault();
      if (name === "dragleave" && event.relatedTarget) return;
      area.classList.remove("dragover");
    }),
  );
  area.addEventListener("drop", (event) => {
    const file = event.dataTransfer?.files?.[0];
    if (file) openFile(file);
  });

  $("btnZoomIn").addEventListener("click", () => applyZoom(state.zoom * 1.15));
  $("btnZoomOut").addEventListener("click", () => applyZoom(state.zoom / 1.15));
  $("btnZoomFit").addEventListener("click", fitWidth);

  $("strokeColor").addEventListener("input", (event) => {
    state.style.color = event.target.value;
    $("strokeColorText").textContent = event.target.value;
    const ann = selectedAnnotation();
    if (ann && ["text", "rect", "ink"].includes(ann.type)) {
      ann.color = event.target.value;
      updateAnnElement(ann);
      setDirty(true);
    }
  });
  $("highlightColor").addEventListener("input", (event) => {
    state.style.highlight = event.target.value;
    const ann = selectedAnnotation();
    if (ann?.type === "highlight") {
      ann.color = event.target.value;
      updateAnnElement(ann);
      setDirty(true);
    }
  });
  $("strokeWidth").addEventListener("input", (event) => {
    state.style.stroke = Number(event.target.value);
    $("strokeWidthText").textContent = `${event.target.value} pt`;
    const ann = selectedAnnotation();
    if (ann && ["rect", "ink"].includes(ann.type)) {
      ann.lineWidth = Number(event.target.value);
      updateAnnElement(ann);
      setDirty(true);
    }
  });
  $("fontSize").addEventListener("input", (event) => {
    state.style.size = Number(event.target.value);
    $("fontSizeText").textContent = `${event.target.value} pt`;
    const ann = selectedAnnotation();
    if (ann?.type === "text") {
      ann.size = Number(event.target.value);
      updateAnnElement(ann);
      fitTextBox(ann);
      setDirty(true);
    }
  });
  $("boldText").addEventListener("change", (event) => {
    state.style.bold = event.target.checked;
    const ann = selectedAnnotation();
    if (ann?.type === "text") {
      ann.bold = event.target.checked;
      flattenTextRuns(ann);
      updateAnnElement(ann);
      fitTextBox(ann);
      setDirty(true);
    }
  });
  $("selBold").addEventListener("change", (event) => {
    const ann = selectedAnnotation();
    if (ann?.type !== "text") return;
    ann.bold = event.target.checked;
    flattenTextRuns(ann);
    updateAnnElement(ann);
    fitTextBox(ann);
    setDirty(true);
  });
  $("opacity").addEventListener("input", (event) => {
    state.style.opacity = Number(event.target.value) / 100;
    $("opacityText").textContent = `${event.target.value} %`;
    const ann = selectedAnnotation();
    if (ann?.type === "highlight") {
      ann.opacity = Number(event.target.value) / 100;
      updateAnnElement(ann);
      setDirty(true);
    }
  });

  $("selColor").addEventListener("input", (event) => {
    const ann = selectedAnnotation();
    if (!ann) return;
    ann.color = event.target.value;
    flattenTextRuns(ann);
    updateAnnElement(ann);
    setDirty(true);
  });
  $("selSize").addEventListener("input", (event) => {
    const ann = selectedAnnotation();
    if (ann?.type !== "text") return;
    ann.size = Number(event.target.value);
    $("selSizeText").textContent = `${event.target.value} pt`;
    flattenTextRuns(ann);
    updateAnnElement(ann);
    fitTextBox(ann);
    setDirty(true);
  });
  $("selStroke").addEventListener("input", (event) => {
    const ann = selectedAnnotation();
    if (!ann || !["rect", "ink"].includes(ann.type)) return;
    ann.lineWidth = Number(event.target.value);
    $("selStrokeText").textContent = `${event.target.value} pt`;
    updateAnnElement(ann);
    setDirty(true);
  });

  $("btnDuplicate").addEventListener("click", () => {
    const ann = selectedAnnotation();
    if (!ann) return;
    const copy = {
      ...structuredClone(ann),
      id: uid("a"),
      x: ann.x + 12,
      y: ann.y - 12,
    };
    if (copy.points) {
      copy.points = copy.points.map(([x, y]) => [x + 12, y - 12]);
    }
    addAnnotation(copy);
  });
  $("btnDeleteAnn").addEventListener("click", () => {
    if (state.selectedId) removeAnnotation(state.selectedId);
  });
  $("btnFront").addEventListener("click", () => {
    const ann = selectedAnnotation();
    if (!ann) return;
    pushHistory();
    state.annotations = state.annotations.filter((item) => item.id !== ann.id);
    state.annotations.push(ann);
    renderAnnotations(ann.pageId);
    setDirty(true);
  });
  $("btnBack").addEventListener("click", () => {
    const ann = selectedAnnotation();
    if (!ann) return;
    pushHistory();
    state.annotations = state.annotations.filter((item) => item.id !== ann.id);
    state.annotations.unshift(ann);
    renderAnnotations(ann.pageId);
    setDirty(true);
  });

  ["Title", "Author", "Subject", "Keywords"].forEach((name) => {
    const input = $(`meta${name}`);
    input.addEventListener("input", () => {
      state.meta[name.toLowerCase()] = input.value;
      setDirty(true);
    });
  });

  document.addEventListener("keydown", onKeyDown);
}

/**
 * Inserta un salto de línea dentro del tramo donde está el cursor. Se crea un
 * hueco del mismo estilo justo después del salto para que el texto que se
 * escriba a continuación herede el color, la fuente y el tamaño del tramo.
 */
function insertTextLineBreak(inner) {
  const selection = window.getSelection();
  if (!selection || selection.rangeCount === 0) return;
  const range = selection.getRangeAt(0);
  if (!inner.contains(range.startContainer)) return;
  const startEl =
    range.startContainer.nodeType === Node.TEXT_NODE
      ? range.startContainer.parentElement
      : range.startContainer;
  const runEl = startEl?.closest?.(".ann-text-run");
  range.deleteContents();
  const node = document.createTextNode("\n");
  range.insertNode(node);

  let target = node;
  let offset = node.length;
  if (runEl && inner.contains(runEl)) {
    const span = document.createElement("span");
    span.className = "ann-text-run";
    for (const name of ["runColor", "runFont", "runSize", "runBold"]) {
      if (runEl.dataset[name] != null) span.dataset[name] = runEl.dataset[name];
    }
    span.style.color = runEl.style.color;
    span.style.fontFamily = runEl.style.fontFamily;
    span.style.fontStyle = runEl.style.fontStyle;
    span.style.fontSize = runEl.style.fontSize;
    span.style.fontWeight = runEl.style.fontWeight;
    // Un carácter invisible da a Chrome un punto de inserción real dentro del
    // tramo; sin él, el texto se escribiría en el tramo siguiente.
    span.textContent = "\u200B";
    node.parentNode.insertBefore(span, node.nextSibling);
    target = span;
    offset = 1;
  }

  const after = document.createRange();
  after.setStart(target, offset);
  after.collapse(true);
  selection.removeAllRanges();
  selection.addRange(after);
  inner.dispatchEvent(
    new InputEvent("input", { bubbles: true, inputType: "insertLineBreak" }),
  );
}

function onKeyDown(event) {
  if (!$("passwordModal").hidden) return;  if (!$("exportModal").hidden && event.key === "Escape") {
    event.preventDefault();
    closeExportDialog();
    return;
  }
  const target = event.target;
  const typing =
    target instanceof HTMLElement &&
    (target.isContentEditable ||
      ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName));

  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
    event.preventDefault();
    if (event.shiftKey) {
      saveProject();
    } else {
      saveFile();
    }
    return;
  }
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "o") {
    event.preventDefault();
    $("fileInput").click();
    return;
  }
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "z") {
    if (typing) return;
    event.preventDefault();
    if (event.shiftKey) {
      if (redo()) afterHistory();
    } else if (undo()) {
      afterHistory();
    }
    return;
  }
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "y") {
    if (typing) return;
    event.preventDefault();
    if (redo()) afterHistory();
    return;
  }
  if (
    typing &&
    target instanceof HTMLElement &&
    target.classList.contains("ann-text-inner") &&
    event.key === "Enter" &&
    !event.ctrlKey &&
    !event.metaKey &&
    !event.altKey
  ) {
    // Enter dentro de un tramo crea un salto que hereda su estilo; el salto
    // nativo de Chrome podía arrastrar el color del tramo siguiente.
    event.preventDefault();
    insertTextLineBreak(target);
    return;
  }
  if (typing) return;

  if (event.key === "Delete" || event.key === "Backspace") {
    if (state.selectedId) {
      event.preventDefault();
      removeAnnotation(state.selectedId);
    }
    return;
  }
  if (event.key === "Escape") {
    if (document.activeElement?.isContentEditable) {
      commitActiveText();
      document.activeElement.blur();
    }
    selectAnnotation(null);
    updateInspector();
    return;
  }
  const tools = {
    v: "select",
    e: "edittext",
    t: "text",
    h: "highlight",
    r: "rect",
    w: "whiteout",
    p: "ink",
    i: "image",
    f: "form",
  };
  if (tools[event.key.toLowerCase()] && !event.ctrlKey && !event.metaKey) {
    setTool(tools[event.key.toLowerCase()]);
    return;
  }
  if (event.key === "+" || event.key === "=") applyZoom(state.zoom * 1.15);
  if (event.key === "-") applyZoom(state.zoom / 1.15);
}

function afterHistory() {
  renderAll({ keepScroll: true }).then(async () => {
    await renderThumbnails();
    syncMetaInputs();
    updateInspector();
    updateStatus();
    updateCurrentPage();
    updateFormInfo();
  });
}

async function placeImage(file) {
  commitActiveText();
  const signature = pendingSignature;
  const point = pendingImagePoint;
  if (!signature && !point) return;
  pendingSignature = null;
  pendingImagePoint = null;
  const dataUrl = await new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
  const image = await new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = dataUrl;
  });
  let finalUrl = dataUrl;
  if (!/^data:image\/(png|jpeg)/i.test(finalUrl)) {
    const canvas = document.createElement("canvas");
    canvas.width = image.naturalWidth || 300;
    canvas.height = image.naturalHeight || 200;
    canvas.getContext("2d").drawImage(image, 0, 0);
    finalUrl = canvas.toDataURL("image/png");
  }
  let ann;
  if (signature) {
    const [x1, y1, x2, y2] = signature.rect;
    ann = {
      id: uid("a"),
      pageId: signature.view.entry.id,
      type: "image",
      x: Math.min(x1, x2),
      y: Math.min(y1, y2),
      w: Math.max(Math.abs(x2 - x1), 8),
      h: Math.max(Math.abs(y2 - y1), 8),
      dataUrl: finalUrl,
      fieldKey: signature.key,
    };
  } else {
    const ratio = (image.naturalHeight || 200) / (image.naturalWidth || 300);
    let width = 180;
    let height = width * ratio;
    if (height > 240) {
      height = 240;
      width = height / ratio;
    }
    ann = {
      id: uid("a"),
      pageId: point.view.entry.id,
      type: "image",
      x: point.px - width / 2,
      y: point.py - height / 2,
      w: width,
      h: height,
      dataUrl: finalUrl,
    };
  }
  addAnnotation(ann);
  if (signature) {
    refreshToolClasses();
    scheduleFormInfo();
  } else {
    // Tras insertar una imagen, vuelve a Seleccionar para que se pueda mover y
    // redimensionar directamente. Si se quedara activa la herramienta Imagen,
    // arrastrar la imagen volvería a abrir el selector de archivos.
    setTool("select");
    statusHint("Imagen insertada. Arrastra las esquinas para redimensionarla.");
  }
}

/* ------------------------------------------------------------------ */
/* arranque                                                            */
/* ------------------------------------------------------------------ */

function boot() {
  initPdfjs();
  bindEvents();
  onHistoryChange(refreshHistoryButtons);
  setTool("select");
  updateStatus();
  updateInspector();
  $("btnZoomFit").textContent = `${Math.round(state.zoom * 100)} %`;
  window.addEventListener("beforeunload", (event) => {
    if (!state.dirty) return;
    event.preventDefault();
    event.returnValue = "";
  });
}

boot();
