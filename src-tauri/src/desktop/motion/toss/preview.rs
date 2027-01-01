//! One bounded, read-only rehearsal. The synthetic stage has no windows,
//! profiles, live reservations, timers, or credentials.
use super::{
    rebound, simulate_with, Flight, Launch, Preset, Rect, SideImpact, Stage, WallHit, STEP,
};
use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Request {
    schema: u8,
    request_id: u32,
    preset: Preset,
    speed: i16,
    height: i16,
    side: SideImpact,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Preview {
    schema: u8,
    request_id: u32,
    ms: u64,
    spin: i16,
    // [ms, horizontal displacement, height above the floor].
    points: Vec<[i16; 3]>,
    stages: Vec<(u64, &'static str)>,
    walls: Vec<WallHit>,
    // First reflected speed and landing of the historical reference run.
    reference: Option<Reference>,
}

#[derive(Serialize)]
struct Reference {
    outgoing: f64,
    ms: u64,
    x: i16,
}

fn fixed(incoming: f64, hits: usize) -> f64 {
    if hits >= 3 {
        0.
    } else {
        -0.32 * incoming
    }
}

fn stages(f: &mut Flight) -> Vec<(u64, &'static str)> {
    let collision = ai_fairy::actions::builtin()
        .atoms
        .iter()
        .find(|atom| atom.id == "interaction:collision")
        .expect("bundled collision phase");
    let mut events = Vec::new();
    for ms in (0..f.ms).step_by(STEP as usize) {
        f.observe(ms);
        let cursor = f.progress.unwrap();
        let name = if cursor.hits > 0
            && ms - f.impacts[cursor.hits - 1] < u64::from(collision.duration_ms)
        {
            "collision"
        } else if cursor.falling {
            "falling"
        } else {
            "airborne"
        };
        if events.last().is_none_or(|&(_, prev)| prev != name) {
            events.push((ms, name));
        }
    }
    let end = match f.edge {
        Some((SideImpact::Peek, _)) => "peek",
        Some(_) => "stop",
        None if f.hard => "land-hard",
        None => "land-soft",
    };
    events.push((f.ms, end));
    events
}

pub(crate) fn run(label: &str, request: Request) -> Result<Preview, &'static str> {
    if label != crate::desktop::MAIN {
        return Err("仅小屋可试抛");
    }
    let Request {
        schema,
        request_id,
        preset,
        speed,
        height,
        side,
    } = request;
    if schema != 1
        || request_id == 0
        || !(-1600..=1600).contains(&speed)
        || !(20..=600).contains(&height)
    {
        return Err("试抛参数或版本无效");
    }
    let stage = Stage {
        work: Rect {
            x: 0.,
            y: 0.,
            w: 1200.,
            h: 700.,
        },
        scale: 1.,
        obstacles: Vec::new(),
        visit: None,
    };
    let body = Rect {
        x: 550.,
        y: 600. - f64::from(height),
        w: 100.,
        h: 100.,
    };
    let speed = f64::from(speed);
    let launch = Launch {
        preset,
        side_impact: side,
        velocity: super::super::release::throw_velocity([speed, -0.4 * speed.abs()]),
        silhouette: None,
        quota: None,
    };
    let route = simulate_with(&stage, body, launch, None, rebound).ok_or("本次试抛无法安全结束")?;
    let mut flight = route.flight.ok_or("缺少试抛轨迹")?;
    let reference = if side == SideImpact::Bounce && !flight.walls.is_empty() {
        let other = simulate_with(&stage, body, launch, None, fixed).ok_or("无法生成对照轨迹")?;
        let legacy = other.flight.as_ref().ok_or("缺少对照轨迹")?;
        legacy.walls.first().map(|hit| Reference {
            outgoing: hit.outgoing,
            ms: legacy.ms,
            x: other.sample(1.)[0].0 as i16,
        })
    } else {
        None
    };
    // Keep every contact and turn. Ordinary arcs need just one keyframe
    // every 40ms; interpolation is purely visual and never decides a hit.
    let points: Vec<_> = route
        .knots
        .iter()
        .enumerate()
        .filter_map(|(i, (_, p))| {
            let ms = i as u64 * STEP;
            (i.is_multiple_of(4)
                || ms == flight.ms
                || flight.impacts.contains(&ms)
                || flight.turns.iter().any(|t| t.0 == ms))
            .then_some([ms as i16, p[0].0 as i16, height - p[0].1 as i16])
        })
        .collect();
    let stages = stages(&mut flight);
    if points.len() > 120 || stages.len() > 24 || flight.walls.len() > 4 {
        return Err("试抛数据超出上限");
    }
    Ok(Preview {
        schema,
        request_id,
        ms: flight.ms,
        spin: flight.spin,
        points,
        stages,
        walls: flight.walls,
        reference,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    fn request() -> Request {
        Request {
            schema: 1,
            request_id: 41,
            preset: Preset::Normal,
            speed: 950,
            height: 340,
            side: SideImpact::Bounce,
        }
    }

    #[test]
    fn projected_receipts_match_the_shared_css_playback_cases() {
        let input: Vec<serde_json::Value> = serde_json::from_str(include_str!(
            "../../../../../src/play/sideImpact.fixture.json"
        ))
        .unwrap();
        let mut cases = Vec::new();
        for row in input {
            for direction in [-1, 1] {
                for side in [SideImpact::Bounce, SideImpact::Peek, SideImpact::Stop] {
                    let speed = direction * row["speed"].as_i64().unwrap() as i16;
                    let p = run(
                        "main",
                        Request {
                            speed,
                            side,
                            height: row["height"].as_i64().unwrap() as i16,
                            preset: serde_json::from_value(row["preset"].clone()).unwrap(),
                            ..request()
                        },
                    )
                    .unwrap();
                    cases.push(serde_json::json!({"preset": row["preset"], "speed": speed,
                        "side": side, "plan": p}));
                }
            }
        }
        // Compare the exact serialized receipt. Parsing a decimal back into
        // f64 can differ by one ULP depending on the enabled JSON features.
        let fixture = include_str!("../../../../../tests/fixtures/toss-plans.json");
        assert_eq!(
            serde_json::to_string(&cases).unwrap(),
            fixture.split_whitespace().collect::<String>()
        );
    }

    #[test]
    fn first_paint_rehearsals_follow_native_high_and_low_drops() {
        let drops = [600, 20].map(|height| {
            let plan = run(
                "main",
                Request {
                    speed: 0,
                    height,
                    ..request()
                },
            )
            .unwrap();
            serde_json::json!({ "height": height, "plan": plan })
        });
        let fixture = include_str!("../../../../../tests/fixtures/toss-first-paint.json");
        assert_eq!(
            serde_json::to_value(drops).unwrap(),
            serde_json::from_str::<serde_json::Value>(fixture).unwrap()
        );
    }

    #[test]
    fn preview_uses_the_same_gentle_release_gate() {
        assert_eq!(
            super::super::super::release::throw_velocity([650., 0.]),
            [650., 0.]
        );
        for speed in [-600, 0, 600] {
            let p = run("main", Request { speed, ..request() }).unwrap();
            assert!(p.points.iter().all(|p| p[1] == 0));
            assert!(p.walls.is_empty());
        }
    }

    #[test]
    fn only_the_house_can_request_a_bounded_synthetic_stage() {
        let base = request();
        assert!(run("pet-a", base).is_err());
        for invalid in [
            Request { schema: 2, ..base },
            Request {
                request_id: 0,
                ..base
            },
            Request {
                speed: 1601,
                ..base
            },
            Request {
                speed: -1601,
                ..base
            },
            Request { height: 19, ..base },
            Request {
                height: 601,
                ..base
            },
        ] {
            assert!(run("main", invalid).is_err());
        }
        assert!(serde_json::from_str::<Request>(r#"{"schema":1,"requestId":2,"preset":"normal","speed":0,"height":40,"side":"peek","right":true}"#).is_err());
    }

    #[test]
    fn compare_against_a_second_run_with_only_the_old_restitution_changed() {
        let preview = run("main", request()).unwrap();
        assert_eq!(preview.request_id, 41);
        assert_eq!(preview.ms, 1070);
        assert_eq!(preview.stages.last(), Some(&(1070, "land-hard")));
        assert!(preview.points.iter().any(|p| p[0] == 580 && p[1] == 550));
        assert_eq!(preview.walls[0].at_ms, 580);
        let legacy = preview.reference.unwrap();
        assert_eq!(legacy.outgoing, -304.);
        assert_ne!(legacy.x, preview.points.last().unwrap()[1]);
        for (side, end) in [(SideImpact::Stop, "stop"), (SideImpact::Peek, "peek")] {
            let p = run("main", Request { side, ..request() }).unwrap();
            assert_eq!(p.stages.last(), Some(&(580, end)));
            assert_eq!(p.points.last(), Some(&[580, 550, 176]));
            assert_eq!(p.spin, 0);
            assert!(p.reference.is_none());
        }
    }

    #[test]
    fn all_profiles_share_bounded_clocked_receipts_without_a_frame_stream() {
        for preset in [Preset::Normal, Preset::Spring, Preset::Heavy, Preset::Glide] {
            for speed in [-1600, -950, 0, 950, 1600] {
                for height in [20, 340, 600] {
                    for side in [SideImpact::Bounce, SideImpact::Stop, SideImpact::Peek] {
                        let p = run(
                            "main",
                            Request {
                                preset,
                                speed,
                                height,
                                side,
                                ..request()
                            },
                        )
                        .unwrap();
                        assert_eq!(p.points[0], [0, 0, height]);
                        assert_eq!(p.points.last().unwrap()[0] as u64, p.ms);
                        assert!(p
                            .points
                            .windows(2)
                            .all(|w| w[0][0] < w[1][0] && w[1][0] - w[0][0] <= 40));
                        assert!(p.stages.windows(2).all(|w| w[0].0 < w[1].0));
                        assert!(serde_json::to_vec(&p).unwrap().len() < 4096);
                    }
                }
            }
        }
    }
}
