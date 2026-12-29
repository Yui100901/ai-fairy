//! Always verify the completed bundle. The exporter uses only the local ad
//! hoc identity. Ticket validation is opt-in for the separate inspection CLI.
use crate::solo::platform::Signature;
#[cfg(target_os = "macos")]
use std::{path::Path, process::Command};

const INVALID: &str = "应用签名或标识校验失败，请保留完整的 .app 后重新导出。";

fn classify(
    details: &str,
    expected: &str,
    apple_identity: impl FnOnce() -> bool,
    ticket: impl FnOnce() -> bool,
) -> Result<Signature, &'static str> {
    let field = |name: &str| details.lines().find_map(|line| line.strip_prefix(name));
    if field("Identifier=") != Some(expected) {
        return Err(INVALID);
    }
    if field("Signature=") == Some("adhoc") {
        return Ok(Signature::AdHoc);
    }
    let team = field("TeamIdentifier=").ok_or(INVALID)?;
    if team.is_empty() || team == "not set" || !apple_identity() {
        return Err(INVALID);
    }
    Ok(if ticket() {
        Signature::Notarized
    } else {
        Signature::Developer
    })
}

#[cfg(all(target_os = "macos", feature = "embed-solo"))]
pub(super) fn sign(app: &Path, id: &str) -> Result<(), &'static str> {
    let status = Command::new("/usr/bin/codesign")
        .args([
            "--force",
            "--sign",
            "-",
            "--timestamp=none",
            "--identifier",
            id,
        ])
        .arg(app)
        .output()
        .map_err(|_| "找不到 macOS 系统签名工具。")?
        .status;
    if !status.success() {
        return Err("无法完成本地临时签名，请检查目标磁盘权限和应用包完整性。");
    }
    Ok(())
}

#[cfg(target_os = "macos")]
pub(super) fn verify(app: &Path, id: &str, check_ticket: bool) -> Result<Signature, &'static str> {
    if !app.is_absolute() || app.to_string_lossy().contains(['\r', '\n']) {
        return Err(INVALID);
    }
    let command = |args: &[&str]| {
        Command::new("/usr/bin/codesign")
            .env("LC_ALL", "C")
            .args(args)
            .arg(app)
            .output()
            .map_err(|_| "无法调用 macOS 系统签名检查。")
    };
    if !command(&["--verify", "--strict", "--deep"])?
        .status
        .success()
    {
        return Err(INVALID);
    }
    let display = command(&["--display", "--verbose=4"])?;
    if !display.status.success() {
        return Err(INVALID);
    }
    classify(
        &String::from_utf8_lossy(&display.stderr),
        id,
        || {
            command(&["--verify", "--strict", "-R=anchor apple generic"])
                .is_ok_and(|output| output.status.success())
        },
        || {
            check_ticket
                && Command::new("/usr/bin/xcrun")
                    .args(["stapler", "validate"])
                    .arg(app)
                    .output()
                    .is_ok_and(|output| output.status.success())
        },
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn signature_requires_the_expected_identifier_and_independent_apple_evidence() {
        let local = "Identifier=app\nSignature=adhoc\nTeamIdentifier=not set\n";
        let signed = "Identifier=app\nTeamIdentifier=TEST\n";
        assert!(matches!(
            classify(local, "app", || panic!(), || panic!()),
            Ok(Signature::AdHoc)
        ));
        assert!(classify(local, "other", || true, || true).is_err());
        assert!(classify(signed, "app", || false, || true).is_err());
        assert!(classify("Identifier=app\nSignature=invalid", "app", || true, || true).is_err());
        assert!(matches!(
            classify(signed, "app", || true, || false),
            Ok(Signature::Developer)
        ));
        assert!(matches!(
            classify(signed, "app", || true, || true),
            Ok(Signature::Notarized)
        ));
    }
}
