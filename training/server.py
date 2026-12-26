"""One ONNX runtime for the lifetime of a Boards server."""

import argparse
import io
import struct
import sys
import traceback
from concurrent.futures import ThreadPoolExecutor
from contextlib import redirect_stdout
from threading import Lock

from runtime import configure

if __name__ == "__main__":
    configure()

from serve import BatchModel, OnnxRuntime


# A request identifies one exchange and one resident slot. Only the host
# chooses the slots and it never replaces one during a forward pass.
REQUEST = struct.Struct("<QQcQ")
REPLY = struct.Struct("<Q?Q")


class Models:
    def __init__(self, runtime):
        self.runtime = runtime
        self.slots = {}

    def execute(self, slot, op, data):
        if op == b"R":
            return self.runtime.device.encode()
        if op == b"L":
            self.slots.pop(slot, None)  # Release old weights before allocating new ones.
            model = BatchModel(self.runtime.load(data), self.runtime.device)
            self.slots[slot] = model
            return model.manifest()
        if op == b"P":
            return self.slots[slot].evaluate(io.BytesIO(data))
        raise ValueError("Unknown inference operation")


def serve(source, sink, execute, concurrency):
    writing = Lock()

    def respond(ticket, slot, op, data):
        try:
            result = execute(slot, op, data)
            success = True
        except Exception:
            traceback.print_exc()
            result, success = b"", False
        # A slow forward pass must not hold up replies for the other lane.
        with writing:
            sink.write(REPLY.pack(ticket, success, len(result)))
            sink.write(result)
            sink.flush()

    with ThreadPoolExecutor(max_workers=concurrency) as workers:
        while header := source.read(REQUEST.size):
            ticket, slot, op, size = REQUEST.unpack(header)
            payload = source.read(size)
            if len(payload) != size:
                raise EOFError("Incomplete inference request")
            workers.submit(respond, ticket, slot, op, payload)
            del payload


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--device", required=True)
    parser.add_argument("--concurrency", type=int, required=True)
    args = parser.parse_args()
    # Keep provider diagnostics away from the binary reply stream.
    output = sys.stdout.buffer
    with redirect_stdout(sys.stderr):
        models = Models(OnnxRuntime(args.device, disable_tf32=True, concurrent=args.concurrency > 1))
        serve(sys.stdin.buffer, output, models.execute, args.concurrency)
