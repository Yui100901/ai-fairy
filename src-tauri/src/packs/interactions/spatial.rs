use super::*;

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub(crate) struct SpatialZone {
    pub id: String,
    pub part_id: String,
    pub target: String,
    pub base: String,
    pub priority: u8,
    pub accepts: Vec<String>,
    #[serde(
        default,
        deserialize_with = "present",
        skip_serializing_if = "Option::is_none"
    )]
    pub volume: Option<Volume>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Volume {
    pub shape: String,
    pub offset: [f64; 3],
    pub rotation: [f64; 3],
    pub size: [f64; 3],
}

impl Volume {
    fn valid(&self) -> bool {
        matches!(self.shape.as_str(), "sphere" | "ellipsoid" | "capsule")
            && self.size.iter().all(|&x| x > 0. && x <= 1e6)
            && self.offset.iter().all(|x| x.abs() <= 1e6)
            && self.rotation.iter().all(|x| x.abs() <= 180.)
    }
}

impl SpatialZone {
    fn resolves(&self, info: &Info) -> bool {
        let Some(model) = &info.model else {
            return false;
        };
        if self.target == "root" {
            return self.volume.is_some();
        }
        match self.target.split_once(':') {
            Some(("node", name)) => label(name, 96) && model.joints.nodes.contains(name),
            Some(("bone", name)) => {
                name.len() <= 96
                    && name.as_bytes().first().is_some_and(u8::is_ascii_alphabetic)
                    && name.bytes().all(|b| b.is_ascii_alphanumeric())
                    && model.joints.bones.contains(name)
            }
            Some(("index", key)) => key.parse::<usize>().is_ok_and(|i| {
                i < 2048 && i.to_string() == key && model.joints.indices.contains(&i)
            }),
            _ => false,
        }
    }
}

impl Interactions {
    pub(super) fn validate_spatial(&self, info: &Info) -> Result<(), String> {
        if self.spatial.len() > 64 {
            return Err("spatial 最多 64 个区域".into());
        }
        let mut ids: BTreeSet<_> = info.hotspots.iter().map(|z| &z.id).collect();
        for (i, z) in self.spatial.iter().enumerate() {
            if !valid_id(&z.id)
                || !ids.insert(&z.id)
                || !valid_id(&z.part_id)
                || !matches!(z.base.as_str(), "head" | "body")
            {
                return Err(format!("spatial[{i}] 区域编号重复或部位无效"));
            }
            let mut kinds = BTreeSet::new();
            if z.accepts.is_empty()
                || !z.accepts.iter().all(|kind| {
                    matches!(kind.as_str(), "touch" | "grip" | "prop") && kinds.insert(kind)
                })
            {
                return Err(format!("spatial[{i}].accepts 无效或重复"));
            }
            if !z.resolves(info) {
                return Err(format!(
                    "spatial[{i}].target 节点缺失、重名、不可见或根节点未配置体积"
                ));
            }
            if z.volume.as_ref().is_some_and(|v| !v.valid()) {
                return Err(format!("spatial[{i}].volume 的形状、位置、角度或半径无效"));
            }
        }
        Ok(())
    }
}
