//! Windows host specifics: the `PATH` the shell starts with and 8.3 path
//! spellings.

use std::{
	borrow::Cow,
	collections::{HashMap, HashSet},
	env,
	os::windows::ffi::{OsStrExt, OsStringExt},
	path::{Path, PathBuf},
};

use omp_vfs::msys::{self, GitRoot};
use windows_sys::Win32::Storage::FileSystem::{GetLongPathNameW, GetShortPathNameW};

/// Add Git for Windows' tool directories to the shell's starting `PATH` in
/// `vars`, translating MSYS2-style entries to Windows paths.
pub fn configure_windows_path<S: std::hash::BuildHasher>(vars: &mut HashMap<String, String, S>) {
	let GitDiscovery { install_roots, paths: git_paths } =
		discover_git_with(msys::discovered_git_roots().to_vec());
	if install_roots.is_empty() && git_paths.is_empty() {
		return;
	}

	let existing_path = vars.get("PATH").cloned().unwrap_or_default();

	// Translate MSYS2-style entries (e.g. /usr/bin, /mingw64/bin, /c/Users/...)
	// into Windows-native paths so the shell's std::path-based lookups can
	// resolve executables shipped with Git Bash.
	let mut segments: Vec<String> = Vec::new();
	let mut seen_normalized: HashSet<String> = HashSet::new();
	for raw in env::split_paths(&existing_path) {
		let raw_str = raw.to_string_lossy().into_owned();
		if raw_str.trim().is_empty() {
			continue;
		}
		let translated = translate_msys_segment(&raw_str, &install_roots)
			.map(|native| native.to_string_lossy().into_owned())
			.unwrap_or(raw_str);
		let normalized = normalize_path(Path::new(&translated));
		if normalized.is_empty() {
			segments.push(translated);
			continue;
		}
		if !seen_normalized.insert(normalized) {
			continue;
		}
		segments.push(translated);
	}

	for git_path in &git_paths {
		if !Path::new(git_path).is_dir() {
			continue;
		}
		let normalized = normalize_path(Path::new(git_path));
		if normalized.is_empty() || !seen_normalized.insert(normalized) {
			continue;
		}
		segments.push(git_path.clone());
	}

	let updated_path = segments.join(";");
	if updated_path != existing_path {
		vars.insert("PATH".to_owned(), updated_path);
	}
}

/// Expand 8.3 short-name components (e.g. `ADMINI~1`) in `path` to their long
/// form, leaving the path otherwise unchanged (symlinks and junctions kept).
pub fn expand_to_long_path(path: &Path) -> PathBuf {
	query_path_name(path, GetLongPathNameW)
}

/// The existing 8.3 spelling of `path`, without resolving symlinks or
/// junctions; the input when no short spelling is available.
pub fn get_short_path(path: &Path) -> PathBuf {
	query_path_name(path, GetShortPathNameW)
}

/// Both Win32 name queries preserve symlinks and junctions, unlike
/// canonicalize. A failed query (a missing path) returns the input.
fn query_path_name(
	path: &Path,
	query: unsafe extern "system" fn(*const u16, *mut u16, u32) -> u32,
) -> PathBuf {
	// Encode straight from the wide form: Windows `OsStr` is UTF-16 and may
	// not round-trip through UTF-8.
	let wide: Vec<u16> = path.as_os_str().encode_wide().chain(Some(0)).collect();
	// SAFETY: `wide` is NUL-terminated; a null buffer with length 0 asks only
	// for the required size (including the NUL).
	let needed = unsafe { query(wide.as_ptr(), std::ptr::null_mut(), 0) };
	if needed == 0 {
		return path.to_path_buf();
	}
	let mut buf = vec![0u16; needed as usize];
	loop {
		let Ok(len) = u32::try_from(buf.len()) else {
			return path.to_path_buf();
		};
		// SAFETY: `wide` is NUL-terminated and `buf` is writable for `len` u16s.
		let written = unsafe { query(wide.as_ptr(), buf.as_mut_ptr(), len) };
		if written == 0 {
			return path.to_path_buf();
		}
		// A result longer than the buffer reports the size it needs instead.
		if written as usize >= buf.len() {
			buf.resize(written as usize, 0);
			continue;
		}
		buf.truncate(written as usize);
		return PathBuf::from(std::ffi::OsString::from_wide(&buf));
	}
}

fn normalize_path(path: &Path) -> String {
	let path_str = path.to_string_lossy();
	let trimmed = path_str.trim();
	let unquoted = trimmed.trim_matches('"');
	if unquoted.is_empty() {
		return String::new();
	}

	let path = Path::new(unquoted);
	if let Ok(canonical) = path.canonicalize() {
		return canonical.to_string_lossy().into_owned();
	}

	let mut normalized = PathBuf::new();
	for component in path.components() {
		normalized.push(component.as_os_str());
	}

	normalized.to_string_lossy().into_owned()
}

struct GitDiscovery {
	install_roots: Vec<GitRoot>,
	paths:         Vec<String>,
}

/// The Git installations at `roots` ([`msys::discovered_git_roots`]) and the
/// tool directories each contributes to `PATH`, without duplicates.
fn discover_git_with(roots: Vec<PathBuf>) -> GitDiscovery {
	let mut paths = Vec::new();
	let mut seen_paths = HashSet::new();
	for root in &roots {
		for path in git_paths_for_install_root(root) {
			let normalized_path = normalize_path(Path::new(&path));
			if !normalized_path.is_empty() && seen_paths.insert(normalized_path) {
				paths.push(path);
			}
		}
	}
	GitDiscovery { install_roots: roots.into_iter().filter_map(GitRoot::read).collect(), paths }
}

fn git_paths_for_install_root(root: &Path) -> Vec<String> {
	let mut paths = Vec::new();

	let cmd = root.join("cmd");
	if has_git_command(&cmd) {
		paths.push(cmd.to_string_lossy().into_owned());
	}

	let bin = root.join("bin");
	if has_git_command(&bin) {
		paths.push(bin.to_string_lossy().into_owned());
	}

	let usr_bin = root.join("usr").join("bin");
	if has_git_command(&usr_bin) || usr_bin.join("ls.exe").is_file() {
		paths.push(usr_bin.to_string_lossy().into_owned());
	}

	paths
}

fn has_git_command(dir: &Path) -> bool {
	if !dir.is_dir() {
		return false;
	}

	["git.exe", "git.cmd", "git.bat"]
		.iter()
		.any(|name| dir.join(name).is_file())
}

/// The Windows directory an MSYS2/Git Bash `PATH` entry (`/usr/bin`,
/// `/mingw64/bin`, `/c/Users/foo`) names ([`msys::native_in`]), so the
/// shell's executable lookups reach binaries shipped with Git Bash; `None`
/// for an entry that is already a Windows path or names no mapped directory.
fn translate_msys_segment(segment: &str, install_roots: &[GitRoot]) -> Option<PathBuf> {
	let entry = segment.trim().trim_matches('"').replace('\\', "/");
	msys::native_in(entry.as_bytes(), env::temp_dir, install_roots)
}

/// One word the POSIX parser would split on, plus the `NAME=` / `--opt=` prefix
/// in front of it when the word is an assignment.
fn split_assignment(word: &str) -> (&str, &str) {
	let Some(eq) = word.find('=') else {
		return ("", word);
	};
	let (name, value) = (&word[..eq], &word[eq + 1..]);
	let bare = name
		.strip_prefix('-')
		.unwrap_or(name)
		.trim_start_matches('-');
	let valid = !bare.is_empty()
		&& bare
			.chars()
			.all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
		&& !bare.starts_with(|c: char| c.is_ascii_digit());
	if !valid {
		return ("", word);
	}
	// The prefix keeps its `=`.
	let prefix = &word[..=eq];
	(prefix, value)
}

const fn is_word_separator(c: char) -> bool {
	matches!(c, ' ' | '\t' | '\r' | '\n' | ';' | '|' | '&' | '(' | ')' | '<' | '>')
}

const fn is_drive_path(value: &str) -> bool {
	let bytes = value.as_bytes();
	bytes.len() >= 3 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' && bytes[2] == b'\\'
}

/// Single-quote a drive path, or return `None` when the word must be left
/// alone.
///
/// Doubled backslashes preserve explicit shell escaping. Patterns use forward
/// slashes so Bash can expand wildcards.
fn quoted_drive_path(prefix: &str, value: &str) -> Option<String> {
	if !is_drive_path(value) || value.contains('\'') || value.contains('"') {
		return None;
	}
	if value.contains("\\\\") {
		return None;
	}
	if value.contains(['*', '?', '[']) && !value.contains(is_word_separator) {
		let pattern = value
			.replace('\\', "/")
			.replace('$', "\\$")
			.replace('`', "\\`");
		return Some(format!("{prefix}{pattern}"));
	}
	Some(format!("{prefix}'{value}'"))
}

/// Windows command-line normalization, applied before the POSIX parser runs.
///
/// In a POSIX shell an unquoted backslash is an escape, so `C:\Users\x` reaches
/// the program as `C:Usersx`, and `CARGO_TARGET_DIR=C:\gh\work` becomes
/// `C:ghwork`. On Windows that spelling is a path, not an escape, so every
/// simple unquoted drive path is single-quoted. Wildcard patterns keep their
/// glob characters active and use forward slashes. Left untouched: quoted text,
/// heredoc bodies (any command containing `<<`), deliberate escapes, and words
/// carrying a quote.
pub fn normalize_command(command: &str) -> Cow<'_, str> {
	if !command.contains('\\') || command.contains("<<") {
		return Cow::Borrowed(command);
	}
	let chars: Vec<char> = command.chars().collect();
	let mut out = String::with_capacity(command.len() + 16);
	let mut changed = false;
	let mut i = 0usize;
	while i < chars.len() {
		let c = chars[i];
		match c {
			'\'' | '"' => {
				out.push(c);
				i += 1;
				while i < chars.len() {
					let ch = chars[i];
					out.push(ch);
					i += 1;
					if c == '"' && ch == '\\' && i < chars.len() {
						out.push(chars[i]);
						i += 1;
						continue;
					}
					if ch == c {
						break;
					}
				}
			},
			'\\' => {
				out.push(c);
				i += 1;
				if i < chars.len() {
					out.push(chars[i]);
					i += 1;
				}
			},
			c if is_word_separator(c) => {
				out.push(c);
				i += 1;
			},
			_ => {
				let start = i;
				while i < chars.len() {
					let ch = chars[i];
					if is_word_separator(ch) || ch == '\'' || ch == '"' {
						break;
					}
					// A trailing separator backslash (`cd C:\`) belongs to the word:
					// the next character is shell syntax, not an
					// escaped character.
					let drive_tail = ch == '\\'
						&& i >= start + 2
						&& (i == start + 2 || chars[i - 3] == '=')
						&& chars[i - 2].is_ascii_alphabetic()
						&& chars[i - 1] == ':';
					i += if ch == '\\' && i + 1 < chars.len() && !drive_tail {
						2
					} else {
						1
					};
				}
				let word: String = chars[start..i].iter().collect();
				let (prefix, value) = split_assignment(&word);
				match quoted_drive_path(prefix, value) {
					Some(fixed) => {
						out.push_str(&fixed);
						changed = true;
					},
					None => out.push_str(&word),
				}
			},
		}
	}
	if changed {
		Cow::Owned(out)
	} else {
		Cow::Borrowed(command)
	}
}

#[cfg(test)]
mod tests {
	use std::fs;

	use super::*;

	fn git_install_fixture() -> tempfile::TempDir {
		let root = tempfile::tempdir().expect("Git installation fixture");
		let cmd = root.path().join("cmd");
		let bin = root.path().join("bin");
		let usr_bin = root.path().join("usr").join("bin");
		for path in [&cmd, &bin, &usr_bin] {
			fs::create_dir_all(path).expect("Git path fixture");
		}
		fs::write(cmd.join("git.exe"), []).expect("cmd Git fixture");
		fs::write(bin.join("git.exe"), []).expect("bin Git fixture");
		fs::write(usr_bin.join("ls.exe"), []).expect("usr/bin fixture");
		root
	}

	fn tool_dirs(root: &Path) -> Vec<String> {
		[root.join("cmd"), root.join("bin"), root.join("usr").join("bin")]
			.iter()
			.map(|dir| dir.to_string_lossy().into_owned())
			.collect()
	}

	#[test]
	fn git_discovery_preserves_provider_and_candidate_order() {
		let registry_root = git_install_fixture();
		let where_root = git_install_fixture();

		let discovery = discover_git_with(vec![
			registry_root.path().to_path_buf(),
			where_root.path().to_path_buf(),
		]);

		let roots: Vec<&Path> = discovery
			.install_roots
			.iter()
			.map(|root| root.path.as_path())
			.collect();
		assert_eq!(roots, vec![registry_root.path(), where_root.path()]);
		assert_eq!(
			discovery.paths,
			[tool_dirs(registry_root.path()), tool_dirs(where_root.path())].concat()
		);
	}

	#[test]
	fn git_discovery_deduplicates_the_same_installation_across_sources_and_spellings() {
		let root = git_install_fixture();
		let clean = root.path().to_string_lossy().into_owned();
		let decorated = format!("  \"{clean}\"  ");

		let discovery =
			discover_git_with(msys::discover_git_roots_with(|| Some(decorated), || Some(clean)));

		assert_eq!(discovery.install_roots.len(), 1);
		assert_eq!(discovery.paths, tool_dirs(root.path()));
	}

	#[test]
	fn msys_segments_translate_to_windows_paths() {
		let root = git_install_fixture();
		let roots = [GitRoot::read(root.path().to_path_buf()).expect("an MSYS root")];
		assert_eq!(
			translate_msys_segment("/c/Users/foo", &[]),
			Some(PathBuf::from("C:\\Users\\foo"))
		);
		assert_eq!(translate_msys_segment("/d", &[]), Some(PathBuf::from("D:\\")));
		assert_eq!(
			translate_msys_segment("/usr/bin", &roots),
			Some(root.path().join("usr").join("bin"))
		);
	}

	#[test]
	fn windows_style_segments_are_left_alone() {
		assert_eq!(translate_msys_segment("C:\\Windows\\System32", &[]), None);
		assert_eq!(translate_msys_segment("\\\\server\\share", &[]), None);
		assert_eq!(translate_msys_segment("relative\\path", &[]), None);
	}

	#[test]
	fn unquoted_drive_paths_are_single_quoted() {
		assert_eq!(normalize_command(r"ls C:\Windows\win.ini"), r"ls 'C:\Windows\win.ini'");
		assert_eq!(
			normalize_command(r"CARGO_TARGET_DIR=C:\gh\kuna\work cargo build"),
			r"CARGO_TARGET_DIR='C:\gh\kuna\work' cargo build",
		);
		assert_eq!(normalize_command(r"tool --out=C:\tmp\x.exe"), r"tool --out='C:\tmp\x.exe'");
		assert_eq!(
			normalize_command(r"C:\Windows\System32\whoami.exe"),
			r"'C:\Windows\System32\whoami.exe'"
		);
	}

	#[test]
	fn drive_root_is_quoted() {
		assert_eq!(normalize_command(r"cd C:\ && dir"), r"cd 'C:\' && dir");
		assert_eq!(normalize_command(r"ROOT=C:\ && dir"), r"ROOT='C:\' && dir");
		assert_eq!(normalize_command(r"cd C:\work\"), r"cd 'C:\work\'");
	}

	#[test]
	fn globs_keep_working_with_forward_slashes() {
		assert_eq!(normalize_command(r"ls C:\Users\*"), "ls C:/Users/*");
		assert_eq!(normalize_command(r"ls C:\$Recycle.Bin\*"), r"ls C:/\$Recycle.Bin/*");
	}

	#[test]
	fn quoted_text_is_never_rewritten() {
		for command in [r"echo 'C:\Windows'", "echo \"C:\\\\Windows\"", r"grep 'a\b' file"] {
			assert!(matches!(normalize_command(command), Cow::Borrowed(_)), "{command}");
		}
	}

	#[test]
	fn deliberate_escapes_and_heredocs_are_left_alone() {
		for command in [r"echo a\ b", r"copy \\server\share x", "cat <<EOF\nC:\\x\nEOF"] {
			assert!(matches!(normalize_command(command), Cow::Borrowed(_)), "{command}");
		}
	}
}
