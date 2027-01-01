use super::*;

#[test]
fn autostart_entries_are_local_to_the_selected_xdg_profile_and_release() {
    let root = tempfile::tempdir().unwrap();
    let config = root.path().join("profile");
    let path = Path::new("/opt/我 的 100% \"宠物\"/$USER/\\cat.AppImage");
    let solo = |name| Entry::new(config.clone(), name, path, "--appimage-extract-and-run").unwrap();
    let house = Entry::new(
        config.clone(),
        "AI Fairy",
        Path::new("/usr/bin/ai-fairy"),
        "--autostart",
    )
    .unwrap();
    let a = solo("a");
    let b = solo("b");
    assert!(!house.is_enabled().unwrap());
    assert!(!a.is_enabled().unwrap());
    assert!(!config.exists());
    a.enable().unwrap();
    b.enable().unwrap();
    house.enable().unwrap();
    assert_eq!(house.file, config.join("autostart/AI Fairy.desktop"));
    let args = |e: &Entry| {
        let exec = e
            .existing()
            .unwrap()
            .unwrap()
            .string(GROUP, "Exec")
            .unwrap();
        gtk::glib::shell_parse_argv(exec.as_str()).unwrap()
    };
    assert_eq!(
        args(&a),
        [
            "/usr/bin/env",
            "--",
            path.to_str().unwrap().replace('%', "%%").as_str(),
            "--appimage-extract-and-run"
        ]
    );
    assert_eq!(args(&house), ["/usr/bin/ai-fairy", "--autostart"]);
    a.disable().unwrap();
    a.disable().unwrap();
    assert!(!solo("a").is_enabled().unwrap());
    assert!(solo("b").is_enabled().unwrap());
    assert!(house.is_enabled().unwrap());
    assert_eq!(fs::read_dir(root.path()).unwrap().count(), 1);
}

#[test]
fn recognizes_previous_entries_but_does_not_modify_unrelated_files() {
    let root = tempfile::tempdir().unwrap();
    let entry = Entry::new(
        root.path().into(),
        "AI Fairy",
        Path::new("/opt/ai-fairy"),
        "--autostart",
    )
    .unwrap();
    fs::create_dir_all(entry.file.parent().unwrap()).unwrap();
    let previous = "[Desktop Entry]\nType=Application\nVersion=1.0\nName=AI Fairy\nComment=AI Fairy startup script\nExec=/opt/ai-fairy --autostart\nStartupNotify=false\nTerminal=false";
    fs::write(&entry.file, previous).unwrap();
    assert!(entry.is_enabled().unwrap());
    fs::write(&entry.file, format!("{previous}\nHidden=true")).unwrap();
    assert!(!entry.is_enabled().unwrap());
    entry.enable().unwrap();
    assert!(entry.is_enabled().unwrap());
    entry.disable().unwrap();
    let other = root.path().join("unrelated");
    fs::write(&other, "other app").unwrap();
    std::os::unix::fs::symlink(&other, &entry.file).unwrap();
    assert!(entry.enable().is_err());
    assert!(entry.disable().is_err());
    assert_eq!(fs::read_to_string(other).unwrap(), "other app");
    fs::remove_file(&entry.file).unwrap();
    for invalid in [
        format!("{previous}\0"),
        format!("{previous}\n#{}", "a".repeat(ENTRY_LIMIT as usize)),
        "[Desktop Entry]\nName=Unrelated".to_string(),
    ] {
        fs::write(&entry.file, &invalid).unwrap();
        assert!(entry.enable().is_err());
        assert!(entry.disable().is_err());
        assert_eq!(fs::read_to_string(&entry.file).unwrap(), invalid);
    }
}
