use std::collections::HashSet;
use std::path::{Component, Path, PathBuf};
use std::sync::Mutex;

use crate::error::EngineError;

/// Runtime registry of user-authorized local media files and managed cache directories.
#[derive(Debug, Default)]
pub struct AllowedPathsState {
    allowed_files: Mutex<HashSet<PathBuf>>,
    cache_roots: Mutex<Vec<PathBuf>>,
}

impl AllowedPathsState {
    /// Registers an existing regular file after security validation.
    pub fn authorize_file(&self, raw_path: &str) -> Result<PathBuf, EngineError> {
        let canonical = validate_existing_file(raw_path)?;
        let mut guard = self
            .allowed_files
            .lock()
            .map_err(|_| EngineError::Storage("AllowedPaths lock poisoned".into()))?;
        guard.insert(canonical.clone());
        Ok(strip_verbatim_prefix(&canonical))
    }

    /// Registers a managed cache root directory (creating it if missing).
    pub fn register_cache_root(&self, dir: &Path) -> Result<PathBuf, EngineError> {
        std::fs::create_dir_all(dir).map_err(|e| {
            EngineError::Storage(format!("Failed to initialize cache directory '{}': {e}", dir.display()))
        })?;
        let canonical = std::fs::canonicalize(dir).map_err(|e| {
            EngineError::Storage(format!("Failed to canonicalize cache directory: {e}"))
        })?;

        let mut guard = self
            .cache_roots
            .lock()
            .map_err(|_| EngineError::Storage("AllowedPaths cache lock poisoned".into()))?;
        if !guard.iter().any(|existing| existing == &canonical) {
            guard.push(canonical.clone());
        }
        Ok(strip_verbatim_prefix(&canonical))
    }

    /// Validates that `raw_path` points to an already-authorized regular file or a file inside a registered cache root.
    pub fn ensure_authorized_file(&self, raw_path: &str) -> Result<PathBuf, EngineError> {
        let canonical = validate_existing_file(raw_path)?;
        let in_allowed_files = {
            let guard = self
                .allowed_files
                .lock()
                .map_err(|_| EngineError::Storage("AllowedPaths lock poisoned".into()))?;
            guard.contains(&canonical)
        };

        if in_allowed_files || self.is_within_cache_root(&canonical)? {
            return Ok(strip_verbatim_prefix(&canonical));
        }

        Err(EngineError::PathSecurity(format!(
            "Access denied: path '{}' has not been authorized via file selection.",
            strip_verbatim_prefix(&canonical).display()
        )))
    }

    /// Validates and prepares an output path strictly inside a registered cache root,
    /// guaranteeing derived assets never overwrite source files or write outside cache boundaries.
    pub fn validate_cache_output_path(
        &self,
        raw_output_path: &str,
        input_paths: &[&Path],
    ) -> Result<PathBuf, EngineError> {
        if has_unsafe_path_segments(raw_output_path) {
            return Err(EngineError::PathSecurity(
                "Cache output path is empty, contains null bytes, or attempts traversal.".into(),
            ));
        }

        let output = Path::new(raw_output_path.trim());
        output
            .file_name()
            .ok_or_else(|| EngineError::Validation("Cache output path must include a file name.".into()))?;
        let parent = output
            .parent()
            .filter(|p| !p.as_os_str().is_empty())
            .ok_or_else(|| EngineError::Validation("Cache output path must include a parent directory.".into()))?;

        // Find the deepest existing ancestor to verify it falls under a registered cache root
        // before creating any missing nested subdirectories inside the cache.
        let existing_ancestor = find_existing_ancestor(parent)?;
        let canonical_ancestor = std::fs::canonicalize(&existing_ancestor).map_err(|e| {
            EngineError::PermissionDenied(format!("Failed to resolve cache directory: {e}"))
        })?;
        if !self.is_within_cache_root(&canonical_ancestor)? {
            return Err(EngineError::PathSecurity(
                "Derived media outputs (thumbnails/proxies) may only be written inside the managed cache directory."
                    .into(),
            ));
        }

        std::fs::create_dir_all(parent).map_err(|e| {
            EngineError::Storage(format!("Failed to create cache subdirectory: {e}"))
        })?;

        validate_output_path(&output.to_string_lossy(), input_paths)
    }

    fn is_within_cache_root(&self, canonical_path: &Path) -> Result<bool, EngineError> {
        let guard = self
            .cache_roots
            .lock()
            .map_err(|_| EngineError::Storage("AllowedPaths cache lock poisoned".into()))?;
        Ok(guard.iter().any(|root| canonical_path.starts_with(root)))
    }
}

fn find_existing_ancestor(path: &Path) -> Result<PathBuf, EngineError> {
    let mut current = Some(path);
    while let Some(candidate) = current {
        if candidate.exists() {
            return Ok(candidate.to_path_buf());
        }
        current = candidate.parent();
    }
    Err(EngineError::NotFound(format!(
        "No existing parent directory found for '{}'",
        path.display()
    )))
}

/// Checks raw path strings for null bytes or `..` parent traversal segments.
pub fn has_unsafe_path_segments(raw_path: &str) -> bool {
    let trimmed = raw_path.trim();
    if trimmed.is_empty() || trimmed.contains('\0') {
        return true;
    }

    if trimmed
        .split(['/', '\\'])
        .any(|segment| segment == "..")
    {
        return true;
    }

    Path::new(trimmed)
        .components()
        .any(|c| matches!(c, Component::ParentDir))
}

/// Validates and canonicalizes an existing regular file path.
pub fn validate_existing_file(raw_path: &str) -> Result<PathBuf, EngineError> {
    if has_unsafe_path_segments(raw_path) {
        return Err(EngineError::PathSecurity(
            "Path is empty, contains null bytes, or attempts parent directory traversal."
                .into(),
        ));
    }

    let path = Path::new(raw_path.trim());
    if !path.exists() {
        return Err(EngineError::NotFound(format!(
            "File does not exist: '{}'",
            raw_path.trim()
        )));
    }

    let canonical = std::fs::canonicalize(path).map_err(|e| {
        EngineError::PermissionDenied(format!("Failed to canonicalize '{}': {e}", raw_path.trim()))
    })?;

    if !canonical.is_file() {
        return Err(EngineError::Validation(format!(
            "Expected a regular file, got '{}'",
            strip_verbatim_prefix(&canonical).display()
        )));
    }

    Ok(canonical)
}

/// Validates a destination output path, ensuring its parent exists and it never overwrites any input file.
pub fn validate_output_path(
    raw_output_path: &str,
    input_paths: &[&Path],
) -> Result<PathBuf, EngineError> {
    if has_unsafe_path_segments(raw_output_path) {
        return Err(EngineError::PathSecurity(
            "Output path is empty, contains null bytes, or attempts parent directory traversal."
                .into(),
        ));
    }

    let output = Path::new(raw_output_path.trim());
    let file_name = output
        .file_name()
        .ok_or_else(|| EngineError::Validation("Output path must include a file name.".into()))?;
    let parent = output
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .ok_or_else(|| {
            EngineError::Validation("Output path must include a valid parent directory.".into())
        })?;

    if !parent.exists() {
        return Err(EngineError::NotFound(format!(
            "Output directory does not exist: '{}'",
            parent.display()
        )));
    }

    let canonical_parent = std::fs::canonicalize(parent).map_err(|e| {
        EngineError::PermissionDenied(format!("Failed to resolve output directory: {e}"))
    })?;
    let candidate = strip_verbatim_prefix(&canonical_parent.join(file_name));

    for input in input_paths {
        let normalized_input = strip_verbatim_prefix(input);
        if paths_match_platform(&candidate, &normalized_input) {
            return Err(EngineError::PathSecurity(
                "Output path must not match or overwrite any original input media file.".into(),
            ));
        }
    }

    Ok(candidate)
}

/// Strips Windows `\\?\` verbatim prefix after canonicalization for cleaner CLI arguments.
pub fn strip_verbatim_prefix(path: &Path) -> PathBuf {
    #[cfg(windows)]
    {
        let raw = path.to_string_lossy();
        if let Some(unc_tail) = raw.strip_prefix(r"\\?\UNC\") {
            return PathBuf::from(format!(r"\\{unc_tail}"));
        }
        if let Some(local_tail) = raw.strip_prefix(r"\\?\") {
            return PathBuf::from(local_tail);
        }
    }
    path.to_path_buf()
}

fn paths_match_platform(a: &Path, b: &Path) -> bool {
    #[cfg(windows)]
    {
        let norm_a = a.to_string_lossy().replace('/', "\\");
        let norm_b = b.to_string_lossy().replace('/', "\\");
        norm_a.eq_ignore_ascii_case(&norm_b)
    }
    #[cfg(not(windows))]
    {
        a == b
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs::File;

    #[test]
    fn rejects_traversal_empty_and_null_bytes() {
        assert!(has_unsafe_path_segments(""));
        assert!(has_unsafe_path_segments("   "));
        assert!(has_unsafe_path_segments("../secret.mp4"));
        assert!(has_unsafe_path_segments(r"C:\media\..\secret.mp4"));
        assert!(has_unsafe_path_segments("clip\0.mp4"));
        assert!(!has_unsafe_path_segments(r"C:\media\clip..v1.mp4"));
    }

    #[test]
    fn enforces_allowed_paths_registry_and_protects_source_files() {
        let dir = std::env::temp_dir().join(format!("vf_paths_test_{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).expect("create temp dir");
        let sample_file = dir.join("source.mp4");
        File::create(&sample_file).expect("create sample file");

        let state = AllowedPathsState::default();
        let sample_str = sample_file.to_string_lossy().to_string();

        // Unauthorized read must fail
        assert!(matches!(
            state.ensure_authorized_file(&sample_str),
            Err(EngineError::PathSecurity(_))
        ));

        // Authorize then verify access succeeds
        let authorized = state
            .authorize_file(&sample_str)
            .expect("authorize existing file");
        assert!(state.ensure_authorized_file(&sample_str).is_ok());

        // Output path matching source input must be rejected (including Windows case variants)
        #[cfg(windows)]
        let same_case_variant = authorized.to_string_lossy().to_uppercase();
        #[cfg(not(windows))]
        let same_case_variant = authorized.to_string_lossy().to_string();

        assert!(matches!(
            validate_output_path(&same_case_variant, &[authorized.as_path()]),
            Err(EngineError::PathSecurity(_))
        ));

        // Different output file in existing parent succeeds
        let valid_out = dir.join("export.mp4");
        assert!(validate_output_path(&valid_out.to_string_lossy(), &[authorized.as_path()]).is_ok());

        // Cache output validation rejects paths outside registered cache roots
        let outside_thumb = dir.join("thumb.jpg");
        assert!(matches!(
            state.validate_cache_output_path(&outside_thumb.to_string_lossy(), &[authorized.as_path()]),
            Err(EngineError::PathSecurity(_))
        ));

        // Register cache root then allow nested subdirectory creation inside cache
        let cache_dir = dir.join("cache");
        state.register_cache_root(&cache_dir).expect("register cache root");
        let nested_thumb = cache_dir.join("thumbnails").join("a1.jpg");
        assert!(state
            .validate_cache_output_path(&nested_thumb.to_string_lossy(), &[authorized.as_path()])
            .is_ok());

        std::fs::remove_dir_all(&dir).ok();
    }
}

