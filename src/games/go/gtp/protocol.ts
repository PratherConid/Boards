import type { EngineProcess } from "../../../server/external-engines/process.js";

/** GTP v2: numbered commands, a success or error marker and a blank line.
 * Engine error text can contain private paths, so keep it in server logs. */
export class Gtp {
  private sequence = 0;
  constructor(private readonly stream: Pick<EngineProcess, "exchange">) {}

  async command(command: string, rejection?: (detail: string) => string) {
    const id = ++this.sequence;
    const reply = await this.stream.exchange(`${id} ${command}`, "\n\n");
    const match = /^([=?])(\d+)(?:\s([\s\S]*))?$/.exec(reply);
    if (!match || Number(match[2]) !== id) throw new Error("Malformed or out-of-order GTP response.");
    const answer = match[3]?.trim() ?? "";
    if (match[1] === "?") {
      const name = command.split(" ")[0];
      console.warn(`GTP ${name} failed.`, answer.slice(0, 1024));
      throw new Error(rejection?.(answer) ?? `The engine rejected GTP command ${name}. Check the installation and game settings.`);
    }
    return answer;
  }
}
