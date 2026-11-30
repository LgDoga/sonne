import { fileURLToPath } from "node:url";
import { resolve } from "node:path";

const toolRoot = fileURLToPath(new URL(".", import.meta.url));
const projectRoot = resolve(toolRoot, "../..");

export default {
  root: toolRoot,
  publicDir: resolve(projectRoot, "public"),
  server: {
    host: "127.0.0.1",
    port: 1425,
    strictPort: true,
    fs: { allow: [projectRoot, resolve(projectRoot, ".."), toolRoot] },
  },
};
