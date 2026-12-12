//! The socket's lines: JSON-RPC 2.0, one message a line (what packages/shared/src/rpc.ts speaks). A connection says
//! `hello` with the token first; anything else, or a wrong token, ends it. Each request is answered on a thread of
//! its own, so a long poll (`frame`, `activity`) never holds an `act` back. Nothing of a request or its answer is
//! written to this app's log, here or in what answers: `secret.type` carries a value from the vault.

use std::io::{BufRead, BufReader, Write};
use std::os::unix::net::{UnixListener, UnixStream};
use std::sync::{Arc, Mutex};

use serde_json::{json, Value};

/// A request off the wire: `id` is none for a notification (nothing is answered).
#[derive(Debug, PartialEq)]
pub struct Request {
  pub id: Option<Value>,
  pub method: String,
  pub params: Value,
}

pub fn parse(line: &str) -> Option<Request> {
  let v: Value = serde_json::from_str(line).ok()?;
  let method = v.get("method")?.as_str()?.to_string();
  Some(Request { id: v.get("id").filter(|i| !i.is_null()).cloned(), method, params: v.get("params").cloned().unwrap_or(Value::Null) })
}

pub fn result(id: &Value, value: Value) -> String {
  json!({ "jsonrpc": "2.0", "id": id, "result": value }).to_string()
}

/// A refusal: the message starts with its code ("person: …"), as the callers read it.
pub fn error(id: &Value, message: &str) -> String {
  json!({ "jsonrpc": "2.0", "id": id, "error": { "code": -32000, "message": message } }).to_string()
}

/// What answers a connection's requests after its hello.
pub trait Backend: Send + Sync + 'static {
  fn call(&self, method: &str, params: Value) -> Result<Value, String>;
}

/// What hello answers.
pub fn hello() -> Value {
  json!({ "version": super::VERSION, "platform": "darwin" })
}

fn send(out: &Arc<Mutex<UnixStream>>, line: String) {
  let mut w = out.lock().unwrap();
  let _ = w.write_all(line.as_bytes());
  let _ = w.write_all(b"\n");
  let _ = w.flush();
}

/// One connection, until it closes.
pub fn serve(stream: UnixStream, token: &str, backend: Arc<dyn Backend>) {
  let Ok(read) = stream.try_clone() else { return };
  let out = Arc::new(Mutex::new(stream));
  let mut said = false;
  for line in BufReader::new(read).lines() {
    let Ok(line) = line else { break };
    if line.trim().is_empty() {
      continue;
    }
    let Some(req) = parse(&line) else { break };
    if !said {
      let ok = req.method == "hello" && req.params.get("token").and_then(Value::as_str) == Some(token);
      if let Some(id) = &req.id {
        send(&out, if ok { result(id, hello()) } else { error(id, "refused: say hello with the token first") });
      }
      if !ok {
        break;
      }
      said = true;
      continue;
    }
    let Some(id) = req.id else { continue };
    let (out, backend) = (out.clone(), backend.clone());
    std::thread::spawn(move || {
      let line = match backend.call(&req.method, req.params) {
        Ok(v) => result(&id, v),
        Err(e) => error(&id, &e),
      };
      send(&out, line);
    });
  }
  let _ = out.lock().unwrap().shutdown(std::net::Shutdown::Both);
}

/// Accepts connections until the listener closes: a thread each.
pub fn listen(listener: UnixListener, token: String, backend: Arc<dyn Backend>) {
  for stream in listener.incoming() {
    let Ok(stream) = stream else { break };
    let (token, backend) = (token.clone(), backend.clone());
    std::thread::spawn(move || serve(stream, &token, backend));
  }
}

#[cfg(test)]
mod tests {
  use super::*;
  use std::time::Duration;

  struct Echo;
  impl Backend for Echo {
    fn call(&self, method: &str, params: Value) -> Result<Value, String> {
      match method {
        "slow" => {
          std::thread::sleep(Duration::from_millis(300));
          Ok(json!("slow"))
        }
        "no" => Err("person: the person is using Mail".into()),
        _ => Ok(json!({ "method": method, "params": params })),
      }
    }
  }

  fn server() -> (std::path::PathBuf, std::path::PathBuf) {
    let dir = std::env::temp_dir().join(format!("pc-rpc-{}-{:?}", std::process::id(), std::thread::current().id()).replace(['(', ')'], ""));
    std::fs::create_dir_all(&dir).unwrap();
    let path = dir.join("s");
    let _ = std::fs::remove_file(&path);
    let listener = UnixListener::bind(&path).unwrap();
    std::thread::spawn(move || listen(listener, "secret".into(), Arc::new(Echo)));
    (dir, path)
  }

  fn ask(s: &mut UnixStream, r: &mut BufReader<UnixStream>, line: &str) -> Option<Value> {
    // A dropped line refuses the write or gives nothing back: both are "no answer".
    if s.write_all(line.as_bytes()).and_then(|_| s.write_all(b"\n")).is_err() {
      return None;
    }
    let mut out = String::new();
    (r.read_line(&mut out).ok()? > 0).then(|| serde_json::from_str(&out).unwrap())
  }

  #[test]
  fn parses_a_request_and_writes_answers() {
    assert_eq!(parse(r#"{"jsonrpc":"2.0","id":7,"method":"tree","params":{"app":"x"}}"#), Some(Request { id: Some(json!(7)), method: "tree".into(), params: json!({ "app": "x" }) }));
    assert_eq!(parse(r#"{"jsonrpc":"2.0","method":"note"}"#), Some(Request { id: None, method: "note".into(), params: Value::Null }));
    assert_eq!(parse("not json"), None);
    assert_eq!(result(&json!(1), json!(null)), r#"{"id":1,"jsonrpc":"2.0","result":null}"#);
    let e: Value = serde_json::from_str(&error(&json!("a"), "stale: take a new tree")).unwrap();
    assert_eq!(e["error"]["message"], "stale: take a new tree");
  }

  #[test]
  fn answers_only_after_hello_with_the_token() {
    let (dir, path) = server();
    // No hello: the line is dropped after the refusal.
    let mut s = UnixStream::connect(&path).unwrap();
    let mut r = BufReader::new(s.try_clone().unwrap());
    let a = ask(&mut s, &mut r, r#"{"jsonrpc":"2.0","id":1,"method":"status"}"#).unwrap();
    assert!(a["error"]["message"].as_str().unwrap().starts_with("refused"));
    assert!(ask(&mut s, &mut r, r#"{"jsonrpc":"2.0","id":2,"method":"status"}"#).is_none());
    // A wrong token: the same.
    let mut s = UnixStream::connect(&path).unwrap();
    let mut r = BufReader::new(s.try_clone().unwrap());
    let a = ask(&mut s, &mut r, r#"{"jsonrpc":"2.0","id":1,"method":"hello","params":{"token":"wrong"}}"#).unwrap();
    assert!(a.get("error").is_some());
    assert!(ask(&mut s, &mut r, r#"{"jsonrpc":"2.0","id":2,"method":"status"}"#).is_none());
    // The token: calls are answered, refusals keep their code, and a slow call does not hold the next one back.
    let mut s = UnixStream::connect(&path).unwrap();
    let mut r = BufReader::new(s.try_clone().unwrap());
    let a = ask(&mut s, &mut r, r#"{"jsonrpc":"2.0","id":1,"method":"hello","params":{"token":"secret"}}"#).unwrap();
    assert_eq!(a["result"], json!({ "version": 3, "platform": "darwin" }));
    let a = ask(&mut s, &mut r, r#"{"jsonrpc":"2.0","id":2,"method":"no"}"#).unwrap();
    assert_eq!(a["error"]["message"], "person: the person is using Mail");
    s.write_all(b"{\"jsonrpc\":\"2.0\",\"id\":3,\"method\":\"slow\"}\n").unwrap();
    let a = ask(&mut s, &mut r, r#"{"jsonrpc":"2.0","id":4,"method":"status","params":{"x":1}}"#).unwrap();
    assert_eq!(a["id"], 4);
    assert_eq!(a["result"]["params"], json!({ "x": 1 }));
    let mut out = String::new();
    r.read_line(&mut out).unwrap();
    assert_eq!(serde_json::from_str::<Value>(&out).unwrap()["result"], "slow");
    let _ = std::fs::remove_dir_all(dir);
  }
}
