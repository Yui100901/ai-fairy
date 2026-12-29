//! Fixtures that require a real, link-free directory must not inherit an
//! alias such as macOS /var/folders from the system temporary root. Resolve
//! only that root, before creating the private fixture. Never resolve paths
//! inside a fixture on behalf of the code under test.
pub(super) fn tempdir() -> std::io::Result<tempfile::TempDir> {
    let root = std::env::temp_dir();
    #[cfg(unix)]
    let root = root.canonicalize()?;
    tempfile::tempdir_in(root)
}
