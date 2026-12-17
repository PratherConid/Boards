//! Only the public interface of ONNX ModelProto is needed for discovery.
//! Protobuf skips the parameter payloads. ONNX Runtime loads and runs the graph.
use super::Contract;
use crate::Result;
use prost::Message;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

#[derive(Message)]
struct Model {
    #[prost(message, optional, tag = "7")]
    graph: Option<Graph>,
    #[prost(message, repeated, tag = "14")]
    metadata: Vec<Entry>,
}
#[derive(Message)]
struct Entry {
    #[prost(string, tag = "1")]
    key: String,
    #[prost(string, tag = "2")]
    value: String,
}
#[derive(Message)]
struct Graph {
    #[prost(message, repeated, tag = "5")]
    initializers: Vec<Initializer>,
    #[prost(message, repeated, tag = "11")]
    inputs: Vec<Port>,
    #[prost(message, repeated, tag = "12")]
    outputs: Vec<Port>,
}
#[derive(Message)]
struct Initializer {
    #[prost(int32, tag = "14")]
    location: i32,
}
#[derive(Message)]
struct Port {
    #[prost(string, tag = "1")]
    name: String,
    #[prost(message, optional, tag = "2")]
    kind: Option<Type>,
}
#[derive(Message)]
struct Type {
    #[prost(message, optional, tag = "1")]
    tensor: Option<Tensor>,
}
#[derive(Message)]
struct Tensor {
    #[prost(int32, tag = "1")]
    element: i32,
    #[prost(message, optional, tag = "2")]
    shape: Option<Shape>,
}
#[derive(Message)]
struct Shape {
    #[prost(message, repeated, tag = "1")]
    dimensions: Vec<Dimension>,
}
#[derive(Message)]
struct Dimension {
    #[prost(int64, optional, tag = "1")]
    size: Option<i64>,
}

const FLOAT: i32 = 1;
const INT64: i32 = 7;

fn check(ports: &[Port], expected: &[(&str, i32, Option<usize>)]) -> Result<()> {
    if ports.len() != expected.len() {
        return Err("Unexpected ONNX input or output count.".into());
    }
    for &(name, element, width) in expected {
        let tensor = ports
            .iter()
            .find(|p| p.name == name)
            .and_then(|p| p.kind.as_ref()?.tensor.as_ref())
            .filter(|t| t.element == element)
            .and_then(|t| t.shape.as_ref())
            .ok_or_else(|| format!("Missing or invalid ONNX tensor '{name}'."))?;
        let shape = &tensor.dimensions;
        if shape.len() != 1 + usize::from(width.is_some())
            || shape[0].size.is_some()
            || shape.get(1).and_then(|d| d.size) != width.map(|n| n as i64)
        {
            return Err(format!("Incompatible ONNX shape for '{name}'."));
        }
    }
    Ok(())
}

pub fn inspect(bytes: &[u8]) -> Result<Value> {
    let model = Model::decode(bytes).map_err(|_| "Invalid ONNX model.")?;
    let graph = model.graph.ok_or("Missing ONNX graph.")?;
    if graph.initializers.iter().any(|v| v.location != 0) {
        return Err("Choose a self-contained ONNX file.".into());
    }
    let mut metadata = model.metadata.iter().filter(|e| e.key == "boards");
    let header = metadata
        .next()
        .ok_or("Missing Boards metadata in ONNX model.")?;
    if metadata.next().is_some() {
        return Err("Ambiguous Boards model metadata.".into());
    }
    let spec: Value =
        serde_json::from_str(&header.value).map_err(|_| "Invalid Boards metadata.")?;
    let contract = Contract::read(spec.clone())?;
    let layout = &contract.layout;
    check(
        &graph.inputs,
        &[
            ("nodes", FLOAT, Some(layout.vertex.len())),
            ("context", FLOAT, Some(layout.global.len())),
            ("sources", INT64, None),
            ("targets", INT64, None),
            ("degree", FLOAT, Some(1)),
            ("graph", INT64, None),
            ("sizes", FLOAT, Some(1)),
        ],
    )?;
    check(
        &graph.outputs,
        &[
            ("sites", FLOAT, None),
            ("extras", FLOAT, Some(layout.extras.len())),
            ("values", FLOAT, Some(layout.values.len())),
        ],
    )?;
    Ok(json!({
        "id":format!("{:x}",Sha256::digest(bytes)), "game":contract.game,
        "keys":contract.keys(), "encoder":contract.encoder, "spec":spec,
    }))
}
