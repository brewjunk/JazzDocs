use crate::core::CoreError;
use crate::fs_util;
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

pub const BUILTIN_CATEGORY_ORDER: &[&str] = &[
    "AI & Agent Workflows",
    "Specs & Planning",
    "Repo & Engineering Docs",
    "Everyday & General Notes",
    "Custom",
];

const CUSTOM_CATEGORY: &str = "Custom";
const EXACT_BODY_KEY: &str = "exact_body";
const MAX_FILENAME_CHARS: usize = 100;

const BUILTIN_TEMPLATE_ORDER: &[&str] = &[
    "builtin:ai-agents/agents.md",
    "builtin:ai-agents/skill.md",
    "builtin:ai-agents/prompt-eval.md",
    "builtin:ai-agents/agent-pr-description.md",
    "builtin:specs-planning/feature-spec-prd.md",
    "builtin:specs-planning/bugfix-spec.md",
    "builtin:specs-planning/refactor-spec.md",
    "builtin:specs-planning/epic-breakdown.md",
    "builtin:specs-planning/adr.md",
    "builtin:repo-docs/readme.md",
    "builtin:repo-docs/changelog.md",
    "builtin:repo-docs/runbook.md",
    "builtin:repo-docs/postmortem.md",
    "builtin:repo-docs/security-audit.md",
    "builtin:everyday-notes/meeting-notes.md",
    "builtin:everyday-notes/daily-dev-log.md",
    "builtin:everyday-notes/research-book-note.md",
    "builtin:everyday-notes/blank-frontmatter.md",
];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum MarkdownTemplateSource {
    Builtin,
    Custom,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MarkdownTemplateInfo {
    pub id: String,
    pub name: String,
    pub category: String,
    pub description: String,
    pub default_filename: String,
    pub source: MarkdownTemplateSource,
    pub body: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MarkdownTemplateCatalog {
    pub templates: Vec<MarkdownTemplateInfo>,
    pub custom_dir: String,
}

/// What the user fills in to store a template of their own.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MarkdownTemplateDraft {
    pub name: String,
    pub category: String,
    pub description: String,
    pub body: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "status", rename_all = "camelCase")]
pub enum SaveTemplateResult {
    Saved {
        #[serde(rename = "templateId")]
        template_id: String,
    },
    /// The user already has another template with this name. Nothing was written.
    AlreadyExists { name: String },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ParsedTemplate {
    pub name: String,
    pub category: String,
    pub description: String,
    pub default_filename: String,
    pub body: String,
}

pub fn resolve_builtin_templates_dir() -> Option<PathBuf> {
    let mut candidates = Vec::new();
    if let Ok(exe_path) = std::env::current_exe() {
        if let Some(exe_dir) = exe_path.parent() {
            candidates.push(exe_dir.join("templates"));
            candidates.push(exe_dir.join("resources").join("templates"));
        }
    }
    candidates.push(
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("resources")
            .join("templates"),
    );

    candidates.into_iter().find(|dir| dir.is_dir())
}

pub fn custom_templates_dir(app_data_dir: &Path) -> PathBuf {
    app_data_dir.join("templates")
}

pub fn ensure_custom_templates_dir(app_data_dir: &Path) -> Result<PathBuf, CoreError> {
    let dir = custom_templates_dir(app_data_dir);
    fs::create_dir_all(&dir)?;
    Ok(dir)
}

pub fn list_markdown_templates(
    builtin_dir: Option<&Path>,
    custom_dir: &Path,
) -> Result<MarkdownTemplateCatalog, CoreError> {
    let mut templates = Vec::new();

    if let Some(dir) = builtin_dir {
        if dir.is_dir() {
            collect_templates_from_dir(dir, dir, MarkdownTemplateSource::Builtin, &mut templates)?;
        }
    }

    if custom_dir.is_dir() {
        collect_templates_from_dir(
            custom_dir,
            custom_dir,
            MarkdownTemplateSource::Custom,
            &mut templates,
        )?;
    }

    templates.sort_by(|a, b| {
        let cat_a = category_rank(&a.category);
        let cat_b = category_rank(&b.category);
        cat_a
            .cmp(&cat_b)
            .then_with(|| a.category.to_ascii_lowercase().cmp(&b.category.to_ascii_lowercase()))
            .then_with(|| source_rank(a.source).cmp(&source_rank(b.source)))
            .then_with(|| builtin_template_rank(&a.id).cmp(&builtin_template_rank(&b.id)))
            .then_with(|| a.name.to_ascii_lowercase().cmp(&b.name.to_ascii_lowercase()))
    });

    Ok(MarkdownTemplateCatalog {
        templates,
        custom_dir: custom_dir.to_string_lossy().to_string(),
    })
}

fn collect_templates_from_dir(
    root: &Path,
    current: &Path,
    source: MarkdownTemplateSource,
    out: &mut Vec<MarkdownTemplateInfo>,
) -> Result<(), CoreError> {
    let Ok(entries) = fs::read_dir(current) else {
        return Ok(());
    };

    let mut paths: Vec<PathBuf> = entries
        .filter_map(|e| e.ok())
        .map(|e| e.path())
        .collect();
    paths.sort();

    for path in paths {
        if path.is_dir() {
            collect_templates_from_dir(root, &path, source, out)?;
            continue;
        }
        if !is_markdown_file(&path) {
            continue;
        }
        let Ok(raw) = fs::read_to_string(&path) else {
            continue;
        };

        let rel = path
            .strip_prefix(root)
            .unwrap_or(&path)
            .to_string_lossy()
            .replace('\\', "/");
        let prefix = match source {
            MarkdownTemplateSource::Builtin => "builtin",
            MarkdownTemplateSource::Custom => "custom",
        };
        let id = format!("{prefix}:{rel}");

        let fallback_name = prettify_stem(&path);
        let fallback_filename = path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("Untitled.md")
            .to_string();
        let fallback_category = match source {
            MarkdownTemplateSource::Builtin => "General",
            MarkdownTemplateSource::Custom => "Custom",
        };
        let fallback_description = match source {
            MarkdownTemplateSource::Builtin => "",
            MarkdownTemplateSource::Custom => "Custom Markdown template",
        };

        let parsed = parse_template_markdown(
            &raw,
            &fallback_name,
            fallback_category,
            fallback_description,
            &fallback_filename,
        );

        out.push(MarkdownTemplateInfo {
            id,
            name: parsed.name,
            category: parsed.category,
            description: parsed.description,
            default_filename: parsed.default_filename,
            source,
            body: parsed.body,
        });
    }

    Ok(())
}

pub fn parse_template_markdown(
    raw: &str,
    fallback_name: &str,
    fallback_category: &str,
    fallback_description: &str,
    fallback_filename: &str,
) -> ParsedTemplate {
    let unmarked = raw.strip_prefix('\u{feff}').unwrap_or(raw);
    let normalized;
    // What JazzDocs has stored itself comes back exactly, with its own line endings.
    let normalized = if split_frontmatter(unmarked).is_some_and(|(lines, _)| is_exact(&lines)) {
        unmarked
    } else {
        normalized = unmarked.replace("\r\n", "\n");
        &normalized
    };

    let Some((frontmatter_lines, body_after_fm)) = split_frontmatter(normalized) else {
        return ParsedTemplate {
            name: fallback_name.to_string(),
            category: fallback_category.to_string(),
            description: fallback_description.to_string(),
            default_filename: fallback_filename.to_string(),
            body: normalized.to_string(),
        };
    };

    let mut name: Option<String> = None;
    let mut template_name: Option<String> = None;
    let mut category: Option<String> = None;
    let mut description: Option<String> = None;
    let mut template_description: Option<String> = None;
    let mut default_filename: Option<String> = None;
    let mut keep_frontmatter = false;

    for line in &frontmatter_lines {
        if let Some((key, val)) = parse_yaml_kv(line) {
            match key {
                "template_name" => template_name = Some(val),
                "name" => name = Some(val),
                "category" => category = Some(val),
                "template_description" => template_description = Some(val),
                "description" => description = Some(val),
                "default_filename" => default_filename = Some(val),
                "keep_frontmatter" => {
                    keep_frontmatter = val.eq_ignore_ascii_case("true");
                }
                _ => {}
            }
        }
    }

    let strip_keys: HashSet<&str> = if keep_frontmatter {
        [
            "template_name",
            "category",
            "template_description",
            "default_filename",
            "keep_frontmatter",
            EXACT_BODY_KEY,
        ]
        .into_iter()
        .collect()
    } else {
        [
            "name",
            "template_name",
            "category",
            "description",
            "template_description",
            "default_filename",
            "keep_frontmatter",
            EXACT_BODY_KEY,
        ]
        .into_iter()
        .collect()
    };

    let kept_lines: Vec<&str> = frontmatter_lines
        .iter()
        .copied()
        .filter(|line| match parse_yaml_kv(line) {
            Some((key, _)) => !strip_keys.contains(key),
            None => true,
        })
        .collect();

    let has_meaningful_kept = kept_lines.iter().any(|l| !l.trim().is_empty());
    let trimmed_body = body_after_fm.trim_start_matches('\n');

    let body = if is_exact(&frontmatter_lines) {
        body_after_fm.to_string()
    } else if has_meaningful_kept {
        let mut out = String::new();
        out.push_str("---\n");
        for line in kept_lines {
            out.push_str(line);
            out.push('\n');
        }
        out.push_str("---\n");
        if !trimmed_body.is_empty() {
            out.push('\n');
            out.push_str(trimmed_body);
        }
        out
    } else {
        trimmed_body.to_string()
    };

    let resolved_name = template_name
        .or(name)
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| fallback_name.to_string());
    let resolved_category = category
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| fallback_category.to_string());
    let resolved_description = template_description
        .or(description)
        .unwrap_or_else(|| fallback_description.to_string());
    let resolved_filename = default_filename
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| fallback_filename.to_string());

    ParsedTemplate {
        name: resolved_name,
        category: resolved_category,
        description: resolved_description,
        default_filename: resolved_filename,
        body,
    }
}

/// Stores a template of the user's own: a new one, or a new version of `template_id`. Another of
/// their templates with the same name is only replaced with `allow_replace`.
pub fn save_custom_template(
    builtin_dir: Option<&Path>,
    custom_dir: &Path,
    template_id: Option<&str>,
    draft: &MarkdownTemplateDraft,
    allow_replace: bool,
) -> Result<SaveTemplateResult, CoreError> {
    let name = single_line(&draft.name);
    if name.is_empty() {
        return Err(CoreError::InvalidInput("Enter a template name".to_string()));
    }
    let catalog = list_markdown_templates(builtin_dir, custom_dir)?.templates;
    let customs: Vec<&MarkdownTemplateInfo> = catalog
        .iter()
        .filter(|t| t.source == MarkdownTemplateSource::Custom)
        .collect();
    let edited = template_id
        .map(|id| find_custom(&catalog, custom_dir, id))
        .transpose()?;

    let (target, default_filename) = match &edited {
        Some((template, path)) if template.name == name => {
            (path.clone(), template.default_filename.clone())
        }
        _ => {
            let filename = filename_from_name(&name);
            let dir = edited
                .as_ref()
                .and_then(|(_, path)| path.parent())
                .unwrap_or(custom_dir);
            let mut target = dir.join(&filename);
            let is_edited = |path: &Path| {
                edited.as_ref().is_some_and(|(_, own)| same_path(own, path))
            };
            let other = customs
                .iter()
                .map(|t| (*t, custom_path(custom_dir, &t.id)))
                .filter(|(_, path)| !is_edited(path))
                .find(|(t, path)| {
                    t.name.to_lowercase() == name.to_lowercase() || same_path(path, &target)
                });
            if let Some((other, path)) = other {
                if !allow_replace {
                    return Ok(SaveTemplateResult::AlreadyExists {
                        name: other.name.clone(),
                    });
                }
                target = path;
            } else if target.exists() && !is_edited(&target) {
                // Something that is not listed, such as a file that cannot be read as text.
                return Err(CoreError::InvalidInput(format!(
                    "{filename} in the templates folder is not a template. Use another name."
                )));
            }
            (target, filename)
        }
    };

    let category = single_line(&draft.category);
    let category = match catalog
        .iter()
        .find(|t| t.category.to_lowercase() == category.to_lowercase())
    {
        Some(known) => known.category.clone(),
        None if category.is_empty() || category.eq_ignore_ascii_case(CUSTOM_CATEGORY) => {
            CUSTOM_CATEGORY.to_string()
        }
        None => category,
    };

    // Quotes keep a value as it is, even one that has quotes itself.
    let stored = format!(
        "---\ntemplate_name: \"{name}\"\ncategory: \"{category}\"\n\
         template_description: \"{}\"\ndefault_filename: \"{default_filename}\"\n\
         {EXACT_BODY_KEY}: true\n---\n{}",
        single_line(&draft.description),
        draft.body,
    );
    fs_util::write_document_atomic(&target, stored.as_bytes())?;
    if let Some((_, old_path)) = &edited {
        if !same_path(old_path, &target) {
            fs_util::remove_if_exists(old_path)?;
        }
    }
    let rel = target.strip_prefix(custom_dir).unwrap_or(&target);
    Ok(SaveTemplateResult::Saved {
        template_id: format!("custom:{}", rel.to_string_lossy().replace('\\', "/")),
    })
}

/// The file of one of the user's own templates. Built-in ones cannot be changed.
pub fn custom_template_path(custom_dir: &Path, template_id: &str) -> Result<PathBuf, CoreError> {
    let catalog = list_markdown_templates(None, custom_dir)?.templates;
    find_custom(&catalog, custom_dir, template_id).map(|(_, path)| path)
}

/// Only finds what is listed, so that an id never leads out of the templates folder.
fn find_custom<'a>(
    catalog: &'a [MarkdownTemplateInfo],
    custom_dir: &Path,
    template_id: &str,
) -> Result<(&'a MarkdownTemplateInfo, PathBuf), CoreError> {
    catalog
        .iter()
        .find(|t| t.source == MarkdownTemplateSource::Custom && t.id == template_id)
        .map(|t| (t, custom_path(custom_dir, &t.id)))
        .ok_or_else(|| {
            CoreError::InvalidInput(format!("Custom template not found: {template_id}"))
        })
}

fn custom_path(custom_dir: &Path, template_id: &str) -> PathBuf {
    custom_dir.join(template_id.strip_prefix("custom:").unwrap_or(template_id))
}

fn same_path(a: &Path, b: &Path) -> bool {
    fs_util::paths_equal(&a.to_string_lossy(), &b.to_string_lossy())
}

fn single_line(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// The name as a file name that Windows accepts.
fn filename_from_name(name: &str) -> String {
    let stem: String = name
        .chars()
        .map(|c| if c.is_control() || r#"<>:"/\|?*"#.contains(c) { '-' } else { c })
        .take(MAX_FILENAME_CHARS)
        .collect();
    let stem = stem.trim_end_matches(['.', ' ']);
    let device = stem.split('.').next().unwrap_or("").trim().to_ascii_uppercase();
    let is_reserved = matches!(device.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        || ["COM", "LPT"].iter().any(|port| {
            device
                .strip_prefix(port)
                .is_some_and(|n| n.len() == 1 && n.chars().all(|c| c.is_ascii_digit()))
        });
    if stem.is_empty() {
        "Template.md".to_string()
    } else if is_reserved {
        format!("_{stem}.md")
    } else {
        format!("{stem}.md")
    }
}

pub fn render_template_body(body: &str, title: &str, date: &str) -> String {
    body.replace("{{title}}", title).replace("{{date}}", date)
}

pub fn write_rendered_template(
    target_path: &Path,
    rendered: &str,
    allow_overwrite: bool,
) -> Result<Option<PathBuf>, CoreError> {
    if let Some(parent) = target_path.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent)?;
        }
    }

    if !allow_overwrite {
        match OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(target_path)
        {
            Ok(mut file) => {
                file.write_all(rendered.as_bytes())?;
                file.flush()?;
                Ok(None)
            }
            Err(err) if err.kind() == std::io::ErrorKind::AlreadyExists => {
                Ok(Some(suggest_non_colliding_path(target_path)))
            }
            Err(err) => Err(err.into()),
        }
    } else {
        fs_util::write_document_atomic(target_path, rendered.as_bytes())?;
        Ok(None)
    }
}

pub fn suggest_non_colliding_path(path: &Path) -> PathBuf {
    let parent = path.parent().unwrap_or_else(|| Path::new(""));
    let stem = path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("Document");
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("md");

    for n in 2..=9999 {
        let candidate = parent.join(format!("{stem}-{n}.{ext}"));
        if !candidate.exists() {
            return candidate;
        }
    }
    parent.join(format!("{stem}-copy.{ext}"))
}

pub fn derive_title_from_path(path: &Path) -> String {
    prettify_stem(path)
}

pub fn current_utc_date_iso() -> String {
    let secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0);
    let days = secs.div_euclid(86_400);
    let (year, month, day) = civil_from_days(days);
    format!("{year:04}-{month:02}-{day:02}")
}

/// Howard Hinnant's civil-from-days algorithm (days since 1970-01-01).
fn civil_from_days(days: i64) -> (i64, u32, u32) {
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = (yoe as i64) + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = y + if m <= 2 { 1 } else { 0 };
    (year, m as u32, d as u32)
}

fn split_frontmatter(text: &str) -> Option<(Vec<&str>, &str)> {
    let rest = text.strip_prefix("---\n")?;
    let mut offset = 0usize;
    let mut lines = Vec::new();
    for segment in rest.split_inclusive('\n') {
        let trimmed = segment.trim_end_matches('\n');
        if trimmed == "---" {
            let after = &rest[offset + segment.len()..];
            return Some((lines, after));
        }
        lines.push(trimmed);
        offset += segment.len();
    }
    // Handle closing `---` on final line without trailing newline
    if let Some(last) = lines.last() {
        if *last == "---" {
            lines.pop();
            return Some((lines, ""));
        }
    }
    None
}

/// Whether JazzDocs has stored this template, so that everything below its details is the body.
fn is_exact(frontmatter_lines: &[&str]) -> bool {
    frontmatter_lines
        .iter()
        .filter_map(|line| parse_yaml_kv(line))
        .any(|(key, val)| key == EXACT_BODY_KEY && val == "true")
}

fn parse_yaml_kv(line: &str) -> Option<(&str, String)> {
    if line.starts_with(' ') || line.starts_with('\t') || line.trim_start().starts_with('#') {
        return None;
    }
    let (raw_key, raw_val) = line.split_once(':')?;
    let key = raw_key.trim();
    if key.is_empty() {
        return None;
    }
    let val = raw_val.trim();
    let unquoted = if (val.starts_with('"') && val.ends_with('"') && val.len() >= 2)
        || (val.starts_with('\'') && val.ends_with('\'') && val.len() >= 2)
    {
        &val[1..val.len() - 1]
    } else {
        val
    };
    Some((key, unquoted.to_string()))
}

fn is_markdown_file(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .is_some_and(|e| e.eq_ignore_ascii_case("md") || e.eq_ignore_ascii_case("markdown"))
}

fn prettify_stem(path: &Path) -> String {
    let stem = path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("Untitled");
    // Preserve ALL-CAPS filenames like README, AGENTS, CHANGELOG, SKILL, ADR.
    if stem
        .chars()
        .any(|c| c.is_ascii_alphabetic())
        && stem
            .chars()
            .filter(|c| c.is_ascii_alphabetic())
            .all(|c| c.is_ascii_uppercase())
    {
        return stem.to_string();
    }
    let words: Vec<String> = stem
        .split(['-', '_', ' '])
        .filter(|w| !w.is_empty())
        .map(|w| {
            let mut chars = w.chars();
            match chars.next() {
                Some(first) => first.to_uppercase().collect::<String>() + chars.as_str(),
                None => String::new(),
            }
        })
        .collect();
    if words.is_empty() {
        "Untitled".to_string()
    } else {
        words.join(" ")
    }
}

fn category_rank(category: &str) -> usize {
    BUILTIN_CATEGORY_ORDER
        .iter()
        .position(|c| c.eq_ignore_ascii_case(category))
        .unwrap_or(BUILTIN_CATEGORY_ORDER.len())
}

fn source_rank(source: MarkdownTemplateSource) -> usize {
    match source {
        MarkdownTemplateSource::Builtin => 0,
        MarkdownTemplateSource::Custom => 1,
    }
}

fn builtin_template_rank(id: &str) -> usize {
    BUILTIN_TEMPLATE_ORDER
        .iter()
        .position(|candidate| *candidate == id)
        .unwrap_or(BUILTIN_TEMPLATE_ORDER.len())
}
