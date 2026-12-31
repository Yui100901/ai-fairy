use super::*;
use std::cell::Cell;

#[derive(Clone)]
struct Fake {
    id: Cell<Id>,
    replace: Option<Id>,
    layout: Layout,
    sizes: Result<Sizes, Status>,
    engines: Vec<Result<i64, Status>>,
    segments: Vec<Result<(u32, u64), Status>>,
}

fn both(cards: Result<Vec<Fake>, Status>) -> Vec<Device> {
    catalog(&[Metric::Gpu, Metric::Vram], || cards)
}

fn card(guid: u128, luid: u64) -> Fake {
    Fake {
        id: Cell::new(Id { guid, luid }),
        replace: None,
        layout: Layout {
            flags: RENDER,
            physical: 1,
            nodes: 2,
            segments: 3,
        },
        sizes: Ok(Sizes {
            video: 1024,
            dedicated_system: 0,
            local: 1024,
            nonlocal: 8192,
        }),
        engines: vec![Ok(10), Ok(90)],
        segments: vec![Ok((0, 32)), Ok((1, 8192)), Ok((0, 400))],
    }
}

impl Adapter for Fake {
    fn id(&self) -> Result<Id, Status> {
        Ok(self.id.get())
    }
    fn layout(&self) -> Result<Layout, Status> {
        Ok(self.layout)
    }
    fn sizes(&self) -> Result<Sizes, Status> {
        assert!(!matches!(self.sizes, Err(Status::Disabled)));
        self.sizes
    }
    fn running_time(&self, node: u32) -> Result<i64, Status> {
        if let Some(other) = self.replace {
            self.id.set(other);
        }
        self.engines[node as usize]
    }
    fn resident(&self, segment: u32) -> Result<(u32, u64), Status> {
        self.segments[segment as usize]
    }
}

#[test]
fn discovery_skips_usage_and_sampling_follows_identity_across_reordering() {
    let mut untouched = card(7, 8);
    untouched.engines.clear();
    untouched.segments.clear();
    let mut selected = untouched.clone();
    selected.id.set(Id {
        guid: 999_999_999_999,
        luid: 900,
    });
    selected.sizes = Err(Status::Denied);
    let listed = both(Ok(vec![untouched.clone(), selected.clone()]));
    let key = listed[2].id.as_deref().unwrap();
    assert_eq!(key.len(), 64);
    assert_eq!(listed[3].status, Status::Denied);
    assert!(listed[3].id.is_none());
    assert!(!serde_json::to_string(&listed)
        .unwrap()
        .contains("999999999999"));
    selected.engines = vec![Ok(0), Ok(1000)];
    let raw = sample(&[selected, untouched], Kind::Gpu, key).unwrap();
    assert!(matches!(raw, Raw::GpuEngines(v) if v == [0, 1000]));
}

#[test]
fn duplicate_zero_changed_and_removed_identifiers_do_not_select_a_substitute() {
    let key = card(1, 2).id.get().key();
    for (g, l) in [(1, 9), (7, 2)] {
        let mut duplicate = card(g, l);
        duplicate.layout.nodes = 0;
        let cards = vec![duplicate, card(1, 2)];
        assert!(sample(&cards, Kind::Gpu, &key).is_err());
        assert!(both(Ok(cards)).iter().all(|d| d.id.is_none()));
    }
    assert!(both(Ok(vec![card(0, 2), card(1, 0)]))
        .iter()
        .all(|d| d.id.is_none()));
    for cards in [vec![], vec![card(1, 3)], vec![card(3, 2)]] {
        assert_eq!(
            sample(&cards, Kind::Gpu, &key).unwrap_err(),
            Status::Missing
        );
    }
    let mut changing = card(1, 2);
    changing.replace = Some(Id { guid: 3, luid: 4 });
    assert_eq!(
        sample(&[changing], Kind::Gpu, &key).unwrap_err(),
        Status::Missing
    );
}

#[test]
fn aperture_is_excluded_and_partial_or_impossible_residency_is_not_zero() {
    let mut gpu = card(1, 2);
    let key = gpu.id.get().key();
    let read = |c: &Fake| sample(std::slice::from_ref(c), Kind::Vram, &key);
    gpu.layout.nodes = 0;
    assert!(matches!(
        read(&gpu),
        Ok(Raw::Vram {
            used: 432,
            total: 1024
        })
    ));
    gpu.segments[0] = Err(Status::Denied);
    assert_eq!(read(&gpu).unwrap_err(), Status::Denied);
    for invalid in [(2, 0), (0, 625), (0, u64::MAX)] {
        gpu.segments[0] = Ok(invalid);
        assert_eq!(read(&gpu).unwrap_err(), Status::Missing);
    }
    gpu.segments.fill(Ok((1, 1)));
    assert_eq!(read(&gpu).unwrap_err(), Status::Unsupported);
    gpu.segments[1] = Ok((0, 0));
    assert!(matches!(read(&gpu), Ok(Raw::Vram { used: 0, .. })));
}

#[test]
fn ambiguous_memory_never_disables_the_gpu() {
    for i in 0..8 {
        let mut gpu = card(1, 2);
        let sizes = gpu.sizes.as_mut().unwrap();
        match i {
            0 => sizes.video = 0,
            1 => sizes.video = u64::MAX,
            2 => sizes.dedicated_system = 1,
            3 => sizes.local = 0,
            4 => sizes.nonlocal = 0,
            5 => gpu.layout.flags |= HYBRID_INTEGRATED,
            6 => gpu.layout.segments = 0,
            _ => gpu.layout.segments = 65,
        }
        let devices = both(Ok(vec![gpu]));
        assert_eq!(devices[0].status, Status::Ready);
        assert_eq!(devices[1].status, Status::Unsupported);
        assert!(devices[1].id.is_none());
    }
}

#[test]
fn restricted_and_unsupported_adapters_are_not_grantable() {
    for flags in [
        0,
        RENDER | SOFTWARE,
        RENDER | PARAVIRTUAL,
        RENDER | INDIRECT,
        RENDER | TEST_ONLY,
    ] {
        let mut gpu = card(1, 2);
        gpu.layout.flags = flags;
        assert!(both(Ok(vec![gpu])).iter().all(|d| d.id.is_none()));
    }
    let mut linked = card(1, 2);
    linked.layout.physical = 2;
    assert!(both(Ok(vec![linked])).iter().all(|d| d.id.is_none()));
    for status in [Status::Denied, Status::Missing, Status::Unsupported] {
        let devices = both(Err::<Vec<Fake>, _>(status));
        assert_eq!(devices.len(), 2);
        assert!(devices.iter().all(|d| d.status == status && d.id.is_none()));
    }
}

#[test]
fn invalid_engine_count_negative_ticks_or_missing_node_invalidates_the_sample() {
    let mut gpu = card(1, 2);
    let key = gpu.id.get().key();
    let read = |c: &Fake| sample(std::slice::from_ref(c), Kind::Gpu, &key);
    gpu.engines[1] = Ok(-1);
    assert_eq!(read(&gpu).unwrap_err(), Status::Missing);
    gpu.engines[1] = Err(Status::Denied);
    assert_eq!(read(&gpu).unwrap_err(), Status::Denied);
    for count in [0, 65] {
        gpu.layout.nodes = count;
        assert_eq!(read(&gpu).unwrap_err(), Status::Unsupported);
    }
}

#[test]
fn unrelated_changes_skip_enumeration_and_gpu_only_grants_skip_memory() {
    assert!(catalog::<Fake>(&[Metric::DiskBusy], || panic!("unrelated adapter access")).is_empty());
    let mut gpu = card(1, 2);
    gpu.sizes = Err(Status::Disabled);
    let offered = catalog(&[Metric::Gpu], || Ok(vec![gpu]));
    assert_eq!(offered.len(), 1);
    assert_eq!(offered[0].status, Status::Ready);
}
