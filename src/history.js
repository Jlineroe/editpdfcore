// EditPDFcore v1 — historial (deshacer / rehacer) por instantáneas

import { state, setDirty } from "./state.js";

const LIMIT = 80;
const undoStack = [];
const redoStack = [];
let onChange = () => {};

export function onHistoryChange(callback) {
  onChange = callback;
}

function snapshot() {
  return JSON.stringify({
    pages: state.pages,
    annotations: state.annotations,
    current: state.current,
    meta: state.meta,
    formValues: state.formValues,
  });
}

function restore(raw) {
  const data = JSON.parse(raw);
  state.pages = data.pages;
  state.annotations = data.annotations;
  state.current = Math.min(data.current, Math.max(data.pages.length - 1, 0));
  state.meta = data.meta;
  state.formValues = data.formValues ?? {};
  if (!state.annotations.some((ann) => ann.id === state.selectedId)) {
    state.selectedId = null;
  }
}

export function pushHistory() {
  undoStack.push(snapshot());
  if (undoStack.length > LIMIT) undoStack.shift();
  redoStack.length = 0;
  onChange();
}

/** Descarta la última instantánea si no hubo cambios reales. */
export function discardHistoryIfUnchanged() {
  if (undoStack.length === 0) return;
  if (undoStack.at(-1) === snapshot()) {
    undoStack.pop();
    onChange();
  }
}

export function undo() {
  if (undoStack.length === 0) return false;
  redoStack.push(snapshot());
  restore(undoStack.pop());
  setDirty(true);
  onChange();
  return true;
}

export function redo() {
  if (redoStack.length === 0) return false;
  undoStack.push(snapshot());
  restore(redoStack.pop());
  setDirty(true);
  onChange();
  return true;
}

export const canUndo = () => undoStack.length > 0;
export const canRedo = () => redoStack.length > 0;

export function resetHistory() {
  undoStack.length = 0;
  redoStack.length = 0;
  onChange();
}
