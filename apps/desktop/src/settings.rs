use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::path::{Path, PathBuf};
use url::{Host, Url};

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Settings {
    pub server: String,
    pub remember: bool,
    pub maximized: bool,
    pub zoom: u16,
}
impl Default for Settings {
    fn default() -> Self {
        Self {
            server: String::new(),
            remember: false,
            maximized: false,
            zoom: 100,
        }
    }
}
pub fn origin(value: &str) -> Option<String> {
    if value.len() > 512
        || value
            .chars()
            .any(|c| c.is_control() || c.is_whitespace() || matches!(c, '\\' | '@' | '?' | '#'))
    {
        return None;
    }
    let (scheme, authority) = value.split_once("://")?;
    if authority.trim_end_matches('/').contains('/')
        || authority.ends_with("//")
        || !matches!(scheme, "http" | "https")
    {
        return None;
    }
    let authority = authority.trim_end_matches('/');
    if authority.ends_with(':') || authority.contains('%') {
        return None;
    }
    let url = Url::parse(value).ok()?;
    let local = match url.host()? {
        Host::Domain("localhost") => true,
        Host::Domain(name) if name.ends_with('.') => return None,
        Host::Ipv4(ip) => {
            // The URL parser also accepts shortened and non-decimal IPv4 forms.
            // Only grant local HTTP access to an address the user can read in full.
            if authority.split(':').next()? != ip.to_string() {
                return None;
            }
            ip.is_loopback()
        }
        Host::Ipv6(ip) => ip.is_loopback(),
        _ => false,
    };
    if (!local && url.scheme() != "https")
        || url.port() == Some(0)
        || url.path() != "/"
        || url.username() != ""
        || url.password().is_some()
    {
        return None;
    }
    Some(url.origin().ascii_serialization())
}
pub fn allowed(server: &str, target: &str) -> bool {
    Url::parse(target).is_ok_and(|url| {
        matches!(url.scheme(), "http" | "https")
            && url.username().is_empty()
            && url.password().is_none()
            && url.origin().ascii_serialization() == server
    })
}
impl Settings {
    pub fn parse(json: &str) -> Option<Self> {
        let mut settings: Settings = serde_json::from_str(json).ok()?;
        settings.server = origin(&settings.server)?;
        if !matches!(settings.zoom, 80 | 90 | 100 | 110 | 125 | 150) {
            return None;
        }
        Some(settings)
    }
    pub fn profile(&self, root: &Path) -> PathBuf {
        let hash = Sha256::digest(self.server.as_bytes());
        root.join(if self.remember { "profiles" } else { "private" })
            .join(format!("{hash:x}"))
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn accepts_https_and_local_development() {
        assert_eq!(
            origin("https://STORE.example:443/").unwrap(),
            "https://store.example"
        );
        for s in [
            "http://localhost:3000",
            "http://127.0.0.1:8080",
            "http://[::1]:8080",
            "https://inventory.lan:4443",
        ] {
            assert_eq!(origin(s).as_deref(), Some(s));
        }
    }
    #[test]
    fn rejects_ambiguous_destinations() {
        for value in [
            "file:///tmp",
            "https:////store",
            "http://localhost.invalid",
            "http://10.0.0.1",
            "https://u:p@host",
            "https://host?q=token",
            "https://host/#x",
            "https://host/foo/..",
            "https://host\\other",
            "https://host:0",
            "https://host:",
            "https://host.",
            "http://127.1:8080",
            "http://2130706433",
            "http://0177.0.0.1",
            "http://0x7f000001",
            "http://%6cocalhost",
            "https://192.0.02.1",
            "https://host\n",
        ] {
            assert_eq!(origin(value), None, "{value}");
        }
        let base = "https://store.example";
        assert!(allowed(base, "https://store.example/path?ok=true"));
        for other in [
            "http://store.example",
            "https://store.example:8443",
            "https://store.example.evil",
            "data:text/html,hi",
            "blob:https://store.example/id",
            "https://someone@store.example",
        ] {
            assert!(!allowed(base, other));
        }
    }
    #[test]
    fn profiles_are_separated_and_settings_cannot_include_credentials() {
        let mut s = Settings {
            server: "https://store.example".into(),
            ..Default::default()
        };
        let root = Path::new("root");
        let private = s.profile(root);
        s.remember = true;
        let persistent = s.profile(root);
        assert_ne!(persistent, private);
        s.server.push_str(":4433");
        assert_ne!(s.profile(root), persistent);
        assert!(Settings::parse(r#"{"server":"https://example","zoom":100,"remember":true,"maximized":false,"password":"bad"}"#).is_none());
        s.zoom = 0;
        assert!(Settings::parse(&serde_json::to_string(&s).unwrap()).is_none());
    }
}
