//! A stride is a single bounded move along a freshly observed support.
//! Never queue destinations or accumulate missed distance across a pause.
use std::time::{Duration, Instant};

// One cycle of interaction:ledge-walk (8 frames at 12 fps).
pub(super) const CYCLE_MS: u64 = 667;
const START: Duration = Duration::from_millis(1200);
const TURN: Duration = Duration::from_millis(900);

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum Gait {
    Automatic,
    Manual,
}

#[derive(Default, Debug, PartialEq, Eq)]
pub(super) enum Stride {
    #[default]
    Fresh,
    Stopped,
    Heading {
        right: bool,
        gait: Gait,
        after: Instant,
    },
}

impl Stride {
    pub(super) fn start(&mut self, now: Instant, right: bool) {
        *self = Self::Heading {
            right,
            gait: Gait::Manual,
            after: now,
        };
    }

    pub(super) fn stop(&mut self) {
        *self = Self::Stopped;
    }

    /// The span contains the whole visible body, not just its centre.
    /// The sweep additionally checks the full native window against other
    /// actors, exclusion zones and the work area. Use whole physical pixels
    /// so rounding a device position cannot step outside the measured span.
    pub(super) fn advance(
        &mut self,
        now: Instant,
        auto: bool,
        (x, width): (f64, f64),
        (left, right): (f64, f64),
        scale: f64,
        safe: impl Fn(f64) -> bool,
    ) -> Option<(f64, Gait)> {
        let back = (x - left).floor();
        let ahead = (right - (x + width)).floor();
        if ![back, ahead, scale, width].into_iter().all(f64::is_finite)
            || back < 0.
            || ahead < 0.
            || width <= 0.
            || scale <= 0.
        {
            self.stop();
            return None;
        }

        let (to_right, gait) = match *self {
            Self::Fresh if auto => {
                *self = Self::Heading {
                    right: ahead >= back,
                    gait: Gait::Automatic,
                    after: now + START,
                };
                return None;
            }
            Self::Fresh | Self::Stopped => return None,
            Self::Heading {
                gait: Gait::Automatic,
                ..
            } if !auto => {
                *self = Self::Fresh;
                return None;
            }
            Self::Heading { after, .. } if now < after => return None,
            Self::Heading { right, gait, .. } => (right, gait),
        };

        let minimum = (12. * scale).ceil();
        let reach = (width * 0.42).clamp(24. * scale, 56. * scale).floor();
        let step = |forward| {
            let sign = if forward { 1. } else { -1. };
            let available = if forward { ahead } else { back };
            // Absorb a short final remainder into this gait cycle so the
            // actor can reach the endpoint without a tiny extra shuffle.
            let mut pixels = if available < reach + minimum {
                available
            } else {
                reach
            }
            .min(f64::from(i32::MAX));
            if pixels < minimum || !safe(sign * minimum) {
                return None;
            }
            // Swept collision is monotone in one direction. Stop just before
            // a bystander rather than jumping across it or abandoning support.
            if !safe(sign * pixels) {
                let mut low = minimum;
                while pixels - low > 1. {
                    let middle = ((low + pixels) / 2.).floor();
                    if safe(sign * middle) {
                        low = middle;
                    } else {
                        pixels = middle;
                    }
                }
                pixels = low;
            }
            Some(pixels * sign)
        };

        if let Some(dx) = step(to_right) {
            *self = Self::Heading {
                right: to_right,
                gait,
                after: now + Duration::from_millis(CYCLE_MS),
            };
            return Some((dx, gait));
        }

        // A manual command is permission for only one direction. Reversing
        // after a stop requires the independent automatic walking grant.
        if !auto {
            self.stop();
        } else {
            let turn = step(!to_right).is_some();
            *self = Self::Heading {
                right: if turn { !to_right } else { to_right },
                gait: Gait::Automatic,
                after: now + TURN,
            };
        }
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn automatic_steps_use_the_current_clock_without_catching_up_after_a_pause() {
        let now = Instant::now();
        let mut stride = Stride::default();
        let lane = (-840., -400.);
        let mut advance = |time, x| stride.advance(time, true, (x, 100.), lane, 1., |_| true);
        assert_eq!(advance(now, -800.), None);
        assert_eq!(advance(now + START - Duration::from_millis(1), -800.), None);
        assert_eq!(advance(now + START, -800.), Some((42., Gait::Automatic)));
        assert_eq!(advance(now + START, -758.), None);
        let later = now + Duration::from_secs(30);
        assert_eq!(advance(later, -758.), Some((42., Gait::Automatic)));
        assert_eq!(advance(later, -716.), None);
    }

    #[test]
    fn manual_go_stop_and_redirect_are_immediate_and_do_not_grant_automatic_motion() {
        let now = Instant::now();
        let mut stride = Stride::default();
        let lane = (50., 400.);
        let body = (170., 100.);
        assert!(stride
            .advance(now, false, body, lane, 1., |_| true)
            .is_none());
        for right in [true, false] {
            stride.start(now, right);
            assert_eq!(
                stride.advance(now, false, body, lane, 1., |_| true),
                Some((if right { 42. } else { -42. }, Gait::Manual))
            );
        }
        stride.stop();
        assert!(stride
            .advance(now + START, true, body, lane, 1., |_| true)
            .is_none());
        stride.start(now, false);
        assert!(stride
            .advance(now, false, (50., 100.), lane, 1., |_| true)
            .is_none());
        assert_eq!(stride, Stride::Stopped);
    }

    #[test]
    fn each_direction_is_limited_to_the_same_visible_interval_and_turns_only_after_rest() {
        for scale in [1., 1.5, 2.] {
            for logical_width in [168., 460.] {
                let mut stride = Stride::default();
                let now = Instant::now();
                let end = logical_width * scale;
                let edge = end - 100. * scale;
                let mut walk =
                    |t, x| stride.advance(t, true, (x, 100. * scale), (0., end), scale, |_| true);
                assert!(walk(now, edge).is_none());
                let t = now + START;
                let (left, _) = walk(t, edge).unwrap();
                assert!(left < 0. && edge + left >= 0.);
                let mut x = edge + left;
                let mut t = t + Duration::from_millis(CYCLE_MS);
                while x > 0. {
                    let (dx, _) = walk(t, x).unwrap();
                    assert!(dx < 0. && x + dx >= 0.);
                    x += dx;
                    t += Duration::from_millis(CYCLE_MS);
                }
                assert!(walk(t, x).is_none());
                assert!(walk(t + TURN - Duration::from_millis(1), 0.).is_none());
                let (right, _) = walk(t + TURN, 0.).unwrap();
                assert!(right > 0. && right <= edge);
            }
        }
    }

    #[test]
    fn bystander_or_occluder_can_shorten_a_step_but_never_be_crossed() {
        let now = Instant::now();
        let mut stride = Stride::default();
        stride.start(now, true);
        let body = (100., 100.);
        assert_eq!(
            stride.advance(now, true, body, (50., 800.), 1., |x| x <= 23.75),
            Some((23., Gait::Manual))
        );
        let next = now + Duration::from_secs(1);
        let body = (123., 100.);
        assert_eq!(
            stride.advance(next, true, body, (50., 223.75), 1., |_| true),
            None
        );
        let step = stride.advance(next + TURN, true, body, (50., 800.), 1., |_| true);
        assert_eq!(step, Some((-42., Gait::Automatic)));
        assert_eq!(
            stride.advance(next + TURN * 2, false, body, (50., 800.), 1., |_| true),
            None
        );
        assert_eq!(stride, Stride::Fresh);
    }

    #[test]
    fn narrow_slivers_are_stationary_and_invalid_support_cannot_resume_a_command() {
        let now = Instant::now();
        let mut stride = Stride::default();
        stride.start(now, true);
        for tick in 0..5 {
            let t = now + TURN * tick;
            let output = stride.advance(t, true, (0., 80.), (0., 89.), 1., |_| panic!("no room"));
            assert_eq!(output, None);
        }
        assert!(matches!(stride, Stride::Heading { right: true, .. }));
        for span in [(f64::NAN, 800.), (1., 800.), (0., 79.)] {
            stride.start(now, true);
            assert!(stride
                .advance(now, true, (0., 80.), span, 1., |_| true)
                .is_none());
            assert_eq!(stride, Stride::Stopped);
        }
    }
}
