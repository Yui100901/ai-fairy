//! One granted desktop association, independent of the house service.
use super::{
    install::Installs,
    policy::Policy,
    presence::{self, Sample},
    Binding, Mode, PetId, Provider,
};
use std::{path::Path, time::Instant};

#[derive(Clone)]
pub(crate) struct Scan {
    binding: Binding,
    installs: Installs,
}
pub(crate) struct Observation(Option<Sample>, bool);
impl Scan {
    pub(crate) fn run(self) -> Observation {
        // The shared scanner returns immediately for a resident, without
        // enumerating processes. Full-screen quiet still applies.
        Observation(
            presence::scan(&[self.binding], &self.installs),
            presence::fullscreen(),
        )
    }
}

pub(crate) struct Companion {
    scan: Scan,
    policy: Policy,
}
impl Companion {
    pub(crate) fn new(
        pet: PetId,
        mode: Mode,
        provider: Provider,
        home: &Path,
        shown: bool,
    ) -> Result<Self, String> {
        if !matches!(
            (mode, provider),
            (Mode::Resident, Provider::Unbound)
                | (
                    Mode::Follow,
                    Provider::Codex | Provider::Antigravity | Provider::Dsh
                )
        ) {
            return Err("请选择受支持的本机软件或常驻模式。".into());
        }
        let binding = (pet, mode, provider);
        let mut policy = Policy::default();
        policy.bind(&[binding]);
        policy.applied(pet.as_str(), shown);
        Ok(Self {
            scan: Scan {
                binding,
                installs: Installs::load(home),
            },
            policy,
        })
    }
    pub(crate) fn binding(&self) -> (Mode, Provider) {
        (self.scan.binding.1, self.scan.binding.2)
    }
    pub(crate) fn selected(&self) -> bool {
        self.scan
            .installs
            .flags()
            .get(self.scan.binding.2.as_str())
            .copied()
            .unwrap_or(false)
    }
    pub(crate) fn install(&mut self, home: &Path, path: Option<&Path>) -> Result<(), String> {
        let mut next = self.scan.installs.clone();
        next.update(self.scan.binding.2, path)?;
        next.save(home)?;
        self.scan.installs = next;
        Ok(())
    }
    pub(crate) fn manual(&mut self, shown: bool) {
        self.policy.manual(self.scan.binding.0.as_str(), shown);
    }
    pub(crate) fn begin(&self) -> Scan {
        self.scan.clone()
    }
    pub(crate) fn observe(
        &mut self,
        result: Observation,
        now: Instant,
        busy: bool,
    ) -> Option<bool> {
        self.policy
            .changes(result.0, result.1, now, |_| busy)
            .1
            .first()
            .map(|(_, visible)| *visible)
    }
    pub(crate) fn applied(&mut self, visible: bool) {
        self.policy.applied(self.scan.binding.0.as_str(), visible)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    #[test]
    fn solo_follow_preserves_manual_choice_across_restarts_and_full_screen() {
        let home = tempfile::tempdir().unwrap();
        let mut pet = Companion::new(
            PetId::Codex,
            Mode::Follow,
            Provider::Codex,
            home.path(),
            true,
        )
        .unwrap();
        let start = Instant::now();
        let mut update = |runs: &[(u32, u64)], seconds: u64, full: bool, manual: Option<bool>| {
            if let Some(shown) = manual {
                pet.manual(shown);
            }
            let result = pet.observe(
                Observation(Some(Sample::mock([("codex", runs)])), full),
                start + Duration::from_secs(seconds),
                false,
            );
            if let Some(visible) = result {
                pet.applied(visible);
            }
            result
        };
        assert_eq!(update(&[], 0, false, None), Some(false));
        assert_eq!(update(&[(1, 1), (2, 2)], 1, false, None), Some(true));
        assert_eq!(update(&[(1, 1)], 2, true, None), Some(false));
        assert_eq!(update(&[(1, 1)], 3, false, None), Some(true));
        assert_eq!(update(&[(1, 1)], 4, false, Some(false)), None);
        assert_eq!(update(&[(1, 9)], 9, false, None), Some(true));
        assert_eq!(update(&[], 10, false, None), None);
        assert_eq!(update(&[], 26, false, None), Some(false));
        assert_eq!(update(&[], 27, false, Some(true)), None);
        assert_eq!(update(&[], 60, false, None), None);
    }

    #[test]
    fn solo_invalid_program_path_does_not_replace_the_native_install_selection() {
        let home = tempfile::tempdir().unwrap();
        let mut pet = Companion::new(
            PetId::Codex,
            Mode::Follow,
            Provider::Codex,
            home.path(),
            true,
        )
        .unwrap();
        let missing = home.path().join("missing").join("Codex.exe");
        assert!(pet.install(home.path(), Some(&missing)).is_err());
        assert!(!pet.selected());
        assert_eq!(std::fs::read_dir(home.path()).unwrap().count(), 0);
    }
}
