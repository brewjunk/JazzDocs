#[path = "common/paths.rs"]
mod paths;

use jazzdocs_lib::core::{AppCore, CreateFromTemplateResult, MarkdownTemplateSource};
use paths::canonical_path;
use std::fs;
use tempfile::TempDir;

#[test]
fn lists_all_18_builtin_templates_grouped_across_four_categories() {
    let temp = TempDir::new().unwrap();
    let core = AppCore::new(temp.path().to_path_buf()).unwrap();

    let catalog = core.list_markdown_templates().unwrap();
    let builtins: Vec<_> = catalog
        .templates
        .iter()
        .filter(|t| t.source == MarkdownTemplateSource::Builtin)
        .collect();

    assert_eq!(builtins.len(), 18, "Expected 18 built-in Markdown templates");

    let categories: Vec<&str> = builtins
        .iter()
        .map(|t| t.category.as_str())
        .fold(Vec::new(), |mut acc, cat| {
            if acc.last().copied() != Some(cat) {
                acc.push(cat);
            }
            acc
        });
    assert_eq!(
        categories,
        vec![
            "AI & Agent Workflows",
            "Specs & Planning",
            "Repo & Engineering Docs",
            "Everyday & General Notes",
        ]
    );

    // Standard templates strip their template metadata frontmatter cleanly
    let agents = builtins
        .iter()
        .find(|t| t.id == "builtin:ai-agents/agents.md")
        .expect("AGENTS.md template present");
    assert!(!agents.body.contains("default_filename:"));
    assert!(!agents.body.starts_with("---"));
    assert!(agents.body.contains("{{title}}"));
    assert!(agents.body.contains("{{date}}"));

    // SKILL.md preserves its document YAML frontmatter while stripping template-only keys
    let skill = builtins
        .iter()
        .find(|t| t.id == "builtin:ai-agents/skill.md")
        .expect("SKILL.md template present");
    assert!(skill.body.starts_with("---\n"));
    assert!(skill.body.contains("name: {{title}}"));
    assert!(skill.body.contains("allowed-tools:"));
    assert!(!skill.body.contains("template_name:"));
    assert!(!skill.body.contains("keep_frontmatter:"));

    // Blank with Frontmatter preserves title/date/tags/status frontmatter
    let blank_fm = builtins
        .iter()
        .find(|t| t.id == "builtin:everyday-notes/blank-frontmatter.md")
        .expect("Blank with Frontmatter template present");
    assert!(blank_fm.body.starts_with("---\n"));
    assert!(blank_fm.body.contains("title: {{title}}"));
    assert!(blank_fm.body.contains("date: {{date}}"));
    assert!(blank_fm.body.contains("tags: []"));
    assert!(blank_fm.body.contains("status: draft"));
    assert!(!blank_fm.body.contains("template_name:"));
}

#[test]
fn discovers_custom_templates_live_and_substitutes_variables_on_create() {
    let temp = TempDir::new().unwrap();
    let app_data = temp.path().join("app-data");
    let docs_dir = temp.path().join("docs");
    fs::create_dir_all(&docs_dir).unwrap();

    let core = AppCore::new(app_data.clone()).unwrap();

    // Drop two custom templates (one with frontmatter, one plain .md) after AppCore creation
    let custom_dir = app_data.join("templates");
    fs::create_dir_all(&custom_dir).unwrap();
    fs::write(
        custom_dir.join("weekly-standup.md"),
        "---\nname: Weekly Standup\ncategory: Custom\ndescription: Team sync checklist\ndefault_filename: standup.md\n---\n\n# {{title}} ({{date}})\n\n- Wins:\n- Blockers:\n",
    )
    .unwrap();
    fs::write(
        custom_dir.join("quick-note.md"),
        "# {{title}}\nCreated on {{date}}\n",
    )
    .unwrap();

    let catalog = core.list_markdown_templates().unwrap();
    let custom: Vec<_> = catalog
        .templates
        .iter()
        .filter(|t| t.source == MarkdownTemplateSource::Custom)
        .collect();
    assert_eq!(custom.len(), 2);

    let standup = custom
        .iter()
        .find(|t| t.name == "Weekly Standup")
        .expect("Custom template with frontmatter discovered");
    assert_eq!(standup.description, "Team sync checklist");
    assert_eq!(standup.default_filename, "standup.md");
    assert!(!standup.body.contains("default_filename:"));

    let quick = custom
        .iter()
        .find(|t| t.name == "Quick Note")
        .expect("Plain custom .md template discovered without frontmatter");
    assert_eq!(quick.category, "Custom");

    // Create a file from the custom template
    let target = docs_dir.join("sprint-42.md");
    let created = core
        .create_markdown_from_template(
            &standup.id,
            &target,
            Some("Sprint 42 Sync"),
            Some("2026-08-19"),
            false,
        )
        .unwrap();

    match created {
        CreateFromTemplateResult::Created { document } => {
            assert_eq!(document.title, "sprint-42.md");
            assert!(document.content.contains("# Sprint 42 Sync (2026-08-19)"));
            assert!(!document.content.contains("{{title}}"));
            assert!(!document.content.contains("{{date}}"));
        }
        other => panic!("Expected Created, got {other:?}"),
    }

    let on_disk = fs::read_to_string(&target).unwrap();
    assert!(on_disk.contains("# Sprint 42 Sync (2026-08-19)"));
}

#[test]
fn prevents_silent_overwrite_and_suggests_non_colliding_path() {
    let temp = TempDir::new().unwrap();
    let app_data = temp.path().join("app-data");
    let docs_dir = canonical_path(&temp).join("docs");
    fs::create_dir_all(&docs_dir).unwrap();

    let core = AppCore::new(app_data).unwrap();
    let target = docs_dir.join("meeting-notes.md");
    fs::write(&target, "# Original Precious Notes\n").unwrap();

    // First attempt with allow_overwrite = false must NOT overwrite
    let collision = core
        .create_markdown_from_template(
            "builtin:everyday-notes/meeting-notes.md",
            &target,
            Some("Design Review"),
            Some("2026-08-19"),
            false,
        )
        .unwrap();

    let suggested_path = match collision {
        CreateFromTemplateResult::AlreadyExists {
            path,
            suggested_path,
        } => {
            assert_eq!(path, target.to_string_lossy());
            assert!(suggested_path.ends_with("meeting-notes-2.md"));
            suggested_path
        }
        other => panic!("Expected AlreadyExists, got {other:?}"),
    };

    // Existing file must remain untouched
    assert_eq!(
        fs::read_to_string(&target).unwrap(),
        "# Original Precious Notes\n"
    );

    // Creating at suggested_path succeeds without touching original
    let created_copy = core
        .create_markdown_from_template(
            "builtin:everyday-notes/meeting-notes.md",
            std::path::Path::new(&suggested_path),
            Some("Design Review"),
            Some("2026-08-19"),
            false,
        )
        .unwrap();
    assert!(matches!(
        created_copy,
        CreateFromTemplateResult::Created { .. }
    ));
    assert_eq!(
        fs::read_to_string(&target).unwrap(),
        "# Original Precious Notes\n"
    );
    assert!(fs::read_to_string(&suggested_path)
        .unwrap()
        .contains("Design Review"));
}
