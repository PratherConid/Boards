//! Binary framing for the resident ONNX process.
use crate::{
    ai::connection::{self, Protocol},
    Result,
};
use std::io::{self, BufRead, Write};

pub(super) struct Request {
    slot: u64,
    op: u8,
    data: Vec<u8>,
}

pub(super) struct Inference;

impl Protocol for Inference {
    const NAME: &'static str = "Inference worker";
    type Request = Request;
    type Reply = Vec<u8>;
    type Expected = usize;

    fn write(out: &mut impl Write, ticket: u64, request: Request) -> io::Result<()> {
        let mut header = [0; 25];
        header[..8].copy_from_slice(&ticket.to_le_bytes());
        header[8..16].copy_from_slice(&request.slot.to_le_bytes());
        header[16] = request.op;
        header[17..].copy_from_slice(&(request.data.len() as u64).to_le_bytes());
        out.write_all(&header)?;
        out.write_all(&request.data)
    }

    fn read(
        input: &mut impl BufRead,
        expected: impl Fn(u64) -> Result<usize>,
    ) -> Result<(u64, Result<Self::Reply>)> {
        let mut header = [0; 17];
        input
            .read_exact(&mut header)
            .map_err(|e| format!("Inference worker stopped: {e}"))?;
        let ticket = u64::from_le_bytes(header[..8].try_into().unwrap());
        let size = u64::from_le_bytes(header[9..].try_into().unwrap());
        let limit = match header[8] {
            0 => 0,
            1 => expected(ticket)?,
            _ => return Err("Invalid inference reply status.".into()),
        };
        if size > limit as u64 {
            return Err("Oversized inference reply.".into());
        }
        let mut data = vec![0; size as usize];
        input
            .read_exact(&mut data)
            .map_err(|e| format!("Incomplete inference reply: {e}"))?;
        let result = if header[8] == 1 {
            Ok(data)
        } else {
            Err("Inference operation failed. See Python diagnostics.".into())
        };
        Ok((ticket, result))
    }
}

pub(super) type Connection = connection::Connection<Inference>;

impl Connection {
    pub(super) fn call(&self, op: u8, slot: u64, data: Vec<u8>, limit: usize) -> Result<Vec<u8>> {
        futures::executor::block_on(self.request(Request { slot, op, data }, limit))
    }
}
