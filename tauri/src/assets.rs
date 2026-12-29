//! The window's pages: those built into this program, or a quick update's
//! (electron/quick-update.js), from the folder the Node part names when it
//! asks for a window. The Node part has checked that folder's signature and
//! every file in it at this start, and names it over the line only it holds
//! the key of. A file the folder does not have is the built-in one.

use std::borrow::Cow;
use std::path::PathBuf;
use std::sync::RwLock;
use tauri::utils::assets::{AssetKey, AssetsIter, CspHash};
use tauri::{Assets, Wry};

static FOLDER: RwLock<Option<PathBuf>> = RwLock::new(None);

/// Where the next window's pages come from; none: this program's own.
pub fn from(dir: Option<&str>) {
    *FOLDER.write().unwrap_or_else(|e| e.into_inner()) = dir.map(PathBuf::from).filter(|d| d.is_absolute() && d.join("index.html").is_file());
}

fn file(key: &str) -> Option<Vec<u8>> {
    let dir = FOLDER.read().unwrap_or_else(|e| e.into_inner()).clone()?;
    let mut p = dir;
    for part in key.split('/').filter(|s| !s.is_empty()) {
        if part == "." || part == ".." || part.contains(['\\', ':', '\0']) { return None; }
        p.push(part);
    }
    if p.is_file() { std::fs::read(p).ok() } else { None }
}

pub struct Pages(pub Box<dyn Assets<Wry>>);

impl Assets<Wry> for Pages {
    fn setup(&self, app: &tauri::App<Wry>) { self.0.setup(app) }
    fn get(&self, key: &AssetKey) -> Option<Cow<'_, [u8]>> { file(key.as_ref()).map(Cow::Owned).or_else(|| self.0.get(key)) }
    fn iter(&self) -> Box<AssetsIter<'_>> { self.0.iter() }
    fn csp_hashes(&self, html_path: &AssetKey) -> Box<dyn Iterator<Item = CspHash<'_>> + '_> { self.0.csp_hashes(html_path) }
}

/// In the context only while its own pages are taken out of it (main.rs).
pub struct Nothing;

impl Assets<Wry> for Nothing {
    fn get(&self, _key: &AssetKey) -> Option<Cow<'_, [u8]>> { None }
    fn iter(&self) -> Box<AssetsIter<'_>> { Box::new(std::iter::empty()) }
    fn csp_hashes(&self, _html_path: &AssetKey) -> Box<dyn Iterator<Item = CspHash<'_>> + '_> { Box::new(std::iter::empty()) }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_file_of_the_folder_and_nothing_outside_it() {
        let d = std::env::temp_dir().join(format!("shroudly-assets-{}", std::process::id()));
        std::fs::create_dir_all(d.join("out/_next")).unwrap();
        std::fs::write(d.join("out/index.html"), "new").unwrap();
        std::fs::write(d.join("out/_next/a.js"), "js").unwrap();
        std::fs::write(d.join("secret"), "no").unwrap();
        from(Some("relative/out"));
        assert!(file("/index.html").is_none());
        from(d.join("out").to_str());
        assert_eq!(file("/index.html").as_deref(), Some(&b"new"[..]));
        assert_eq!(file("/_next/a.js").as_deref(), Some(&b"js"[..]));
        for k in ["/../secret", "/_next/../../secret", "/missing.js", "/_next", "/..\\secret", "/"] { assert!(file(k).is_none(), "{k}"); }
        from(None);
        assert!(file("/index.html").is_none());
        let _ = std::fs::remove_dir_all(d);
    }
}
