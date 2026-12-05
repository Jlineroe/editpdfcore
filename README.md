# EditPDFcore v1

Editor de PDF ligero que funciona **100 % en tu navegador**. No sube tus documentos a ningún servidor: todo el procesado (render, anotaciones y exportación) ocurre en local.

> Implementación original construida con [pdf.js](https://mozilla.github.io/pdf.js/) (render) y [pdf-lib](https://pdf-lib.js.org/) (exportación). No contiene código ni marcas de productos propietarios. Los datos de fuentes estándar de PDFium (`Standard*.pfb`) se distribuyen con pdf.js bajo licencia BSD y se detallan en [Créditos y licencias](#créditos-y-licencias).

## Cómo iniciar

Requisitos: un navegador moderno (Chrome, Edge, Firefox o Safari) y **Node.js 18 o superior**.

1. Haz doble clic en `start.cmd`.
2. Se abrirá `http://127.0.0.1:5173/` en tu navegador.

También puedes iniciarlo desde una terminal, en esta carpeta:

```bash
npm start
# equivale a: node server.mjs
```

> Es necesario usar el servidor incluido: los módulos ES y el worker de pdf.js no cargan con `file://`, y el servidor fija los tipos MIME correctos para `.mjs`.
>
> Las librerías ya están incluidas en `vendor/`. No necesitas ejecutar `npm install` para usar la aplicación; solo si quieres reinstalar o actualizar dependencias.

## Desplegar en Vercel

El repositorio incluye `vercel.json` y `scripts/build-static.mjs`. Vercel debe
publicar la carpeta `dist/` como sitio estático; **no debe ejecutar
`server.mjs`**.

1. En Vercel, importa el repositorio `Jlineroe/editpdfcore`.
2. En **Root Directory**, deja la raíz del repositorio (vacío).
3. En **Framework Preset**, elige **Other**.
4. En **Build Command**, escribe `npm run build`.
5. En **Output Directory**, escribe `dist`.
6. Despliega de nuevo.

Si el proyecto ya existe, ve a **Settings → Build & Development Settings**,
corrige esos campos y pulsa **Redeploy**. El error 404 con el texto «archivo no
encontrado» indica que Vercel estaba ejecutando `server.mjs` en lugar de
publicar los archivos estáticos.

## Funciones

**Documento**
- Abrir PDF (botón, arrastrar y soltar o `Ctrl+O`), incluidos PDFs protegidos con contraseña.
- Unir otro PDF al final del documento.
- Guardar un PDF nuevo (`Ctrl+S`) o exportarlo con opciones avanzadas.
- Guardar y abrir proyectos editables (`.epdfcore`) con páginas, anotaciones y formularios (`Ctrl+Shift+S`).
- Metadatos del documento (título, autor, asunto, palabras clave).

**Editar contenido**
- **Reconocimiento de caracteres (OCR) automático**: al abrir el PDF se detectan las páginas escaneadas (sin capa de texto) y se reconoce su contenido en segundo plano con Tesseract.js, en español e inglés. El texto reconocido se puede seleccionar y editar in situ como cualquier otro texto.
- Editar texto existente in situ: pulsa sobre una línea y escribe encima. El cursor se coloca en el punto pulsado, de modo que al escribir solo cambia el fragmento elegido. Cada fragmento conserva su propio color, tipografía, tamaño y estilo (por ejemplo, «IPS:» en azul y el resto en negro), además de la posición exacta de la línea (misma línea base y mismo punto de inicio), tanto en pantalla como en el PDF exportado. Los saltos de línea creados con Intro heredan el estilo del tramo donde está el cursor.
- **Borrado real del texto original**: al exportar, el texto reescrito se elimina del flujo de contenido del PDF (operadores `Tj`, `TJ`, `'` y `"`, incluidos varios `Tj` consecutivos, páginas rotadas, varios content streams, superíndices `Ts` y transformaciones `cm`). El resultado ya no conserva la línea original en la capa de texto seleccionable.
- Texto nuevo con tamaño, color y negrita, con tipografía Unicode integrada.
- Los cuadros de texto crecen automáticamente al escribir para que el contenido siempre quede visible; también se pueden redimensionar manualmente con el tirador de la esquina, incluso mientras se edita una línea.
- El texto ya insertado se puede seleccionar y arrastrar para moverlo con la herramienta de texto (o con la herramienta de selección), sin crear un cuadro nuevo al hacer clic sobre él.
- Rellenar formularios PDF: campos de texto, multilínea, casillas, botones de opción, listas y firmas visuales.
- Imágenes y firmas (PNG o JPG) escalables; las firmas se ajustan al campo de firma.

**Anotar**
- Resaltado con opacidad ajustable.
- Rectángulos y zonas de borrado en blanco.
- Lápiz / trazo libre.
- Mover, redimensionar, duplicar, eliminar y cambiar el orden de capas.

**Páginas**
- Rotar 90°, mover arriba/abajo, duplicar, eliminar e insertar páginas en blanco.
- Miniaturas con vista previa.

**Exportar**
- **PDF aplanado**: todo el contenido queda integrado en la página, con máxima compatibilidad.
- **PDF con anotaciones editables**: resaltados, formas, trazos, textos e imágenes se guardan como anotaciones PDF estándar con apariencia propia.
- Las páginas escaneadas conservan su texto OCR como capa invisible, de modo que el PDF exportado se puede buscar y seleccionar; las líneas que edites se exportan con su texto visible.
- Con **Incluir formularios rellenados** marcado, los valores se aplanan y los widgets originales se eliminan del resultado. Si lo desmarcas, el PDF conserva los formularios originales tal cual, todavía rellenables.
- Los PDFs cifrados se rasterizan automáticamente a la calidad elegida para poder exportarlos.

**Extras**
- Deshacer / rehacer (hasta 80 pasos), incluidos los valores de formulario.
- Zoom y ajuste al ancho.
- Atajos de teclado.

## Atajos

| Tecla | Acción |
| --- | --- |
| `V` | Seleccionar |
| `E` | Editar texto existente |
| `T` | Texto nuevo |
| `H` | Resaltar |
| `R` | Rectángulo |
| `W` | Borrar zona |
| `P` | Lápiz |
| `I` | Imagen / firma |
| `F` | Rellenar formulario |
| `Ctrl+Z` / `Ctrl+Shift+Z` | Deshacer / rehacer |
| `Ctrl+S` | Exportar PDF |
| `Ctrl+Shift+S` | Guardar proyecto |
| `Ctrl+O` | Abrir |
| `Supr` | Eliminar selección |
| `+` / `-` | Zoom |

## Estructura

```text
EditPDFcorev1/
├─ index.html        interfaz
├─ styles.css        tema visual
├─ start.cmd         lanzador local
├─ server.mjs        servidor estático con MIME correctos
├─ src/
│  ├─ main.js        eventos e interacción
│  ├─ state.js       estado y utilidades
│  ├─ ocr.js         reconocimiento de caracteres local (Tesseract.js)
│  ├─ render.js      renderizado con pdf.js (texto, OCR y formularios)
│  ├─ export.js      exportación con pdf-lib (Unicode, formularios y anotaciones)
│  └─ history.js     deshacer / rehacer
└─ vendor/           pdf.js, pdf-lib, fontkit, DejaVu Sans, Tesseract.js, cmaps y fuentes estándar
```

## Limitaciones conocidas

- El borrado real del texto original se aplica cuando la línea se puede emparejar con seguridad con sus operadores de texto. pdf.js agrupa a veces varios `Tj`/`TJ` en un solo elemento visible; en ese caso se usan las métricas reales de la fuente para borrar cada fragmento sin desplazar el resto. Si la página no permite medir esos avances (por ejemplo, texto dentro de XObjects de formulario o transformaciones no reconocidas), se conserva ese texto y se cubre con un fondo blanco: visualmente queda editado, pero ese fragmento podría seguir en la capa de texto. El resto de líneas de la página sí se elimina con normalidad.
- La tipografía de una línea editada se conserva por familia (sans, serif o monoespaciada), tamaño y color de cada fragmento, pero no se incrusta el archivo exacto de la fuente original ni se detectan de forma fiable la negrita o la cursiva: se usan Helvetica, Times o Courier, que son las equivalentes estándar de PDF y coinciden en métricas con las más habituales. Las fuentes incrustadas muy específicas pueden variar ligeramente de forma; el tamaño, el color y la posición se mantienen. En fragmentos girados se conserva el color dominante.
- La fuente Unicode integrada (DejaVu Sans) se usa como respaldo para caracteres fuera de Latin-1 (griego, cirílico, hebreo, árabe y muchos símbolos), pero no cubre escrituras CJK (chino, japonés, coreano) ni emojis; esos caracteres se sustituyen por `?`. Se puede añadir otra fuente en `vendor/` y ampliar `src/export.js`.
- El OCR se aplica automáticamente a las páginas sin capa de texto útil. Reconoce español e inglés; para otros idiomas hay que añadir su archivo `.traineddata.gz` en `vendor/tesseract/lang` y ampliar la lista de idiomas en `src/ocr.js`. La precisión depende de la resolución y calidad del escaneo.
- La primera página escaneada de cada sesión tarda unos segundos más porque el navegador carga el motor OCR y los datos de idioma desde `vendor/tesseract/` (todo local). Las siguientes páginas reutilizan el mismo motor.
- Los PDFs cifrados se pueden abrir y editar, pero al exportar se rasterizan sus páginas: el resultado no conserva una capa de texto seleccionable para esas páginas.
- Al abrir un proyecto que contiene un PDF cifrado se vuelve a pedir la contraseña, porque el proyecto no la almacena.
- Las firmas son visuales (imagen sobre el campo). No se crean ni validan firmas criptográficas.
- Las anotaciones del modo editable usan apariencias propias y son compatibles con visores estándar, pero no se editan desde el panel de anotaciones de otros programas.

## Privacidad

Ningún archivo sale de tu equipo. No hay analítica ni conexiones externas en tiempo de ejecución.

## Créditos y licencias

Este proyecto es una implementación original e independiente. No está afiliado a ningún producto propietario ni incluye su código o marcas. Los datos de fuentes estándar de PDFium se detallan abajo y conservan su propia licencia.

- **pdf.js** — Mozilla, licencia Apache 2.0. Texto de licencia en `vendor/pdfjs.LICENSE.txt`.
- **pdf-lib** — Andrew Dillon y colaboradores, licencia MIT. Texto de licencia en `vendor/pdf-lib.LICENSE.txt`.
- **@pdf-lib/fontkit** — licencia MIT. Texto de licencia en `vendor/fontkit.LICENSE.txt`.
- **Tesseract.js** — licencia Apache 2.0. Texto en `vendor/tesseract/tesseract.LICENSE.md`; avisos de dependencias empaquetadas en `vendor/tesseract/*.LICENSE.txt`.
- **tesseract.js-core** — licencia Apache 2.0. Texto en `vendor/tesseract/tesseract-core.LICENSE.txt`.
- **Datos de idioma de Tesseract (`spa`, `eng`)** — tessdata_best, licencia Apache 2.0. Archivos `*.traineddata.gz` en `vendor/tesseract/lang/`.
- **DejaVu Sans** — licencia libre Bitstream Vera / DejaVu. Texto de licencia en `vendor/DejaVu.LICENSE.txt`.
- **Datos de fuentes estándar de pdf.js** (archivos `Standard*.pfb`) — Copyright PDFium Authors, licencia BSD de 3 cláusulas. Texto en `vendor/standard_fonts/LICENSE_PDFIUM`. Son datos de fuentes estándar de PDFium distribuidos con pdf.js.
- **Liberation Sans** — SIL Open Font License 1.1. Texto en `vendor/standard_fonts/LICENSE_LIBERATION`.
- **Recursos CMap de Adobe** — BSD de 3 cláusulas. Texto en `vendor/cmaps/LICENSE`.

El código original de este proyecto se distribuye bajo la licencia MIT incluida
en `LICENSE` (Copyright © 2026 Jlineroe). Esa licencia no se aplica a los
componentes de `vendor/`, que conservan sus propias licencias. La lista completa
de componentes, versiones y avisos está en
[`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md).

prueba