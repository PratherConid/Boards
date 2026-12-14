import { BoardBuilder } from "#engine";
import type { BoardGraph } from "../core/board.js";
import { channel } from "./transport.js";

const request = channel(new BoardBuilder());

export function gridBoard(width: number, height: number, layout: "rectangle" | "torus" | "hex" = "rectangle") {
  return request<BoardGraph>({ op: "grid", grid: { width, height }, layout });
}
