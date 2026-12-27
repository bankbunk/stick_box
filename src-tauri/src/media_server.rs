use std::collections::HashMap;
use std::io::ErrorKind;
use std::path::PathBuf;
use std::sync::{Arc, RwLock};
use std::time::Duration;

use tokio::fs::File;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncSeekExt, AsyncWriteExt, BufReader, SeekFrom};
use tokio::net::{TcpListener, TcpStream};
use tokio::time::timeout;
use uuid::Uuid;

const HEADER_READ_TIMEOUT: Duration = Duration::from_secs(10);
const MAX_HEADER_LINES: usize = 64;
const MAX_LINE_BYTES: usize = 8192;

#[derive(Debug, Clone)]
struct RegisteredFile {
    path: PathBuf,
    mime: &'static str,
}

#[derive(Clone)]
pub struct MediaServer {
    port: u16,
    token: String,
    routes: Arc<RwLock<HashMap<String, RegisteredFile>>>,
}

impl MediaServer {
    pub async fn start() -> Result<Self, String> {
        let listener = TcpListener::bind(("127.0.0.1", 0))
            .await
            .map_err(|e| format!("Failed to bind local media server: {e}"))?;
        let port = listener
            .local_addr()
            .map_err(|e| format!("Failed to read media server addr: {e}"))?
            .port();
        let token = Uuid::new_v4().simple().to_string();
        let routes: Arc<RwLock<HashMap<String, RegisteredFile>>> =
            Arc::new(RwLock::new(HashMap::new()));

        let server = Self {
            port,
            token: token.clone(),
            routes: routes.clone(),
        };

        tokio::spawn(async move {
            loop {
                let Ok((stream, _)) = listener.accept().await else {
                    continue;
                };
                let routes_clone = routes.clone();
                let token_clone = token.clone();
                tokio::spawn(async move {
                    let _ = handle_connection(stream, routes_clone, &token_clone).await;
                });
            }
        });

        Ok(server)
    }

    #[cfg_attr(not(test), allow(dead_code))]
    pub fn port(&self) -> u16 {
        self.port
    }

    pub fn register_file(&self, id: &str, path: PathBuf, mime: &'static str) -> String {
        let safe_id = sanitize_route_id(id);
        if let Ok(mut map) = self.routes.write() {
            map.insert(safe_id.clone(), RegisteredFile { path, mime });
        }
        format!("http://127.0.0.1:{}/m/{}/{}", self.port, self.token, safe_id)
    }

    pub fn unregister(&self, id: &str) {
        let safe_id = sanitize_route_id(id);
        if let Ok(mut map) = self.routes.write() {
            map.remove(&safe_id);
        }
    }

    pub fn unregister_prefix(&self, prefix: &str) {
        let safe_prefix = sanitize_route_id(prefix);
        if let Ok(mut map) = self.routes.write() {
            map.retain(|k, _| !k.starts_with(&safe_prefix));
        }
    }
}

fn sanitize_route_id(id: &str) -> String {
    id.chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' || c == '.' {
                c
            } else {
                '_'
            }
        })
        .collect()
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RangeParse {
    None,
    Range { start: u64, end: u64 },
    Unsatisfiable,
}

pub fn parse_byte_range(header_val: &str, total_len: u64) -> RangeParse {
    let trimmed = header_val.trim();
    let Some(spec) = trimmed.strip_prefix("bytes=") else {
        return RangeParse::None;
    };
    // Only single byte-range is needed for media playback; take first range.
    let first = spec.split(',').next().unwrap_or("").trim();
    let Some((start_s, end_s)) = first.split_once('-') else {
        return RangeParse::Unsatisfiable;
    };

    if total_len == 0 {
        return RangeParse::Unsatisfiable;
    }

    let start_s = start_s.trim();
    let end_s = end_s.trim();

    if start_s.is_empty() {
        // Suffix range: bytes=-N
        let Ok(suffix) = end_s.parse::<u64>() else {
            return RangeParse::Unsatisfiable;
        };
        if suffix == 0 {
            return RangeParse::Unsatisfiable;
        }
        let start = total_len.saturating_sub(suffix);
        return RangeParse::Range {
            start,
            end: total_len - 1,
        };
    }

    let Ok(start) = start_s.parse::<u64>() else {
        return RangeParse::Unsatisfiable;
    };
    if start >= total_len {
        return RangeParse::Unsatisfiable;
    }

    let end = if end_s.is_empty() {
        total_len - 1
    } else {
        match end_s.parse::<u64>() {
            Ok(e) if e >= start => e.min(total_len - 1),
            _ => return RangeParse::Unsatisfiable,
        }
    };

    RangeParse::Range { start, end }
}

fn is_benign_disconnect(err: &std::io::Error) -> bool {
    matches!(
        err.kind(),
        ErrorKind::BrokenPipe
            | ErrorKind::ConnectionReset
            | ErrorKind::ConnectionAborted
            | ErrorKind::UnexpectedEof
    )
}

async fn handle_connection(
    stream: TcpStream,
    routes: Arc<RwLock<HashMap<String, RegisteredFile>>>,
    expected_token: &str,
) -> Result<(), std::io::Error> {
    let _ = stream.set_nodelay(true);
    let mut reader = BufReader::new(stream);

    // Read request line with timeout and length guard
    let mut req_line = String::new();
    let n = match timeout(HEADER_READ_TIMEOUT, reader.read_line(&mut req_line)).await {
        Ok(Ok(n)) => n,
        _ => return Ok(()),
    };
    if n == 0 || req_line.len() > MAX_LINE_BYTES {
        return Ok(());
    }

    let mut parts = req_line.split_whitespace();
    let method = parts.next().unwrap_or("");
    let raw_target = parts.next().unwrap_or("");

    // Read headers with timeout, line-count cap, and length guard
    let mut range_header: Option<String> = None;
    for _ in 0..MAX_HEADER_LINES {
        let mut line = String::new();
        let read = match timeout(HEADER_READ_TIMEOUT, reader.read_line(&mut line)).await {
            Ok(Ok(r)) => r,
            _ => return Ok(()),
        };
        if read == 0 || line == "\r\n" || line == "\n" {
            break;
        }
        if line.len() > MAX_LINE_BYTES {
            return Ok(());
        }
        if let Some((k, v)) = line.split_once(':') {
            if k.trim().eq_ignore_ascii_case("range") {
                range_header = Some(v.trim().to_string());
            }
        }
    }

    let mut stream = reader.into_inner();

    if method == "OPTIONS" {
        let resp = concat!(
            "HTTP/1.1 204 No Content\r\n",
            "Access-Control-Allow-Origin: *\r\n",
            "Access-Control-Allow-Methods: GET, HEAD, OPTIONS\r\n",
            "Access-Control-Allow-Headers: Range\r\n",
            "Access-Control-Expose-Headers: Content-Range, Accept-Ranges, Content-Length\r\n",
            "Connection: close\r\n\r\n"
        );
        let _ = stream.write_all(resp.as_bytes()).await;
        return Ok(());
    }

    if method != "GET" && method != "HEAD" {
        let resp = "HTTP/1.1 405 Method Not Allowed\r\nConnection: close\r\nContent-Length: 0\r\n\r\n";
        let _ = stream.write_all(resp.as_bytes()).await;
        return Ok(());
    }

    // Strip query string (?v=...) and match /m/<token>/<id>
    let path_only = raw_target.split('?').next().unwrap_or("");
    let expected_prefix = format!("/m/{expected_token}/");
    let Some(id) = path_only.strip_prefix(&expected_prefix) else {
        let resp = "HTTP/1.1 404 Not Found\r\nAccess-Control-Allow-Origin: *\r\nConnection: close\r\nContent-Length: 0\r\n\r\n";
        let _ = stream.write_all(resp.as_bytes()).await;
        return Ok(());
    };

    let entry = routes
        .read()
        .ok()
        .and_then(|map| map.get(id).cloned());

    let Some(reg) = entry else {
        let resp = "HTTP/1.1 404 Not Found\r\nAccess-Control-Allow-Origin: *\r\nConnection: close\r\nContent-Length: 0\r\n\r\n";
        let _ = stream.write_all(resp.as_bytes()).await;
        return Ok(());
    };

    let Ok(mut file) = File::open(&reg.path).await else {
        let resp = "HTTP/1.1 404 Not Found\r\nAccess-Control-Allow-Origin: *\r\nConnection: close\r\nContent-Length: 0\r\n\r\n";
        let _ = stream.write_all(resp.as_bytes()).await;
        return Ok(());
    };

    let total_len = file.metadata().await?.len();

    let (status_line, start, end, content_range_hdr) = match range_header.as_deref() {
        Some(hdr) => match parse_byte_range(hdr, total_len) {
            RangeParse::Range { start, end } => (
                "HTTP/1.1 206 Partial Content",
                start,
                end,
                Some(format!("Content-Range: bytes {start}-{end}/{total_len}\r\n")),
            ),
            RangeParse::Unsatisfiable => {
                let resp = format!(
                    "HTTP/1.1 416 Range Not Satisfiable\r\n\
                     Content-Range: bytes */{total_len}\r\n\
                     Access-Control-Allow-Origin: *\r\n\
                     Connection: close\r\n\
                     Content-Length: 0\r\n\r\n"
                );
                let _ = stream.write_all(resp.as_bytes()).await;
                return Ok(());
            }
            RangeParse::None => (
                "HTTP/1.1 200 OK",
                0,
                total_len.saturating_sub(1),
                None,
            ),
        },
        None => (
            "HTTP/1.1 200 OK",
            0,
            total_len.saturating_sub(1),
            None,
        ),
    };

    let content_len = if total_len == 0 {
        0
    } else {
        end.saturating_sub(start) + 1
    };

    let mut header = format!(
        "{status_line}\r\n\
         Content-Type: {}\r\n\
         Content-Length: {content_len}\r\n\
         Accept-Ranges: bytes\r\n\
         Cache-Control: private, max-age=3600\r\n\
         Access-Control-Allow-Origin: *\r\n\
         Access-Control-Expose-Headers: Content-Range, Accept-Ranges, Content-Length\r\n\
         Connection: close\r\n",
        reg.mime
    );
    if let Some(cr) = content_range_hdr {
        header.push_str(&cr);
    }
    header.push_str("\r\n");

    if let Err(e) = stream.write_all(header.as_bytes()).await {
        if is_benign_disconnect(&e) {
            return Ok(());
        }
        return Err(e);
    }

    if method == "HEAD" || content_len == 0 {
        return Ok(());
    }

    if start > 0 {
        file.seek(SeekFrom::Start(start)).await?;
    }

    let mut remaining = content_len;
    let mut buf = vec![0u8; 64 * 1024];
    while remaining > 0 {
        let to_read = (remaining as usize).min(buf.len());
        let n = file.read(&mut buf[..to_read]).await?;
        if n == 0 {
            break;
        }
        if let Err(e) = stream.write_all(&buf[..n]).await {
            if is_benign_disconnect(&e) {
                return Ok(());
            }
            return Err(e);
        }
        remaining -= n as u64;
    }

    let _ = stream.flush().await;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_parse_byte_range() {
        assert_eq!(
            parse_byte_range("bytes=0-1023", 4096),
            RangeParse::Range { start: 0, end: 1023 }
        );
        assert_eq!(
            parse_byte_range("bytes=100-", 4096),
            RangeParse::Range { start: 100, end: 4095 }
        );
        assert_eq!(
            parse_byte_range("bytes=-500", 4096),
            RangeParse::Range { start: 3596, end: 4095 }
        );
        assert_eq!(
            parse_byte_range("bytes=0-99999", 4096),
            RangeParse::Range { start: 0, end: 4095 }
        );
        assert_eq!(
            parse_byte_range("bytes=4096-5000", 4096),
            RangeParse::Unsatisfiable
        );
        assert_eq!(
            parse_byte_range("bytes=500-100", 4096),
            RangeParse::Unsatisfiable
        );
        assert_eq!(parse_byte_range("items=0-5", 4096), RangeParse::None);
    }

    #[tokio::test]
    async fn test_range_206_loopback_roundtrip() {
        let tmp = std::env::temp_dir().join(format!("stickbox_srv_{}.bin", Uuid::new_v4()));
        let payload: Vec<u8> = (0..1024).map(|i| (i % 251) as u8).collect();
        tokio::fs::write(&tmp, &payload).await.unwrap();

        let server = MediaServer::start().await.unwrap();
        let url = server.register_file("clip1", tmp.clone(), "video/mp4");
        let path_part = url
            .split_once(&format!("127.0.0.1:{}", server.port()))
            .unwrap()
            .1;

        let mut conn = TcpStream::connect(("127.0.0.1", server.port()))
            .await
            .unwrap();
        let req = format!(
            "GET {path_part}?v=123 HTTP/1.1\r\nHost: 127.0.0.1\r\nRange: bytes=100-199\r\n\r\n"
        );
        conn.write_all(req.as_bytes()).await.unwrap();

        let mut resp = Vec::new();
        conn.read_to_end(&mut resp).await.unwrap();
        let split = resp.windows(4).position(|w| w == b"\r\n\r\n").unwrap();
        let headers = std::str::from_utf8(&resp[..split]).unwrap();
        let body = &resp[split + 4..];

        assert!(headers.starts_with("HTTP/1.1 206 Partial Content"));
        assert!(headers.contains("Content-Range: bytes 100-199/1024"));
        assert!(headers.contains("Access-Control-Allow-Origin: *"));
        assert_eq!(body, &payload[100..200]);

        let _ = tokio::fs::remove_file(&tmp).await;
    }
}
