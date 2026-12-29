//! Type 2 AppImage = the pinned runtime followed by one SquashFS v4 image.
//! No external packager or shell is invoked on the author's machine.
use super::{CANCELLED, INVALID, IO};
use backhand::{
    compression::Compressor, FilesystemCompressor, FilesystemReader, FilesystemWriter, InnerNode,
    NodeHeader,
};
use std::{
    fs::File,
    io::{self, BufReader, Read, Seek, Write},
    path::Path,
};

pub(super) struct Entry<'a> {
    name: &'static str,
    mode: u16,
    source: Source<'a>,
}
enum Source<'a> {
    Bytes(&'a [u8]),
    File(&'a Path),
}
impl<'a> Entry<'a> {
    pub(super) fn bytes(name: &'static str, mode: u16, bytes: &'a [u8]) -> Self {
        Self {
            name,
            mode,
            source: Source::Bytes(bytes),
        }
    }

    pub(super) fn resource(name: &'static str, path: &'a Path) -> Self {
        Self {
            name,
            mode: 0o644,
            source: Source::File(path),
        }
    }

    fn reader(&self) -> Result<Box<dyn Read + 'a>, &'static str> {
        match self.source {
            Source::Bytes(data) => Ok(Box::new(data)),
            Source::File(path) => Ok(Box::new(File::open(path).map_err(|_| IO)?)),
        }
    }
}

// Media may span hundreds of MB. Check for cancellation at every compressed
// block and verify by streaming, without allocating a second payload.
struct Guard<'a> {
    reader: Box<dyn Read + 'a>,
    cancelled: &'a dyn Fn() -> bool,
}
impl Read for Guard<'_> {
    fn read(&mut self, data: &mut [u8]) -> io::Result<usize> {
        if (self.cancelled)() {
            return Err(io::Error::other(CANCELLED));
        }
        self.reader.read(data)
    }
}

pub(super) fn write(
    image: &mut File,
    runtime: &[u8],
    entries: &[Entry<'_>],
    cancelled: &impl Fn() -> bool,
) -> Result<(), &'static str> {
    let mut fs = FilesystemWriter::default();
    fs.set_root_mode(0o755);
    fs.set_compressor(FilesystemCompressor::new(Compressor::Gzip, None).map_err(|_| INVALID)?);
    for name in ["usr/bin", "usr/share/fairy-solo"] {
        fs.push_dir_all(name, NodeHeader::new(0o755, 0, 0, 0))
            .map_err(|_| IO)?;
    }
    for entry in entries {
        let guard = Guard {
            reader: entry.reader()?,
            cancelled,
        };
        fs.push_file(guard, entry.name, NodeHeader::new(entry.mode, 0, 0, 0))
            .map_err(|_| IO)?;
    }
    image.write_all(runtime).map_err(|_| IO)?;
    fs.write_with_offset(&mut *image, runtime.len() as u64)
        .map_err(|_| if cancelled() { CANCELLED } else { IO })?;
    image.sync_all().map_err(|_| IO)
}

fn same(
    mut actual: impl Read,
    mut expected: impl Read,
    cancelled: &impl Fn() -> bool,
) -> Result<(), &'static str> {
    let mut left = vec![0; 64 * 1024];
    let mut right = vec![0; left.len()];
    loop {
        if cancelled() {
            return Err(CANCELLED);
        }
        let n = expected.read(&mut left).map_err(|_| IO)?;
        if n == 0 {
            return if actual.read(&mut right[..1]).map_err(|_| IO)? == 0 {
                Ok(())
            } else {
                Err(INVALID)
            };
        }
        actual.read_exact(&mut right[..n]).map_err(|_| INVALID)?;
        if left[..n] != right[..n] {
            return Err(INVALID);
        }
    }
}

pub(super) fn verify(
    image: &mut File,
    runtime: &[u8],
    entries: &[Entry<'_>],
    cancelled: &impl Fn() -> bool,
) -> Result<(), &'static str> {
    image.rewind().map_err(|_| IO)?;
    let offset = runtime.len() as u64;
    same((&mut *image).take(offset), runtime, cancelled)?;
    let fs = FilesystemReader::from_reader_with_offset(BufReader::new(image), offset)
        .map_err(|_| INVALID)?;
    if fs
        .files()
        .filter(|n| !matches!(n.inner, InnerNode::Dir(_)))
        .count()
        != entries.len()
    {
        return Err(INVALID);
    }
    for entry in entries {
        let fullpath = Path::new("/").join(entry.name);
        let node = fs.files().find(|n| n.fullpath == fullpath).ok_or(INVALID)?;
        let InnerNode::File(file) = &node.inner else {
            return Err(INVALID);
        };
        if node.header.permissions != entry.mode {
            return Err(INVALID);
        }
        let stream = fs.file(file).reader_checked().map_err(|_| INVALID)?;
        same(stream, entry.reader()?, cancelled)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn roundtrip_covers_fragments_blocks_permissions_and_cancellation() {
        let runtime = b"appimage-runtime";
        let large = vec![0x37; 512 * 1024 + 73];
        let temp = tempfile::NamedTempFile::new().unwrap();
        std::fs::write(temp.path(), &large).unwrap();
        let entries = [
            Entry::bytes("AppRun", 0o755, b"#!/bin/sh\nexit 0\n"),
            Entry::bytes("usr/bin/fairy-solo", 0o755, &large),
            Entry::resource("usr/share/fairy-solo/content.pack", temp.path()),
        ];
        let mut output = tempfile::tempfile().unwrap();
        write(&mut output, runtime, &entries, &|| false).unwrap();
        verify(&mut output, runtime, &entries, &|| false).unwrap();
        assert_eq!(
            verify(&mut output, runtime, &entries, &|| true),
            Err(CANCELLED)
        );
        let mut wrong = entries;
        wrong[0].mode = 0o644;
        assert_eq!(
            verify(&mut output, runtime, &wrong, &|| false),
            Err(INVALID)
        );
        assert_eq!(
            verify(&mut output, b"wrong", &wrong, &|| false),
            Err(INVALID)
        );
        let mut aborted = tempfile::tempfile().unwrap();
        assert_eq!(
            write(&mut aborted, runtime, &wrong, &|| true),
            Err(CANCELLED)
        );
    }
}
