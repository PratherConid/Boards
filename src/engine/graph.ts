import { BoardBuilder } from "#engine";
import { boardChannel } from "./transport.js";

const request = boardChannel(new BoardBuilder());

export function gridBoard(width: number, height: number, layout: "rectangle" | "torus" | "hex" = "rectangle") {
  return request("grid", { grid: { width, height }, layout });
}
