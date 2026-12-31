use ai_fairy::solo::{
    self,
    scope::{Instance, Preferences, Restore, Scope, Status},
    Manifest,
};
use serde::{Deserialize, Serialize};

pub const MAIN: &str = "solo-view";
pub const PANEL: &str = "solo-settings";
pub const DENIED: &str = "本窗口没有此权限";
pub const STORAGE: &str = "本机设置暂时无法保存，请检查磁盘空间或恢复备份";

#[cfg(any(test, feature = "solo-example"))]
pub fn verify(json: &[u8], payload: &[u8]) -> Result<(Manifest, Scope), &'static str> {
    let manifest = solo::read(json).map_err(|p| match p.code {
        "upgrade" => "内嵌清单版本不兼容，请联系作者重新导出",
        _ => "无法验证内嵌清单，请向作者索取完整文件",
    })?;
    validate(manifest, payload)
}

pub fn validate(manifest: Manifest, payload: &[u8]) -> Result<(Manifest, Scope), &'static str> {
    solo::archive::compatible(&manifest)?;
    let scope =
        Scope::verified(&manifest, payload).map_err(|_| "内嵌内容损坏，请向作者索取完整文件")?;
    Ok((manifest, scope))
}

#[cfg(any(windows, test))]
pub fn webview_available(version: Option<String>) -> Result<(), &'static str> {
    if version.is_none_or(|s| s.trim().is_empty()) {
        return Err("此电脑缺少 Microsoft Edge WebView2 运行时。请通过 Microsoft 官网下载安装 Evergreen Runtime，然后重新打开程序。\nhttps://developer.microsoft.com/microsoft-edge/webview2/");
    }
    Ok(())
}

pub fn local(url: &tauri::Url) -> bool {
    let origin = matches!(
        (url.scheme(), url.host_str()),
        ("tauri", Some("localhost")) | ("http" | "https", Some("tauri.localhost"))
    );
    origin
        && url.port().is_none()
        && url.username().is_empty()
        && url.password().is_none()
        && matches!(url.path(), "/" | "/index.html" | "")
        && url.query().is_none()
        && url.fragment().is_none()
}

#[derive(Debug, Copy, Clone, PartialEq, Eq)]
pub enum Role {
    Pet,
    Settings,
}
#[derive(Debug, Copy, Clone, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum Action {
    Settings,
    Show,
    Recall,
    Hide,
    Quit,
}

impl Role {
    pub fn check(label: &str, url: &tauri::Url) -> Result<Self, &'static str> {
        if !local(url) {
            return Err(DENIED);
        }
        match label {
            MAIN => Ok(Self::Pet),
            PANEL => Ok(Self::Settings),
            _ => Err(DENIED),
        }
    }
    pub fn require(self, expected: Self) -> Result<(), &'static str> {
        (self == expected).then_some(()).ok_or(DENIED)
    }
    pub fn allow(self, action: Action) -> Result<(), &'static str> {
        match action {
            Action::Settings => self.require(Self::Pet),
            Action::Show => self.require(Self::Settings),
            _ => Ok(()),
        }
    }
}

#[derive(Debug, Default, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Mode {
    #[default]
    Sync,
    Free,
}

#[derive(Debug, Default, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Copies {
    pub extra: u8,
    pub mode: Mode,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub enum Change {
    Scale(f64),
    Topmost(bool),
    Through(bool),
    Muted(bool),
    Copies(Copies),
    Restore(Restore),
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Info {
    pub key: String,
    pub manifest: Manifest,
    pub host_version: &'static str,
    pub preferences: Preferences,
    pub status: Status,
    pub copies: Copies,
    pub shown: bool,
    pub tray: bool,
    pub can_through: bool,
    pub can_topmost: bool,
}

pub struct Session {
    pub instance: Box<Instance>,
    pub(super) drag: super::placement::Tracker,
    pub copies: Copies,
    pub shown: bool,
    pub tray: bool,
    pub compatible: bool,
}

impl Session {
    pub fn new(instance: Box<Instance>) -> Self {
        Self {
            instance,
            drag: Default::default(),
            copies: Copies::default(),
            shown: true,
            tray: false,
            compatible: false,
        }
    }
    fn can_through(&self) -> bool {
        self.tray && !self.compatible && !cfg!(target_os = "linux")
    }
    pub fn prefs(&self) -> Preferences {
        let mut prefs = self.instance.preferences().clone();
        prefs.through &= self.can_through();
        prefs
    }
    pub fn info(&self, manifest: &Manifest) -> Info {
        Info {
            manifest: manifest.clone(),
            host_version: env!("CARGO_PKG_VERSION"),
            key: self.instance.scope().key().into(),
            preferences: self.prefs(),
            status: self.instance.status().clone(),
            copies: self.copies,
            shown: self.shown,
            tray: self.tray,
            can_through: self.can_through(),
            can_topmost: !self.compatible,
        }
    }
    pub fn change(&mut self, change: Change) -> Result<(), &'static str> {
        // Session limits affect the live window only. Preserve the saved
        // through preference when updating unrelated fields.
        let mut prefs = self.instance.preferences().clone();
        match change {
            Change::Copies(copies) => {
                if copies.extra > 2 {
                    return Err("临时分身最多两只");
                }
                self.copies = copies;
                return Ok(());
            }
            Change::Restore(source) => {
                self.instance.restore(source).map_err(|_| STORAGE)?;
                self.copies = Copies::default();
                return Ok(());
            }
            Change::Through(true) if !self.can_through() => return Err("当前桌面不支持穿透"),
            Change::Through(value) => prefs.through = value,
            Change::Muted(value) => prefs.muted = value,
            Change::Topmost(_) if self.compatible => return Err("兼容窗口不支持置顶"),
            Change::Topmost(value) => prefs.topmost = value,
            Change::Scale(value) => prefs.scale = value,
        }
        self.instance.save(prefs).map_err(|_| STORAGE)
    }
    pub fn moved(&mut self, position: [i32; 2]) {
        let mut prefs = self.instance.preferences().clone();
        if self.shown && prefs.position != Some(position) {
            prefs.position = Some(position);
            let _ = self.instance.save(prefs);
        }
    }
    pub fn restore_on_panel_close(&self) -> bool {
        !self.tray && !self.shown
    }
    pub fn scales(&self) -> Vec<f64> {
        vec![self.prefs().scale; usize::from(self.copies.extra) + 1]
    }
}
