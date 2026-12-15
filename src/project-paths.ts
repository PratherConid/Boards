import { resolve } from "node:path";

// Node runs this module from dist/src, even when launched from another directory.
export const projectRoot = resolve(import.meta.dirname, "../..");
