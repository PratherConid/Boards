import protobuf from "protobufjs";
import { readCheckpoint } from "../src/ai/checkpoint.js";

// Only the fields needed to exercise ONNX Runtime with a synthetic graph.
// This independent description catches changes to the deployed file format.
const model = protobuf.parse(`
  syntax = "proto3";
  message Model { int64 ir = 1; Graph graph = 7; repeated Op opset = 8; repeated Entry metadata = 14; }
  message Op { int64 version = 2; }
  message Entry { string key = 1; string value = 2; }
  message Graph { repeated Node node = 1; string name = 2; repeated Data init = 5; repeated Port input = 11; repeated Port output = 12; }
  message Node { repeated string input = 1; repeated string output = 2; string op = 4; }
  message Data { repeated int64 dims = 1; int32 dtype = 2; repeated float floats = 4; repeated int64 ints = 7; string name = 8; }
  message Port { string name = 1; Type type = 2; }
  message Type { Tensor tensor = 1; }
  message Tensor { int32 dtype = 1; Shape shape = 2; }
  message Shape { repeated Dim dim = 1; }
  message Dim { int64 size = 1; string var = 2; }
`).root.lookupType("Model");

const spec = {
  format: "boards-model-v3", game: "othello", rulesRevision: 1, encoder: "othello-v1",
  gameConfigMatcher: { width: { kind: "any" }, height: { kind: "any" } },
  network: { kind: "pointwise-v1", width: 1 },
  layout: {
    inputs: {
      vertex: ["own", "opponent", "empty", "legal", "reply", "corner", "edge", "exposed", "exposedDiagonal",
        "ownCornerNeighbor", "opponentCornerNeighbor", "adjacentOwn", "adjacentOpponent", "adjacentEmpty", "quarter", "flipsUpTo12"],
      global: [],
    },
    outputs: { extras: ["finish"], values: ["actor"], ownership: [] },
  },
};

function port(name: string, dtype: number, variable: string, width?: number) {
  const dim = width === undefined ? [{ var: variable }] : [{ var: variable }, { size: width }];
  return { name, type: { tensor: { dtype, shape: { dim } } } };
}

export function testCheckpoint(bias = 0.3, name = "test", channels = 16, gameConfigMatcher: object = spec.gameConfigMatcher) {
  const graph = {
    name: "fixture",
    // The exporter is free to discard unused context and adjacency tensors.
    input: [port("nodes", 1, "N", channels), port("degree", 1, "N", 1),
      port("graph", 7, "N"), port("sizes", 1, "B", 1)],
    output: [port("sites", 1, "N"), port("extras", 1, "B", 1), port("values", 1, "B", 1)],
    init: [
      { name: "axis", dtype: 7, dims: [1], ints: [1] },
      { name: "zero", dtype: 1, floats: [0] },
      { name: "bias", dtype: 1, floats: [bias] },
    ],
    node: [
      { op: "Squeeze", input: ["degree", "axis"], output: ["sites"] },
      { op: "Mul", input: ["sizes", "zero"], output: ["extras"] },
      { op: "Add", input: ["extras", "bias"], output: ["values"] },
    ],
  };
  const metadata = [{ key: "boards", value: JSON.stringify({ ...spec, gameConfigMatcher }) }];
  const bytes = model.encode({ ir: 8, opset: [{ version: 17 }], graph, metadata }).finish();
  return readCheckpoint(bytes, name + ".onnx");
}
