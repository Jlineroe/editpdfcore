// Genera una carpeta `dist/` con solo los archivos estáticos que necesita la
// aplicación. Vercel publica esa carpeta y nunca ejecuta `server.mjs`.
import { cp, mkdir, rm } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

const root = fileURLToPath(new URL("..", import.meta.url));
const dist = join(root, "dist");
const entries = [
  "index.html",
  "styles.css",
  "src",
  "vendor",
  "LICENSE",
  "THIRD_PARTY_NOTICES.md",
  "README.md",
];

await rm(dist, { recursive: true, force: true });
await mkdir(dist, { recursive: true });

for (const entry of entries) {
  await cp(join(root, entry), join(dist, entry), { recursive: true });
}

console.log(`Build estático listo en ${dist}`);
