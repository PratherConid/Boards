import initialize, { BoardBuilder, Engine, readModel } from "#wasm";

await initialize({ module_or_path: "/build/boards_bg.wasm" });
export { BoardBuilder, Engine, readModel };
