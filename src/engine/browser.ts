import initialize, { BoardBuilder, Engine, checkEmbedding, inspectModel } from "#wasm";

await initialize({ module_or_path: "/build/boards_bg.wasm" });
export { BoardBuilder, Engine, checkEmbedding, inspectModel };
