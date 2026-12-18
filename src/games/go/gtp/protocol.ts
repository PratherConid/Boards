import type { EngineProcess } from "../../../server/external-engines/process.js";

/** GTP v2: numbered commands, a success or error marker and a blank line.
 * Engine error text can contain private paths, so keep it in server logs. */
export class Gtp {
  private sequence = 0;
  constructor(private readonly stream: Pick<EngineProcess, "exchange">) {}

  async command(command: string, rejection?: (detail: string) => string) {
    let answer = "";
    await this.lines(command, part => {
      if (answer.length + part.length > 65536) throw new Error("Unexpected GTP response size.");
      answer += (answer ? "\n" : "") + part;
    }, rejection);
    return answer.trim();
  }

  async lines(command: string, receive: (line: string, stop: () => void) => void, rejection?: (detail: string) => string) {
    const id = ++this.sequence;
    let header = true, stopping = false;
    await this.stream.exchange(`${id} ${command}`, (line, send) => {
      if (header) {
        const match = /^([=?])(\d+)(?:\s(.*))?$/.exec(line);
        if (!match || Number(match[2]) !== id) throw new Error("Malformed or out-of-order GTP response.");
        header = false;
        line = match[3]?.trim() ?? "";
        if (match[1] === "?") {
          const name = command.split(" ")[0];
          console.warn(`GTP ${name} failed.`, line.slice(0, 1024));
          throw new Error(rejection?.(line) ?? `The engine rejected GTP command ${name}. Check the installation and game settings.`);
        }
        if (!line) return false;
      }
      if (!line) return true;
      if (!stopping) receive(line, () => {
        if (!stopping) send("");
        stopping = true;
      });
      return false;
    });
  }
}
