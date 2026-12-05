# Avisos de terceros

EditPDFcore v1 incluye componentes y datos de terceros. Cada uno conserva su
propia licencia y sus avisos de copyright. La licencia MIT del archivo
`LICENSE` se aplica **solo al código original de este proyecto**; no cambia ni
sustituye las licencias de los componentes listados aquí.

## Componentes incluidos

| Componente | Versión | Licencia | Titular / copyright | Texto de licencia |
| --- | --- | --- | --- | --- |
| pdf.js (`pdf.min.mjs`, `pdf.worker.min.mjs`) | 6.5.438 | Apache-2.0 | Mozilla Foundation y colaboradores | `vendor/pdfjs.LICENSE.txt` |
| pdf-lib (`pdf-lib.min.js`) | 1.17.1 | MIT | Andrew Dillon y colaboradores | `vendor/pdf-lib.LICENSE.txt` |
| @pdf-lib/fontkit (`fontkit.umd.min.js`) | 1.1.1 | MIT | Devon Govett; fork mantenido por Andrew Dillon | `vendor/fontkit.LICENSE.txt` |
| Tesseract.js (`tesseract.min.js`, `worker.min.js`) | 7.0.0 | Apache-2.0 | Tesseract.js contributors | `vendor/tesseract/tesseract.LICENSE.md` |
| tesseract.js-core (`tesseract-core-simd-lstm.wasm.js`) | 7.0.0 | Apache-2.0 | Tesseract.js contributors | `vendor/tesseract/tesseract-core.LICENSE.txt` |
| Datos de idioma de Tesseract (`spa`, `eng`) | tessdata_best | Apache-2.0 | Tesseract contributors | Apache-2.0 (ver `tesseract.LICENSE.md`) |
| DejaVu Sans (`DejaVuSans.ttf`, `DejaVuSans-Bold.ttf`) | — | Bitstream Vera / DejaVu | Bitstream, Inc.; Tavmjong Bah; DejaVu contributors | `vendor/DejaVu.LICENSE.txt` |
| Fuentes estándar de pdf.js (`Standard*.pfb`) | — | BSD-3-Clause | PDFium Authors | `vendor/standard_fonts/LICENSE_PDFIUM` |
| Liberation Sans (`LiberationSans-*.ttf`) | — | SIL Open Font License 1.1 | Red Hat, Inc. y colaboradores | `vendor/standard_fonts/LICENSE_LIBERATION` |
| Recursos CMap de Adobe (`vendor/cmaps/*.bcmap`) | — | BSD-3-Clause | Adobe Systems Incorporated | `vendor/cmaps/LICENSE` |

## Avisos de dependencias empaquetadas

Los archivos minificados incluyen código de sus dependencias. Los avisos que
acompañan a los paquetes originales se conservan en:

- `vendor/tesseract/tesseract.min.js.LICENSE.txt`: regenerator-runtime (MIT).
- `vendor/tesseract/worker.min.js.LICENSE.txt`: buffer (MIT), ieee754
  (BSD-3-Clause), regenerator-runtime (MIT) y zlib.js (MIT).
- `vendor/pdf-lib.min.js`: incluye el aviso Apache-2.0 de `tslib` en su
  cabecera. El texto completo de Apache-2.0 está en
  `vendor/pdfjs.LICENSE.txt`. El bundle también incorpora
  `@pdf-lib/standard-fonts`, `@pdf-lib/upng` y `pako` (MIT), que conservan sus
  propios avisos.
- `vendor/fontkit.umd.min.js`: el paquete @pdf-lib/fontkit es MIT. Su bundle
  incorpora dependencias como `pako` (MIT) y utilidades de
  `@pdf-lib/brotli`, `@pdf-lib/restructure`, `@pdf-lib/unicode-properties`,
  `tiny-inflate`, `unicode-trie` y `base64-arraybuffer`, que conservan sus
  propias licencias MIT. Los textos completos están disponibles en los
  repositorios de cada paquete.

## Cambios en componentes de terceros

- `vendor/pdf.worker.min.mjs`: se renombraron las entradas de la tabla de
  fuentes estándar a nombres neutros (`Standard*.pfb`). No se modificó la lógica
  de pdf.js. Los datos de fuentes son los mismos y se redistribuyen bajo
  BSD-3-Clause (ver `vendor/standard_fonts/LICENSE_PDFIUM`).

## Nota sobre los datos de fuentes estándar de PDFium

Los archivos `vendor/standard_fonts/Standard*.pfb` son **datos de fuentes
estándar de PDFium** distribuidos con pdf.js. Se incluyen porque pdf.js los usa
para representar PDFs cuyas fuentes estándar no están incrustadas. Su licencia
BSD-3-Clause permite redistribuirlos conservando el aviso de copyright.

Si no se desea distribuir estos datos, se puede eliminar la carpeta
`vendor/standard_fonts/` y ajustar la configuración de pdf.js para usar fuentes
del sistema o una alternativa propia. Al hacerlo, algunos PDFs pueden cambiar
de aspecto.

## Marcas

Los nombres y marcas de pdf.js, pdf-lib, Tesseract, DejaVu, Liberation, Adobe y
PDFium pertenecen a sus respectivos titulares. EditPDFcore no está afiliado a
ninguno de ellos.

---

Este archivo es informativo y no constituye asesoría legal. Para registrar o
licenciar el proyecto, conserva los textos de licencia y consulta a un
profesional de propiedad intelectual.
