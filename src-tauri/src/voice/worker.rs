//! A short-lived copy of this executable loads the optional native engine.
//! Audio is a bounded stream of PCM bytes, never a file, process argument or log.
use super::{engine, Fault};
use std::{
    io::{Read, Write},
    path::Path,
    process::{self, Stdio},
    time::Duration,
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    process::Command,
    sync::oneshot,
    time::timeout,
};

const FLAG: &str = "--ai-fairy-voice-worker";
const TEXT_LIMIT: usize = 64 * 1024;
pub(super) const MAX_PCM: usize = 60 * 16_000 * 2;

pub(super) fn valid_pcm(bytes: &[u8]) -> bool {
    !bytes.is_empty() && bytes.len() <= MAX_PCM && bytes.len().is_multiple_of(2)
}

fn decode(mut input: impl Read, root: &Path) -> Result<String, Fault> {
    let mut raw = Vec::new();
    (&mut input)
        .take(MAX_PCM as u64 + 1)
        .read_to_end(&mut raw)
        .map_err(|_| Fault::Invalid)?;
    if !valid_pcm(&raw) {
        return Err(Fault::Invalid);
    }
    let samples: Vec<_> = raw
        .as_chunks::<2>()
        .0
        .iter()
        .copied()
        .map(i16::from_le_bytes)
        .collect();
    raw.fill(0);
    engine::recognize(root, &samples)
}

pub(crate) fn run_if_requested() {
    if std::env::args_os().nth(1).as_deref() != Some(std::ffi::OsStr::new(FLAG)) {
        return;
    }
    let result = decode(std::io::stdin().lock(), Path::new("."));
    let status = match result {
        Ok(text) if text.len() <= TEXT_LIMIT => {
            let mut out = std::io::stdout().lock();
            if serde_json::to_writer(&mut out, &text).is_ok() && out.flush().is_ok() {
                0
            } else {
                1
            }
        }
        Err(Fault::Invalid) => 2,
        Err(Fault::Unsupported) => 3,
        _ => 1,
    };
    process::exit(status)
}

pub(super) async fn run(
    root: &Path,
    bytes: &[u8],
    cancel: oneshot::Receiver<()>,
) -> Result<String, Fault> {
    if !valid_pcm(bytes) {
        return Err(Fault::Invalid);
    }
    let mut cmd = Command::new(std::env::current_exe().map_err(|_| Fault::Missing)?);
    cmd.arg(FLAG)
        .env_remove("AI_FAIRY_GLM_API_KEY")
        .env_remove("AI_FAIRY_ZAI_API_KEY")
        .current_dir(root)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    #[cfg(windows)]
    cmd.creation_flags(0x08000000);
    let mut child = cmd.spawn().map_err(|_| Fault::Failed)?;
    let operation = async {
        let mut input = child.stdin.take().ok_or(Fault::Failed)?;
        input.write_all(bytes).await.map_err(|_| Fault::Failed)?;
        drop(input);
        let output = child.stdout.take().ok_or(Fault::Failed)?;
        let mut raw = Vec::new();
        output
            .take((TEXT_LIMIT * 6 + 3) as u64)
            .read_to_end(&mut raw)
            .await
            .map_err(|_| Fault::Failed)?;
        if raw.len() > TEXT_LIMIT * 6 + 2 {
            return Err(Fault::Invalid);
        }
        let status = child.wait().await.map_err(|_| Fault::Failed)?;
        match status.code() {
            Some(0) => serde_json::from_slice::<String>(&raw).map_err(|_| Fault::Invalid),
            Some(2) => Err(Fault::Invalid),
            Some(3) => Err(Fault::Unsupported),
            _ => Err(Fault::Failed),
        }
    };
    let result = tokio::select! {
        biased;
        _ = cancel => Err(Fault::Cancelled),
        response=timeout(Duration::from_secs(45),operation)=>response.unwrap_or(Err(Fault::Timeout)),
    };
    if result.is_err() {
        let _ = child.kill().await;
        let _ = child.wait().await;
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn accepts_only_whole_signed_samples_for_at_most_a_minute() {
        assert!(!valid_pcm(&[]));
        assert!(!valid_pcm(&[0, 1, 2]));
        assert!(valid_pcm(&vec![0; MAX_PCM]));
        assert!(!valid_pcm(&vec![0; MAX_PCM + 2]));
        let dir = tempfile::tempdir().unwrap();
        assert!(decode(&[0, 0][..], dir.path()).is_err());
        assert_eq!(dir.path().read_dir().unwrap().count(), 0);
    }
}
