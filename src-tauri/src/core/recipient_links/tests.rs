use super::*;

#[test]
fn solo_links_are_present_only_on_advertised_full_editions() {
    let mut m = ai_fairy::solo::read(include_bytes!("../../../../docs/solo.sample.json")).unwrap();
    for preset in ["offline", "ai"] {
        m.preset = preset.into();
        assert!(Capabilities::offered(&m).is_none());
    }
    m.preset = "full".into();
    m.required.extend(["follow".into(), "work".into()]);
    let offers = Capabilities::offered(&m).unwrap();
    assert!(offers.allows(&Change::Work {
        runtime: Some(Runtime::Codex)
    }));
    assert!(!offers.allows(&Change::Quota {
        source: Some(QuotaAdapter::Runtime(Runtime::Codex))
    }));
    assert!(!offers.allows(&Change::Chat { enabled: true }));
    assert!(!offers.allows(&Change::Autostart {
        enabled: true,
        repair: false
    }));
    let mut live = Live::new();
    assert!(!live.chat && live.follow.is_none() && live.work.is_none() && live.quota.is_none());
    assert!(live.work(1).is_err());
    live.work = Some(Arc::new(SoloWork::new("codex", Runtime::Codex, 2).unwrap()));
    assert!(live.work(1).is_err());
    assert_eq!(live.work(2).unwrap().generation, 2);
    assert!(!serde_json::to_string(&live.surface())
        .unwrap()
        .contains(&live.work.as_ref().unwrap().code));
    live.work = None;
    assert!(live.work(2).is_err());
}

#[test]
fn solo_revoking_one_grant_stops_only_that_subscription_and_invalidates_stale_calls() {
    let home = tempfile::tempdir().unwrap();
    let slot = Links {
        owner: |_| None,
        home: home.path().into(),
        id: PetId::Codex,
        offered: Capabilities {
            follow: true,
            autostart: false,
            work: true,
            chat: true,
            quota: true,
        },
        live: Mutex::new(Live::new()),
        login: None,
    };
    let set = |revision, change| slot.change(revision, change, true, None);
    assert!(set(
        1,
        Change::Autostart {
            enabled: true,
            repair: false
        }
    )
    .is_err());
    assert!(set(1, Change::Pick { clear: true }).is_err());
    assert!(set(
        1,
        Change::Work {
            runtime: Some(Runtime::Dsh)
        }
    )
    .is_err());
    assert!(set(
        1,
        Change::Quota {
            source: Some(QuotaAdapter::Runtime(Runtime::Dsh))
        }
    )
    .is_err());
    assert!(set(
        1,
        Change::Follow {
            mode: Mode::Follow,
            provider: Provider::Unbound
        }
    )
    .is_err());
    let status = set(
        1,
        Change::Work {
            runtime: Some(Runtime::Codex),
        },
    )
    .unwrap();
    let inbox = std::env::temp_dir().join(format!("ai-fairy-work-{}", status.code.unwrap()));
    assert!(inbox.join(".active").is_file());
    assert!(!status.enabled.chat && !status.enabled.quota && !status.enabled.follow);
    let status = set(
        2,
        Change::Quota {
            source: Some(QuotaAdapter::Runtime(Runtime::Codex)),
        },
    )
    .unwrap();
    assert!(status.surface.quota.is_none() && !status.surface.reading);
    assert!(set(2, Change::Chat { enabled: true }).is_err());
    let status = set(3, Change::Chat { enabled: true }).unwrap();
    assert!(status.enabled.chat && status.enabled.work && status.enabled.quota);
    let cancel = {
        let mut live = slot.lock().unwrap();
        let quota = live.quota.as_mut().unwrap();
        quota.result = Some(Err(Fault::Timeout));
        quota.cancel.subscribe()
    };
    assert_eq!(slot.lock().unwrap().surface().fault, Some(Fault::Timeout));
    let status = set(4, Change::Quota { source: None }).unwrap();
    assert!(cancel.has_changed().is_err());
    assert!(!status.enabled.quota && status.enabled.chat && status.enabled.work);
    assert_eq!(status.surface.fault, None);
    assert!(inbox.join(".active").is_file());
    let status = set(5, Change::Work { runtime: None }).unwrap();
    assert!(!status.enabled.work && status.enabled.chat && status.code.is_none());
    assert!(!inbox.exists() && slot.lock().unwrap().work(2).is_err());
    let status = set(6, Change::Chat { enabled: false }).unwrap();
    assert!(!status.enabled.chat);
    let status = set(
        7,
        Change::Follow {
            mode: Mode::Resident,
            provider: Provider::Unbound,
        },
    )
    .unwrap();
    assert!(
        status.enabled.follow
            && !status.enabled.chat
            && !status.enabled.quota
            && !status.enabled.work
    );
    let status = set(
        8,
        Change::Follow {
            mode: Mode::Manual,
            provider: Provider::Unbound,
        },
    )
    .unwrap();
    assert!(!status.enabled.follow);
    assert_eq!(std::fs::read_dir(home.path()).unwrap().count(), 0);
}
