//! Civil-time recurrence is evaluated only in the calendar worker. The
//! production offset provider uses bundled SQLite's platform localtime, the
//! same local clock used by the native bond book. Tests inject transitions.
use super::{Kind, Plan};
use time::{Date, Duration, Month, OffsetDateTime, Time};

pub(super) type Zone<'a> = dyn Fn(i64) -> Option<i64> + 'a;

pub(super) fn local(db: &rusqlite::Connection, second: i64) -> Option<i64> {
    db.prepare("SELECT unixepoch(?1, 'unixepoch','localtime') - ?1")
        .ok()?
        .query_row([second], |row| row.get(0))
        .ok()
}

pub(super) fn date(value: &str) -> Option<Date> {
    let mut parts = value.split('-');
    let year = parts.next()?.parse().ok()?;
    let month = Month::try_from(parts.next()?.parse::<u8>().ok()?).ok()?;
    let day = parts.next()?.parse().ok()?;
    let parsed = Date::from_calendar_date(year, month, day).ok()?;
    (value.len() == 10 && parsed.to_string() == value).then_some(parsed)
}

pub(super) fn hour(value: &str) -> Option<Time> {
    let (h, m) = value.split_once(':')?;
    if h.len() != 2 || m.len() != 2 || !h.bytes().chain(m.bytes()).all(|c| c.is_ascii_digit()) {
        return None;
    }
    Time::from_hms(h.parse().ok()?, m.parse().ok()?, 0).ok()
}

// Check offsets on both sides, choosing the first real instant in a fold.
// In a spring gap find the first real minute after the local jump.
fn wall(day: Date, time: Time, offset: &Zone<'_>) -> Option<i64> {
    let requested = day.with_time(time).assume_utc().unix_timestamp();
    let before = offset(requested - 129600)?;
    let after = offset(requested + 129600)?;
    let mut lo = requested - before.max(after);
    let mut hi = requested - before.min(after);
    if offset(lo)? + lo == requested {
        return Some(lo * 1000);
    }
    if offset(hi)? + hi == requested {
        return Some(hi * 1000);
    }
    if before >= after {
        return None;
    }
    while lo + 1 < hi {
        let mid = lo + (hi - lo) / 2;
        if offset(mid)? + mid >= requested {
            hi = mid
        } else {
            lo = mid
        }
    }
    let local = hi + offset(hi)?;
    (OffsetDateTime::from_unix_timestamp(local).ok()?.date() == day).then_some(hi * 1000)
}

#[derive(Clone, Debug, PartialEq)]
pub(super) struct Occurrence {
    pub at: i64,
    pub stamp: String,
    pub until: Option<i64>,
}

pub(super) fn occurrence(
    plan: &Plan,
    now: i64,
    future: bool,
    first: Option<i64>,
    zone: &Zone<'_>,
) -> Option<Occurrence> {
    let p = &plan.entry;
    let accept = |at, stamp: String| {
        (at >= plan.since
            && (at > now) == future
            && plan.through.as_ref().is_none_or(|done| done < &stamp))
        .then_some(Occurrence {
            at,
            stamp,
            until: None,
        })
    };
    if p.kind == Kind::Delay {
        let at = plan.since + i64::from(p.minutes) * 60_000;
        return accept(at, at.to_string());
    }
    let first = if p.kind == Kind::Bond {
        let n = first?;
        date(&format!(
            "{:04}-{:02}-{:02}",
            n / 10000,
            n / 100 % 100,
            n % 100
        ))?
    } else {
        date(&p.date)?
    };
    let seconds = now.div_euclid(1000);
    let today = OffsetDateTime::from_unix_timestamp(seconds + zone(seconds)?)
        .ok()?
        .date();
    if let Some(rest) = &p.rest {
        let step = i64::from(p.minutes) * 60_000;
        let start = hour(&rest.start)?;
        let end = hour(&rest.end)?;
        let cursor = if future {
            now.max(
                plan.through
                    .as_ref()
                    .and_then(|s| s.parse().ok())
                    .unwrap_or(0),
            )
        } else {
            now
        };
        // Jump directly to one slot per eligible day. A missed week costs
        // the same as a missed minute. Use elapsed time inside local bounds.
        for distance in 0..=14 {
            let day =
                today.checked_add(Duration::days(if future { distance } else { -distance }))?;
            if !rest.days.contains(&day.weekday().number_days_from_sunday()) {
                continue;
            }
            let (Some(open), Some(close)) = (wall(day, start, zone), wall(day, end, zone)) else {
                continue;
            };
            let base = open.max(plan.since);
            let last = (close - base - 1).div_euclid(step);
            let index = (cursor - base).div_euclid(step);
            let index = if future {
                (index + 1).max(1)
            } else {
                index.min(last)
            };
            if (1..=last).contains(&index) {
                let at = base + index * step;
                let mut item = accept(at, format!("{at:016}"))?;
                item.until = Some(close.min(at + step));
                return Some(item);
            }
            if !future && open <= plan.since {
                break;
            }
        }
        return None;
    }
    let time = hour(&p.time)?;
    for index in 0..=8 {
        let delta = if future { index } else { -index };
        let day = match p.kind {
            Kind::Daily | Kind::Weekly => {
                let d = today.checked_add(Duration::days(i64::from(delta)))?;
                if p.kind == Kind::Weekly && d.weekday().number_days_from_sunday() != p.weekday {
                    continue;
                }
                d
            }
            Kind::Once => first,
            _ => {
                let Ok(d) =
                    Date::from_calendar_date(today.year() + delta, first.month(), first.day())
                else {
                    continue;
                };
                if p.kind == Kind::Bond && d <= first {
                    continue;
                }
                d
            }
        };
        if let Some(at) = wall(day, time, zone) {
            if let Some(item) = accept(at, format!("{day}T{}", p.time)) {
                return Some(item);
            }
            if (future && at > now && plan.through.is_none()) || (!future && at <= now) {
                return None;
            }
        }
        if p.kind == Kind::Once {
            break;
        }
    }
    None
}
