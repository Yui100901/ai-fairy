use super::{get, list, number, optional, word, Check, Value, BUDGET, REF};
use image::{ImageFormat, ImageReader};
use std::io::Cursor;

const RANGE: &str = "模型缓冲区范围或步长无效";
const TEXTURE: &str = "纹理应为内嵌的 PNG 或 JPEG，边长最多 4096，累计最多 32 Mi 像素";

pub(super) struct Buffers<'a> {
    pub accessors: Vec<Accessor<'a>>,
    pub images: Vec<&'a [u8]>,
    pub budget: usize,
}

struct View<'a> {
    start: usize,
    bytes: &'a [u8],
    stride: Option<usize>,
}

pub(super) struct Accessor<'a> {
    pub count: usize,
    pub components: usize,
    pub component_type: usize,
    rows: &'a [u8],
    stride: usize,
}

impl Accessor<'_> {
    pub fn scalar(&self) -> Check<impl Iterator<Item = f32> + '_> {
        if self.components != 1 || self.component_type != 5126 {
            return Err(REF);
        }
        Ok(self
            .rows
            .chunks(self.stride)
            .map(|row| f32::from_bits(word(row) as u32)))
    }

    pub fn check_indices(&self, vertices: usize) -> Check<()> {
        if self.components != 1 || !matches!(self.component_type, 5121 | 5123 | 5125) {
            return Err(REF);
        }
        for row in self.rows.chunks(self.stride) {
            let i = match self.component_type {
                5121 => row[0] as usize,
                5123 => u16::from_le_bytes([row[0], row[1]]) as usize,
                _ => word(row),
            };
            if i >= vertices {
                return Err("三角形顶点编号越界");
            }
        }
        Ok(())
    }
}

// Bound slices before arithmetic. Charge each reference independently even
// when multiple accessors overlap or a texture has multiple sampler states.
pub(super) fn charge(size: &mut usize, bytes: usize) -> Check<()> {
    *size = size
        .checked_add(bytes)
        .filter(|n| *n <= 256 * 1024 * 1024)
        .ok_or(BUDGET)?;
    Ok(())
}

fn slice(bin: &[u8], start: usize, len: usize) -> Check<&[u8]> {
    bin.get(start..).and_then(|s| s.get(..len)).ok_or(RANGE)
}

fn accessor<'a>(spec: &Value, views: &[View<'a>], budget: &mut usize) -> Check<Accessor<'a>> {
    if spec.get("sparse").is_some() {
        return Err("暂不支持稀疏存取器，请先展开");
    }
    let view = get(views, &spec["bufferView"])?;
    let offset = optional(spec, "byteOffset", 0)?;
    let count = number(&spec["count"])?;
    let component_type = number(&spec["componentType"])?;
    let size = match component_type {
        5120 | 5121 => 1,
        5122 | 5123 => 2,
        5125 | 5126 => 4,
        _ => return Err(RANGE),
    };
    let components = match spec["type"].as_str() {
        Some("SCALAR") => 1,
        Some("VEC2") => 2,
        Some("VEC3") => 3,
        Some("VEC4") => 4,
        Some("MAT4") if size == 4 => 16,
        _ => return Err("不支持的存取器类型"),
    };
    let width = size * components;
    let stride = view.stride.unwrap_or(width);
    if count == 0
        || stride < width
        || !offset.is_multiple_of(size)
        || !view.start.is_multiple_of(size)
    {
        return Err(RANGE);
    }
    let len = (count - 1)
        .checked_mul(stride)
        .and_then(|n| n.checked_add(width))
        .ok_or(RANGE)?;
    let rows = slice(view.bytes, offset, len)?;
    charge(budget, count * components * 4)?;
    if component_type == 5126
        && rows.chunks(stride).any(|row| {
            row[..width]
                .as_chunks::<4>()
                .0
                .iter()
                .any(|n| !f32::from_le_bytes(*n).is_finite())
        })
    {
        return Err("模型含非有限浮点值");
    }
    Ok(Accessor {
        count,
        components,
        component_type,
        stride,
        rows,
    })
}

impl<'a> Buffers<'a> {
    pub fn read(doc: &Value, bin: &'a [u8]) -> Check<Self> {
        let mut budget = bin.len();
        let mut views = vec![];
        for item in list(doc, "bufferViews")? {
            if item["buffer"] != 0 {
                return Err(RANGE);
            }
            let start = optional(item, "byteOffset", 0)?;
            let bytes = slice(bin, start, number(&item["byteLength"])?)?;
            let stride = item.get("byteStride").map(number).transpose()?;
            if bytes.is_empty()
                || stride.is_some_and(|s| !(4..=252).contains(&s) || !s.is_multiple_of(4))
            {
                return Err(RANGE);
            }
            charge(&mut budget, bytes.len())?;
            views.push(View {
                start,
                bytes,
                stride,
            });
        }
        let accessors = list(doc, "accessors")?
            .iter()
            .map(|a| accessor(a, &views, &mut budget))
            .collect::<Check<Vec<_>>>()?;
        let mut images = vec![];
        let mut pixels = 0;
        let textures = list(doc, "textures")?;
        let sources = list(doc, "images")?;
        if textures.len() > 128 || sources.len() > 128 {
            return Err("模型纹理超过 128 个");
        }
        let mut image_sizes = vec![];
        for image in sources {
            let view = get(&views, &image["bufferView"])?;
            let format = match image["mimeType"].as_str() {
                Some("image/png") => ImageFormat::Png,
                Some("image/jpeg") => ImageFormat::Jpeg,
                _ => return Err(TEXTURE),
            };
            if view.stride.is_some() || image::guess_format(view.bytes).ok() != Some(format) {
                return Err(TEXTURE);
            }
            let (w, h) = ImageReader::with_format(Cursor::new(view.bytes), format)
                .into_dimensions()
                .map_err(|_| TEXTURE)?;
            if !(1..=4096).contains(&w) || !(1..=4096).contains(&h) {
                return Err(TEXTURE);
            }
            let n = (w * h) as usize;
            pixels += n;
            if pixels > 32 * 1024 * 1024 {
                return Err(TEXTURE);
            }
            charge(&mut budget, n * 4)?;
            crate::packs::decode::source(view.bytes, None).map_err(|_| TEXTURE)?;
            images.push(view.bytes);
            image_sizes.push(n);
        }
        let mut seen = std::collections::BTreeSet::new();
        for t in textures {
            let index = number(&t["source"])?;
            let n = *image_sizes.get(index).ok_or(REF)?;
            if !seen.insert(index) {
                charge(&mut budget, n * 4)?;
            }
            if let Some(i) = t.get("sampler") {
                get(list(doc, "samplers")?, i)?;
            }
        }
        Ok(Self {
            accessors,
            images,
            budget,
        })
    }
}
