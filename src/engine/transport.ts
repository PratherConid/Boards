import { Engine } from "#engine";

/** The native addon and WebAssembly module implement the same synchronous message protocol. */
export function channel(engine = new Engine()) {
  return <T>(request: object): T => {
    const reply = JSON.parse(engine.request(JSON.stringify(request))) as { Ok: T } | { Err: string };
    if ("Err" in reply) throw new Error(reply.Err);
    return reply.Ok;
  };
}
