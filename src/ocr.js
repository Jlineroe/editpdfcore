// EditPDFcore v1 — reconocimiento de caracteres (OCR) local con Tesseract.js
//
// Las páginas escaneadas no tienen capa de texto. Al abrir el PDF se detectan
// esas páginas, se rasterizan y se reconoce su texto para poder seleccionarlo
// y editarlo in situ. Todo ocurre en el navegador: ni las imágenes ni el texto
// salen del equipo.

const TESSERACT_BASE = new URL("../vendor/tesseract/", import.meta.url);
const LANGUAGES = "spa+eng";

let workerPromise = null;
let workerUnavailable = false;
let currentLogger = null;
// Serializa los reconocimientos para que dos documentos abiertos seguidos no
// usen el mismo worker a la vez.
let recognitionQueue = Promise.resolve();

export function ocrSupported() {
  return typeof window !== "undefined" && Boolean(window.Tesseract);
}

function workerOptions() {
  return {
    workerPath: new URL("worker.min.js", TESSERACT_BASE).href,
    // Núcleo LSTM con SIMD fijado explícitamente: evita que tesseract.js
    // intente descargar el núcleo desde su CDN.
    corePath: new URL(
      "tesseract-core-simd-lstm.wasm.js",
      TESSERACT_BASE,
    ).href,
    langPath: new URL("lang", TESSERACT_BASE).href,
    gzip: true,
    logger: (message) => {
      try {
        currentLogger?.(message);
      } catch {
        // Un logger de interfaz nunca debe interrumpir el reconocimiento.
      }
    },
  };
}

async function getWorker() {
  if (workerUnavailable || !ocrSupported()) return null;
  if (!workerPromise) {
    workerPromise = (async () => {
      try {
        return await window.Tesseract.createWorker(
          LANGUAGES,
          1,
          workerOptions(),
        );
      } catch (error) {
        console.error("No se pudo iniciar el motor OCR:", error);
        workerUnavailable = true;
        return null;
      }
    })();
  }
  return workerPromise;
}

function collectLines(blocks) {
  const lines = [];
  const seen = new Set();
  for (const block of blocks ?? []) {
    for (const paragraph of block?.paragraphs ?? []) {
      for (const line of paragraph?.lines ?? []) {
        const text = String(line?.text ?? "")
          .replace(/\s+/g, " ")
          .trim();
        const bbox = line?.bbox;
        if (!text || !bbox) continue;
        const key = `${bbox.x0},${bbox.y0},${bbox.x1},${bbox.y1},${text}`;
        if (seen.has(key)) continue;
        seen.add(key);
        lines.push({ text, bbox });
      }
    }
  }
  return lines;
}

async function recognize(canvas, onProgress) {
  const worker = await getWorker();
  if (!worker) return null;
  currentLogger = onProgress ?? null;
  try {
    const result = await worker.recognize(canvas, {}, { blocks: true, text: true });
    return collectLines(result?.data?.blocks);
  } catch (error) {
    console.error("Error durante el reconocimiento OCR:", error);
    return null;
  } finally {
    currentLogger = null;
  }
}

/**
 * Reconoce el texto de un canvas y devuelve las líneas con su caja en píxeles.
 * Las llamadas se ejecutan en serie para reutilizar un único worker.
 */
export function recognizeCanvas(canvas, { onProgress } = {}) {
  const job = recognitionQueue.then(() => recognize(canvas, onProgress));
  recognitionQueue = job.catch(() => {});
  return job;
}
