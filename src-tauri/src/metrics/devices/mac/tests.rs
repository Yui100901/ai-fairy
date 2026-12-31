use super::*;
use std::{cell::Cell, rc::Rc};

const BOOT: &str = "aaaaaaaa-1234-5678-9012-fafafafafafa";
const BOTH: &[Metric] = &[Metric::Gpu, Metric::Vram];

type Fields = &'static [(&'static str, i64)];

#[derive(Clone)]
struct Card {
    entry: u64,
    fields: Result<Fields, Status>,
    memory: Option<Result<(u32, u64), Status>>,
    attached: bool,
    snapshots: Rc<Cell<usize>>,
}

impl Card {
    fn new(entry: u64, fields: Fields) -> Self {
        Self {
            entry,
            fields: Ok(fields),
            memory: None,
            attached: true,
            snapshots: Rc::default(),
        }
    }

    fn id(&self) -> String {
        slots(BOOT, vec![self.clone()])
            .unwrap()
            .pop()
            .unwrap()
            .id
            .unwrap()
    }

    fn probe(&self, kind: Kind) -> Result<Raw, Status> {
        sample(slots(BOOT, vec![self.clone()])?, kind, &self.id())
    }
}

impl Accelerator for Card {
    type Stats = Fields;
    type Number = i64;

    fn registry_id(&self) -> Result<u64, Status> {
        Ok(self.entry)
    }
    fn stats(&self) -> Result<Self::Stats, Status> {
        self.snapshots.set(self.snapshots.get() + 1);
        self.fields
    }
    fn number(stats: &Self::Stats, key: &str) -> Option<Self::Number> {
        stats.iter().find(|(name, _)| *name == key).map(|(_, v)| *v)
    }
    fn read(number: Self::Number) -> Option<u64> {
        assert_ne!(number, i64::MIN, "unrequested value decoded");
        number.try_into().ok()
    }
    fn vram_info(&self) -> Result<(u32, u64), Status> {
        self.memory.expect("unrequested VRAM access")
    }
    fn active(&self) -> bool {
        self.attached
    }
}

#[test]
fn discovery_is_scoped_and_does_not_decode_dynamic_counters() {
    assert!(catalog::<Card>(&[Metric::DiskBusy], || panic!()).is_empty());
    let mut card = Card::new(
        31,
        &[
            ("Device Utilization %", i64::MIN),
            ("vramUsedBytes", i64::MIN),
        ],
    );
    let gpu = catalog(&[Metric::Gpu], || slots(BOOT, vec![card.clone()]));
    assert_eq!(gpu.len(), 1);
    assert_eq!(gpu[0].metric, Metric::Gpu);
    assert_eq!(gpu[0].status, Status::Ready);
    card.memory = Some(Ok((0x1002, 4096)));
    let both = catalog(BOTH, || slots(BOOT, vec![card.clone()]));
    assert_eq!(both.len(), 2);
    assert_eq!(both[0].id, both[1].id);
    assert_eq!(both[0].id.as_ref().unwrap().len(), 64);
    assert!(!serde_json::to_string(&both).unwrap().contains(BOOT));
    assert_eq!(card.snapshots.get(), 2);
    for status in [Status::Denied, Status::Missing, Status::Unsupported] {
        card.fields = Err(status);
        assert!(catalog(BOTH, || slots(BOOT, vec![card.clone()]))
            .iter()
            .all(|d| d.id.is_none() && d.status == status && d.reason.is_some()));
        assert!(matches!(card.probe(Kind::Gpu), Err(s) if s == status));
    }
}

#[test]
fn one_accelerator_only_no_renderer_sum_or_stale_zero() {
    let first = Card::new(
        12,
        &[
            ("Device Utilization %", 0),
            ("Renderer Utilization %", 90),
            ("vramUsedBytes", i64::MIN),
        ],
    );
    let mut second = Card::new(13, &[("GPU Activity(%)", 97)]);
    let cards = slots(BOOT, vec![second.clone(), first.clone()]).unwrap();
    assert!(matches!(
        sample(cards, Kind::Gpu, &first.id()),
        Ok(Raw::Gpu(0))
    ));
    assert_eq!(second.snapshots.get(), 0);
    assert!(matches!(second.probe(Kind::Gpu), Ok(Raw::Gpu(97))));
    second.attached = false;
    assert!(matches!(second.probe(Kind::Gpu), Err(Status::Missing)));
    second.attached = true;
    second.fields = Ok(&[("GPU Activity(%)", 101)]);
    assert!(matches!(second.probe(Kind::Gpu), Err(Status::Missing)));
    second.fields = Ok(&[("Device Utilization %", -1)]);
    assert!(matches!(second.probe(Kind::Gpu), Err(Status::Missing)));
    second.fields = Ok(&[("Renderer Utilization %", 30), ("Tiler Utilization %", 70)]);
    assert!(matches!(second.probe(Kind::Gpu), Err(Status::Unsupported)));
}

#[test]
fn boot_or_driver_replacement_and_ambiguous_identity_do_not_retarget() {
    let card = Card::new(10, &[("GPU Activity(%)", 45)]);
    let key = card.id();
    let mut other = Card::new(11, &[]);
    for cards in [
        slots(BOOT, vec![other.clone()]),
        slots("bbbbbbbb-1234-5678-9012-fafafafafafa", vec![card.clone()]),
    ] {
        assert!(matches!(
            sample(cards.unwrap(), Kind::Gpu, &key),
            Err(Status::Missing)
        ));
    }
    other.entry = card.entry;
    let duplicates = || slots(BOOT, vec![card.clone(), other.clone()]);
    assert!(catalog(BOTH, duplicates).iter().all(|d| d.id.is_none()));
    assert!(matches!(
        sample(duplicates().unwrap(), Kind::Gpu, &key),
        Err(Status::Missing)
    ));
    assert_eq!(card.snapshots.get(), 0);
    assert_eq!(other.snapshots.get(), 0);
    assert!(slots("", vec![card.clone()]).is_err());
    assert!(slots("00000000-0000-0000-0000-000000000000", vec![card.clone()]).is_err());
    assert!(slots(BOOT, vec![card; LIMIT + 1]).is_err());
    assert!(catalog(BOTH, || slots(BOOT, vec![Card::new(0, &[])]))
        .iter()
        .all(|d| d.id.is_none()));
}

#[test]
fn dedicated_pool_needs_static_capacity_and_exact_used_bytes() {
    let mut card = Card::new(19, &[("vramUsedBytes", 1_048_576)]);
    for vendor in [0x1002, 0x10de] {
        card.memory = Some(Ok((vendor, 2)));
        assert!(matches!(
            card.probe(Kind::Vram),
            Ok(Raw::Vram {
                used: 1_048_576,
                total: 2_097_152
            })
        ));
    }
    card.memory = Some(Ok((0x1002, 2)));
    card.fields = Ok(&[("vramUsedBytes", 2_097_153)]);
    assert!(matches!(card.probe(Kind::Vram), Err(Status::Missing)));
    card.fields = Ok(&[("vramUsedBytes", 0), ("Device Utilization %", 50)]);
    assert!(matches!(
        card.probe(Kind::Vram),
        Ok(Raw::Vram { used: 0, .. })
    ));
    for info in [
        (0x1002, 0),
        (0x10de, u64::MAX),
        (0x106b, 8192),
        (0x8086, 4096),
    ] {
        card.memory = Some(Ok(info));
        let list = catalog(BOTH, || slots(BOOT, vec![card.clone()]));
        assert_eq!(list[0].status, Status::Ready);
        assert!(list[1].id.is_none());
        assert_eq!(list[1].status, Status::Unsupported);
        assert!(matches!(card.probe(Kind::Vram), Err(Status::Unsupported)));
    }
    card.memory = Some(Err(Status::Denied));
    assert!(matches!(card.probe(Kind::Vram), Err(Status::Denied)));
    assert!(matches!(card.probe(Kind::Gpu), Ok(Raw::Gpu(50))));
    card.fields = Ok(&[
        ("In use system memory", 4),
        ("Alloc system memory", 8),
        ("vramFreeBytes", 8),
    ]);
    assert!(matches!(card.probe(Kind::Vram), Err(Status::Unsupported)));
}

#[test]
fn inactive_service_with_cached_fields_cannot_offer_either_grant() {
    let mut card = Card::new(44, &[("Device Utilization %", 95), ("vramUsedBytes", 5)]);
    card.memory = Some(Ok((0x1002, 4)));
    card.attached = false;
    let list = catalog(BOTH, || slots(BOOT, vec![card.clone()]));
    assert_eq!(list.len(), 2);
    assert!(list
        .iter()
        .all(|d| d.status == Status::Missing && d.id.is_none() && d.reason.is_some()));
    card.attached = true;
    assert!(catalog(BOTH, || slots(BOOT, vec![card]))
        .iter()
        .all(|d| d.status == Status::Ready && d.id.is_some()));
}
