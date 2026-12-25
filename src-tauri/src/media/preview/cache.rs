//! Disk cache of preview segments (`<root>/<sha1(id)>-<first>/<s>.mp4`), the clip editor's 720p copies and
//! the clip videos downloaded from Fireshare (`downloads.rs`), LRU by total size. A file's mtime is its last
//! use: hits touch it, eviction removes the oldest first. What the clip editor needs now always stays.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::SystemTime;

use steamreplay_core::media::pyramid::cache_stem;

use super::downloads::{self, Downloads};
use crate::fireshare::ETAG;

pub const DEFAULT_LIMIT_MB: u32 = 2048;
/// Where jobs put their temp files. Emptied on start.
const TMP: &str = "tmp";

pub struct PreviewCache {
    pub root: PathBuf,
    pub downloads: Downloads,
    /// The file the clip editor plays.
    playing: Mutex<Option<PathBuf>>,
    limit_bytes: AtomicU64,
}

impl PreviewCache {
    pub fn new(root: PathBuf, limit_mb: u32) -> Self {
        let _ = std::fs::remove_dir_all(root.join(TMP));
        Self {
            downloads: Downloads::new(&root),
            root,
            playing: Mutex::default(),
            limit_bytes: AtomicU64::new(mb(limit_mb)),
        }
    }

    pub fn tmp_dir(&self) -> PathBuf {
        self.root.join(TMP)
    }

    /// Segment indexes are counted from the first chunk on disk, so the folder includes it:
    /// after pruning, old files are not reused. The suffix is the preview height: the 360p
    /// segments from before M11 are not reused either.
    pub fn session_dir(&self, id: &str, first: u32) -> PathBuf {
        self.root.join(format!("{}-{first}-720", cache_stem(id)))
    }

    pub fn set_limit_mb(&self, limit_mb: u32) {
        self.limit_bytes.store(mb(limit_mb), Ordering::Relaxed);
    }

    pub fn limit_bytes(&self) -> u64 {
        self.limit_bytes.load(Ordering::Relaxed)
    }

    /// Marks a cached file as just used. A download keeps its own mtime, which its waveform and its 720p
    /// copy are named after; the note beside it has the last use.
    pub fn touch(&self, path: &Path) {
        let note = self.downloads.has(path).then(|| path.with_extension(ETAG));
        if let Ok(f) = std::fs::File::options().write(true).open(note.as_deref().unwrap_or(path)) {
            let _ = f.set_modified(SystemTime::now());
        }
    }

    /// The file the clip editor plays from now on, which stays; `None` once it closes.
    pub fn set_playing(&self, path: Option<PathBuf>) {
        *self.playing.lock().expect("playing lock") = path;
    }

    /// Whether the clip editor needs this file now.
    pub fn is_in_use(&self, path: &Path) -> bool {
        self.downloads.is_needed(path) || self.playing.lock().expect("playing lock").as_deref() == Some(path)
    }

    /// Deletes the least recently used files until the cache fits the limit or only files in use are left.
    /// Blocking.
    pub fn evict(&self) {
        self.evict_to(self.limit_bytes());
    }

    /// The same for any limit. Removes folders that became empty. Returns how many entries stayed because
    /// they are in use.
    fn evict_to(&self, limit: u64) -> u32 {
        let mut entries = self.entries();
        let mut total: u64 = entries.iter().map(|e| e.size).sum();
        entries.sort_by_key(|e| e.used);
        let mut in_use = 0;
        for entry in entries {
            if total <= limit {
                break;
            }
            if entry.files.iter().any(|f| self.is_in_use(f)) {
                in_use += 1;
                continue;
            }
            if entry.files.iter().all(|f| std::fs::remove_file(f).is_ok()) {
                total -= entry.size;
            }
            if let Some(dir) = entry.files.first().and_then(|f| f.parent()) {
                let _ = std::fs::remove_dir(dir); // only succeeds when empty
            }
        }
        in_use
    }

    /// Removes this session's folders for other `first` chunk numbers. Blocking.
    pub fn remove_stale_sessions(&self, id: &str, first: u32) {
        let keep = self.session_dir(id, first);
        let prefix = format!("{}-", cache_stem(id));
        let Ok(rd) = std::fs::read_dir(&self.root) else { return };
        for entry in rd.flatten() {
            let path = entry.path();
            let is_session = entry.file_name().to_str().is_some_and(|n| n.starts_with(&prefix));
            if is_session && path != keep {
                log::info!("removing stale preview cache {}", path.display());
                let _ = std::fs::remove_dir_all(&path);
            }
        }
    }

    /// Total size of all cached files.
    pub fn size(&self) -> u64 {
        self.entries().iter().map(|e| e.size).sum()
    }

    /// Deletes every cached file that is not in use, and returns how many are. Blocking.
    pub fn clear(&self) -> u32 {
        self.evict_to(0)
    }

    /// Every finished segment or copy (`*.mp4`) one folder below the root, and every download, finished or
    /// not, as one entry with its note.
    fn entries(&self) -> Vec<Entry> {
        let mut out = Vec::new();
        let mut downloads: BTreeMap<PathBuf, Entry> = BTreeMap::new();
        let Ok(dirs) = std::fs::read_dir(&self.root) else { return out };
        for dir in dirs.flatten() {
            if dir.file_name() == TMP {
                continue;
            }
            let is_downloads = dir.file_name() == downloads::DIR;
            let Ok(files) = std::fs::read_dir(dir.path()) else { continue };
            for f in files.flatten() {
                let path = f.path();
                let Ok(meta) = f.metadata() else { continue };
                let used = meta.modified().unwrap_or(SystemTime::UNIX_EPOCH);
                if is_downloads {
                    let entry = downloads.entry(path.with_extension("")).or_insert_with(Entry::new);
                    // The note goes last, so that none is missing beside a video that can't be removed.
                    let at = if path.extension().is_some_and(|e| e == ETAG) { entry.files.len() } else { 0 };
                    entry.files.insert(at, path);
                    entry.size += meta.len();
                    entry.used = entry.used.max(used);
                } else if path.extension().is_some_and(|e| e == "mp4") {
                    out.push(Entry { files: vec![path], size: meta.len(), used });
                }
            }
        }
        out.extend(downloads.into_values());
        out
    }
}

/// What is removed together.
struct Entry {
    files: Vec<PathBuf>,
    size: u64,
    used: SystemTime,
}

impl Entry {
    fn new() -> Self {
        Self { files: Vec::new(), size: 0, used: SystemTime::UNIX_EPOCH }
    }
}

fn mb(v: u32) -> u64 {
    u64::from(v) * 1024 * 1024
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    fn write(path: &Path, size: usize, age_s: u64) {
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, vec![0u8; size]).unwrap();
        let f = std::fs::File::options().write(true).open(path).unwrap();
        f.set_modified(SystemTime::now() - Duration::from_secs(age_s)).unwrap();
    }

    #[test]
    fn evicts_oldest_first() {
        let tmp = tempfile::tempdir().unwrap();
        let cache = PreviewCache::new(tmp.path().to_path_buf(), 1);
        let a = cache.session_dir("1/bg/a", 1);
        let b = cache.session_dir("1/bg/b", 1);
        write(&a.join("0.mp4"), 400_000, 300);
        write(&a.join("1.mp4"), 400_000, 100);
        write(&b.join("0.mp4"), 400_000, 200);
        write(&b.join("1.mp4"), 400_000, 10);
        write(&b.join("2.mp4.part"), 900_000, 1000); // in progress: never counted or removed
        assert_eq!(cache.size(), 1_600_000);

        cache.touch(&a.join("0.mp4")); // now the newest
        cache.evict();
        assert_eq!(cache.size(), 800_000);
        assert!(a.join("0.mp4").exists());
        assert!(!a.join("1.mp4").exists());
        assert!(!b.join("0.mp4").exists());
        assert!(b.join("1.mp4").exists());
        assert!(b.join("2.mp4.part").exists());

        cache.clear();
        assert_eq!(cache.size(), 0);
        assert!(!a.exists(), "empty session folders are removed");
    }

    /// A download with its note, last used `age_s` ago.
    fn download(cache: &PreviewCache, id: &str, size: usize, age_s: u64) -> PathBuf {
        let video = cache.downloads.path("https://clips.example.com", id).unwrap();
        write(&video, size, 5000);
        write(&video.with_extension("etag"), 0, age_s);
        video
    }

    #[test]
    fn downloads_share_the_limit_and_count_as_used_when_opened() {
        let tmp = tempfile::tempdir().unwrap();
        let cache = PreviewCache::new(tmp.path().to_path_buf(), 1);
        let (a, b) = (download(&cache, "aa", 400_000, 300), download(&cache, "bb", 400_000, 200));
        let segment = cache.session_dir("1/bg/a", 1).join("0.mp4");
        write(&segment, 400_000, 100);
        let half = cache.downloads.path("https://clips.example.com", "cc").unwrap().with_extension("part");
        write(&half, 400_000, 50);
        assert_eq!(cache.size(), 1_600_000, "an unfinished download counts, too");

        let changed = std::fs::metadata(&a).unwrap().modified().unwrap();
        cache.touch(&a);
        assert_eq!(
            std::fs::metadata(&a).unwrap().modified().unwrap(),
            changed,
            "its waveform and 720p copy stay valid"
        );
        cache.evict();
        assert!(a.exists() && !b.exists() && !segment.exists() && half.exists());
        assert!(!b.with_extension("etag").exists());
        cache.set_limit_mb(0);
        cache.evict();
        assert_eq!(std::fs::read_dir(tmp.path()).unwrap().count(), 0);
    }

    #[test]
    fn what_the_clip_editor_needs_stays_whatever_the_limit() {
        let tmp = tempfile::tempdir().unwrap();
        let cache = PreviewCache::new(tmp.path().to_path_buf(), 1);
        let (open, other) = (download(&cache, "aa", 900_000, 300), download(&cache, "bb", 100_000, 10));
        let ahead = cache.downloads.path("https://clips.example.com", "cc").unwrap().with_extension("part");
        write(&ahead, 900_000, 200);
        let copy = tmp.path().join("clips/x-720.mp4");
        write(&copy, 900_000, 400);
        cache.downloads.need(&["aa".into(), "cc".into()]);
        cache.set_playing(Some(copy.clone()));
        cache.evict();
        assert!(open.exists() && open.with_extension("etag").exists() && ahead.exists() && copy.exists());
        assert!(!other.exists());

        assert_eq!(cache.clear(), 3, "the files in use");
        assert!(open.exists() && ahead.exists() && copy.exists());
        cache.downloads.need(&[]);
        cache.set_playing(None);
        assert_eq!(cache.clear(), 0);
        assert_eq!(cache.size(), 0);
    }

    #[test]
    fn stale_sessions() {
        let tmp = tempfile::tempdir().unwrap();
        let cache = PreviewCache::new(tmp.path().to_path_buf(), DEFAULT_LIMIT_MB);
        let old = cache.session_dir("1/bg/x", 1);
        let current = cache.session_dir("1/bg/x", 3418);
        let other = cache.session_dir("1/bg/y", 1);
        for d in [&old, &current, &other] {
            write(&d.join("0.mp4"), 10, 0);
        }
        cache.remove_stale_sessions("1/bg/x", 3418);
        assert!(!old.exists());
        assert!(current.exists());
        assert!(other.exists());
    }
}
