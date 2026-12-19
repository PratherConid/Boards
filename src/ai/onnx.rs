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

fn check(ports: &[Port], expected: &[super::ports::Tensor]) -> Result<()> {
    let mut matched = 0;
    for port in expected {
        let name = &port.name;
        let element = match port.dtype.as_str() {
            "int64" => INT64,
            "float32" => FLOAT,
            _ => return Err(format!("Unknown tensor type for {name}.")),
        };
        let dims = &port.dims;
        if port.optional && !ports.iter().any(|p| &p.name == name) {
            continue;
        }
        matched += 1;
        let tensor = ports
            .iter()
            .find(|p| &p.name == name)
            .and_then(|p| p.kind.as_ref()?.tensor.as_ref())
            .filter(|t| t.element == element)
            .and_then(|t| t.shape.as_ref())
            .ok_or_else(|| format!("Missing or invalid ONNX tensor '{name}'."))?;
        let shape = &tensor.dimensions;
        if shape.len() != 1 + dims.len()
            || shape[0].size.is_some()
            || shape[1..]
                .iter()
                .zip(dims)
                .any(|(d, &size)| d.size != Some(size as i64))
        {
            return Err(format!("Incompatible ONNX shape for '{name}'."));
        }
    }
    if matched != ports.len() {
        return Err("Unexpected or duplicate ONNX tensor.".into());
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
    let ports = super::ports::Ports::new(&contract)?;
    check(&graph.inputs, &ports.inputs)?;
    check(&graph.outputs, &ports.outputs)?;
    let mut info = json!({
        "inputs": ports.inputs.iter().filter(|port|graph.inputs.iter().any(|p|p.name==port.name)).collect::<Vec<_>>(),
        "id":format!("{:x}",Sha256::digest(bytes)), "game":contract.game,
        "keys":contract.keys(), "encoder":contract.encoder, "spec":spec,
    });
    if let Some(grid) = contract.grid {
        info["grid"] = json!(grid);
    }
    // Training provenance is advisory. Keep it out of model matching and the
    // application catalog, but expose it to the offline inspector.
    #[cfg(feature = "training")]
    if let Some(extra) = model.metadata.iter().find(|e| e.key == "boards.training") {
        info["training"] =
            serde_json::from_str(&extra.value).map_err(|_| "Invalid training metadata.")?;
    }
    Ok(info)
}
