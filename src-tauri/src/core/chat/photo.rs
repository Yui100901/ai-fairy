//! Per-turn portrait approvals. Only a digest and actor revisions are kept
//! here. The canonical PNG lives in the preview and the one HTTP request.
use super::{context::Previews, keyring};
use crate::core::{main_only, PetId, Profiles};
use ai_fairy::session::{Fault, Target};
use base64::{engine::general_purpose::STANDARD, Engine};
use image::{DynamicImage, ImageFormat, ImageReader};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    io::Cursor,
    sync::Mutex,
    time::{Duration, Instant},
};
use tauri::{Manager, WebviewWindow};

const CELL: u32 = 256;
const MAX_BYTES: usize = 900_000;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Capture {
    pub png: String,
    pub scope: Scope,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Subject {
    pet_id: String,
    revision: u64,
    permitted: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Scope {
    service_revision: u64,
    subjects: Vec<Subject>,
}

impl Scope {
    fn valid(&self, owner: &str, solo: bool) -> bool {
        (1..=3).contains(&self.subjects.len())
            && (!solo || self.subjects.len() == 1)
            && self.subjects[0].pet_id == owner
            && self.subjects.iter().enumerate().all(|(index, actor)| {
                actor.permitted
                    && !self.subjects[..index]
                        .iter()
                        .any(|p| p.pet_id == actor.pet_id)
            })
    }

    pub(crate) fn current(&self, profiles: &Profiles, target: &Target) -> bool {
        profiles
            .direct_service(target)
            .is_ok_and(|s| s.vision && s.revision == self.service_revision)
            && profiles.store().is_ok_and(|store| {
                self.subjects.iter().all(|actor| {
                    PetId::parse(&actor.pet_id)
                        .ok()
                        .and_then(|id| store.snapshot.config.find(id))
                        .is_some_and(|p| p.enabled && p.revision == actor.revision)
                })
            })
    }
}

#[derive(Serialize)]
pub(crate) struct Preview {
    png: String,
    token: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Confirm {
    png: String,
    token: String,
    confirmed: bool,
}

struct Approval {
    target: Target,
    scope: Scope,
    digest: [u8; 32],
    token: String,
    issued: Instant,
}

#[derive(Default)]
pub(crate) struct Approvals(Mutex<BTreeMap<String, Approval>>);

pub(super) fn canonical(encoded: &str, count: usize) -> Result<String, Fault> {
    if !(1..=3).contains(&count) || encoded.len() > MAX_BYTES * 4 / 3 {
        return Err(Fault::Invalid);
    }
    let bytes = STANDARD.decode(encoded).map_err(|_| Fault::Invalid)?;
    let size = ImageReader::with_format(Cursor::new(&bytes), ImageFormat::Png)
        .into_dimensions()
        .map_err(|_| Fault::Invalid)?;
    if size != (CELL * count as u32, CELL) {
        return Err(Fault::Invalid);
    }
    let mut rgba = image::load_from_memory_with_format(&bytes, ImageFormat::Png)
        .map_err(|_| Fault::Invalid)?
        .into_rgba8();
    let mut visible = [false; 3];
    for (x, _, pixel) in rgba.enumerate_pixels_mut() {
        if pixel[3] == 0 {
            pixel.0 = [0; 4];
        } else {
            visible[(x / CELL) as usize] = true;
        }
    }
    if visible[..count].contains(&false) {
        return Err(Fault::Invalid);
    }
    // Construct a new image from RGBA only. Do not carry EXIF, text chunks,
    // color profiles or hidden RGB from fully transparent pixels.
    let mut clean = Cursor::new(Vec::new());
    DynamicImage::ImageRgba8(rgba)
        .write_to(&mut clean, ImageFormat::Png)
        .map_err(|_| Fault::Invalid)?;
    if clean.get_ref().len() > MAX_BYTES {
        return Err(Fault::Invalid);
    }
    Ok(STANDARD.encode(clean.into_inner()))
}

impl Approvals {
    fn issue(&self, target: Target, capture: Capture) -> Result<Preview, Fault> {
        let png = canonical(&capture.png, capture.scope.subjects.len())?;
        let token = keyring::random_id().map_err(|_| Fault::Failed)?;
        let approval = Approval {
            scope: capture.scope,
            digest: Sha256::digest(png.as_bytes()).into(),
            token: token.clone(),
            issued: Instant::now(),
            target,
        };
        let mut pending = self.0.lock().map_err(|_| Fault::Failed)?;
        pending.retain(|_, old| old.issued.elapsed() < Duration::from_secs(300));
        pending.insert(approval.target.pet_id.clone(), approval);
        Ok(Preview { png, token })
    }

    pub(crate) fn consume(
        &self,
        target: &Target,
        photo: Confirm,
    ) -> Result<(Scope, String), Fault> {
        let mut pending = self.0.lock().map_err(|_| Fault::Failed)?;
        let item = pending.get(&target.pet_id).ok_or(Fault::Stale)?;
        if !photo.confirmed
            || photo.token != item.token
            || item.target != *target
            || item.issued.elapsed() >= Duration::from_secs(300)
            || photo.png.len() > MAX_BYTES * 4 / 3
            || item.digest != <[u8; 32]>::from(Sha256::digest(photo.png.as_bytes()))
        {
            return Err(Fault::Stale);
        }
        let used = pending.remove(&target.pet_id).ok_or(Fault::Stale)?;
        Ok((used.scope, photo.png))
    }
}

#[tauri::command]
pub(crate) async fn preview_photo(
    window: WebviewWindow,
    target: Target,
    photo: Capture,
) -> Result<Preview, Fault> {
    main_only(window.label()).map_err(|_| Fault::Restricted)?;
    prepare(window.app_handle().clone(), target, photo, false).await
}

pub(crate) async fn prepare(
    app: tauri::AppHandle,
    target: Target,
    photo: Capture,
    solo: bool,
) -> Result<Preview, Fault> {
    tauri::async_runtime::spawn_blocking(move || {
        if !photo.scope.valid(&target.pet_id, solo)
            || !photo.scope.current(&app.state::<Profiles>(), &target)
        {
            return Err(Fault::Restricted);
        }
        app.state::<Previews>().photos.issue(target, photo)
    })
    .await
    .map_err(|_| Fault::Failed)?
}

#[cfg(test)]
mod tests {
    use super::*;
    use ai_fairy::session::DirectTarget;
    use image::RgbaImage;

    fn actor(pet_id: &str) -> Subject {
        Subject {
            pet_id: pet_id.into(),
            revision: 3,
            permitted: true,
        }
    }

    fn sample(count: u32) -> String {
        let mut image = RgbaImage::new(CELL * count, CELL);
        for i in 0..count {
            image.put_pixel(i * CELL, 0, image::Rgba([1, 2, 3, 255]));
            image.put_pixel(i * CELL, 1, image::Rgba([199, 99, 4, 0]));
        }
        let mut stream = Cursor::new(Vec::new());
        DynamicImage::ImageRgba8(image)
            .write_to(&mut stream, ImageFormat::Png)
            .unwrap();
        STANDARD.encode(stream.into_inner())
    }

    #[test]
    fn one_shot_ticket_binds_png_actor_service_and_session() {
        let target = Target {
            pet_id: "codex".into(),
            runtime: None,
            generation: 1,
            account_ref: None,
            session_id: Some("local".into()),
            direct: Some(DirectTarget {
                service_id: "server".into(),
                revision: 1,
                model: "model".into(),
                persona_revision: 0,
                memory_revision: 0,
            }),
        };
        let approvals = Approvals::default();
        let preview = approvals
            .issue(
                target.clone(),
                Capture {
                    png: sample(2),
                    scope: Scope {
                        subjects: vec![actor("codex"), actor("antigravity")],
                        service_revision: 1,
                    },
                },
            )
            .unwrap();
        let confirm = || Confirm {
            png: preview.png.clone(),
            token: preview.token.clone(),
            confirmed: true,
        };
        let changed = Target {
            session_id: Some("changed".into()),
            ..target.clone()
        };
        assert!(approvals.consume(&changed, confirm()).is_err());
        let mut changed = target.clone();
        changed.direct.as_mut().unwrap().revision += 1;
        assert!(approvals.consume(&changed, confirm()).is_err());
        assert!(approvals
            .consume(
                &target,
                Confirm {
                    confirmed: false,
                    ..confirm()
                }
            )
            .is_err());
        assert!(approvals
            .consume(
                &target,
                Confirm {
                    png: sample(1),
                    ..confirm()
                }
            )
            .is_err());
        let (scope, png) = approvals.consume(&target, confirm()).unwrap();
        assert!(scope.valid("codex", false));
        assert!(!scope.valid("codex", true));
        assert_eq!(png, preview.png);
        assert!(approvals.consume(&target, confirm()).is_err());
    }

    #[test]
    fn all_originals_must_be_permitted_visible_and_in_bounds() {
        let mut scope = Scope {
            subjects: vec![actor("codex")],
            service_revision: 1,
        };
        assert!(scope.valid("codex", true));
        assert!(!scope.valid("antigravity", true));
        scope.subjects.push(actor("codex"));
        assert!(!scope.valid("codex", false));
        scope.subjects[1] = actor("antigravity");
        scope.subjects[1].permitted = false;
        assert!(!scope.valid("codex", false));
        assert!(canonical(&sample(2), 1).is_err());
        assert!(canonical(&"A".repeat(MAX_BYTES * 2), 1).is_err());
        assert!(canonical("aW52YWxpZA==", 1).is_err());
        let clean = STANDARD.decode(canonical(&sample(3), 3).unwrap()).unwrap();
        let pixels = image::load_from_memory(&clean).unwrap().into_rgba8();
        assert_eq!(pixels.get_pixel(CELL * 2, 1).0, [0; 4]);
        assert_eq!(pixels.get_pixel(CELL * 2, 0).0, [1, 2, 3, 255]);
        let mut pixels = pixels;
        pixels.put_pixel(CELL, 0, image::Rgba([0; 4]));
        let mut stream = Cursor::new(Vec::new());
        DynamicImage::ImageRgba8(pixels)
            .write_to(&mut stream, ImageFormat::Png)
            .unwrap();
        assert!(canonical(&STANDARD.encode(stream.into_inner()), 3).is_err());
    }
}
