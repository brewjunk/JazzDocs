#[path = "common/paths.rs"]
mod paths;

use jazzdocs_lib::core::{
    AppCore, CreateFromTemplateResult, MarkdownTemplateDraft, MarkdownTemplateInfo,
    MarkdownTemplateSource, SaveTemplateResult,
};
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

fn draft(name: &str, body: &str) -> MarkdownTemplateDraft {
    MarkdownTemplateDraft {
        name: name.to_string(),
        category: String::new(),
        description: String::new(),
        body: body.to_string(),
    }
}

fn saved_id(result: SaveTemplateResult) -> String {
    match result {
        SaveTemplateResult::Saved { template_id } => template_id,
        other => panic!("Expected Saved, got {other:?}"),
    }
}

fn custom_templates(core: &AppCore) -> Vec<MarkdownTemplateInfo> {
    let mut templates = core.list_markdown_templates().unwrap().templates;
    templates.retain(|t| t.source == MarkdownTemplateSource::Custom);
    templates
}

#[test]
fn keeps_the_text_of_a_saved_template_exactly() {
    let temp = TempDir::new().unwrap();
    let core = AppCore::new(temp.path().to_path_buf()).unwrap();
    let bodies = [
        "---\r\nname: my-skill\r\ncategory: Mine\r\ndescription: Kept\r\n---\r\n\r\n# {{title}}\r\n",
        "---\nname: my-skill\nexact_body: false\n---\n# Body\n",
        "\n\n# After blank lines\n\n",
        "",
    ];
    for (index, body) in bodies.iter().enumerate() {
        let name = format!("Template {index}");
        let id = saved_id(core.save_markdown_template(None, &draft(&name, body), false).unwrap());
        let stored = custom_templates(&core).into_iter().find(|t| t.id == id).unwrap();
        assert_eq!(stored.body, *body);
        assert_eq!(stored.name, name);
        assert_eq!(stored.category, "Custom");
        assert_eq!(stored.default_filename, format!("{name}.md"));
    }
}

#[test]
fn stores_name_description_and_category_of_a_template() {
    let temp = TempDir::new().unwrap();
    let core = AppCore::new(temp.path().to_path_buf()).unwrap();
    let details = MarkdownTemplateDraft {
        name: " Q1: \"Plan\" ".to_string(),
        category: "specs & planning".to_string(),
        description: "First line\nsecond: line".to_string(),
        body: "# Plan\n".to_string(),
    };
    let id = saved_id(core.save_markdown_template(None, &details, false).unwrap());
    assert_eq!(id, "custom:Q1- -Plan-.md");
    let stored = custom_templates(&core).remove(0);
    assert_eq!(stored.name, "Q1: \"Plan\"");
    assert_eq!(stored.category, "Specs & Planning");
    assert_eq!(stored.description, "First line second: line");

    let own = MarkdownTemplateDraft { category: "Client Work".to_string(), ..draft("Own", "") };
    core.save_markdown_template(None, &own, false).unwrap();
    let last = core.list_markdown_templates().unwrap().templates.pop().unwrap();
    assert_eq!(last.category, "Client Work", "new categories come after the built-in ones");
}

#[test]
fn asks_before_replacing_a_template_with_the_same_name() {
    let temp = TempDir::new().unwrap();
    let core = AppCore::new(temp.path().to_path_buf()).unwrap();
    core.save_markdown_template(None, &draft("Report", "old"), false).unwrap();

    let result = core.save_markdown_template(None, &draft("report", "new"), false).unwrap();
    assert_eq!(result, SaveTemplateResult::AlreadyExists { name: "Report".to_string() });
    assert_eq!(custom_templates(&core)[0].body, "old");

    core.save_markdown_template(None, &draft("report", "new"), true).unwrap();
    let customs = custom_templates(&core);
    assert_eq!(customs.len(), 1);
    assert_eq!(customs[0].body, "new");

    // A built-in template with the name is another template, and stays.
    saved_id(core.save_markdown_template(None, &draft("Meeting Notes", "mine"), false).unwrap());
}

#[test]
fn edits_and_renames_a_template() {
    let temp = TempDir::new().unwrap();
    let core = AppCore::new(temp.path().to_path_buf()).unwrap();
    let folder = temp.path().join("templates");
    fs::create_dir_all(folder.join("team")).unwrap();
    fs::write(folder.join("team").join("weekly.md"), "# Weekly\n").unwrap();
    core.save_markdown_template(None, &draft("Taken", "taken"), false).unwrap();

    let id = "custom:team/weekly.md";
    let same_name = core.save_markdown_template(Some(id), &draft("Weekly", "# Edited\n"), false);
    assert_eq!(saved_id(same_name.unwrap()), id);

    let taken = core.save_markdown_template(Some(id), &draft("Taken", "x"), false).unwrap();
    assert!(matches!(taken, SaveTemplateResult::AlreadyExists { .. }));

    let renamed = core.save_markdown_template(Some(id), &draft("Monthly", "# Edited\n"), false);
    assert_eq!(saved_id(renamed.unwrap()), "custom:team/Monthly.md");
    assert!(!folder.join("team").join("weekly.md").exists());

    // Only the capitals change, so it is still the same file.
    let id = "custom:team/Monthly.md";
    core.save_markdown_template(Some(id), &draft("MONTHLY", "# Edited\n"), false).unwrap();
    let customs = custom_templates(&core);
    assert_eq!(customs.len(), 2);
    assert!(customs.iter().any(|t| t.name == "MONTHLY" && t.body == "# Edited\n"));
}

#[test]
fn uses_file_names_that_windows_accepts() {
    let temp = TempDir::new().unwrap();
    let core = AppCore::new(temp.path().to_path_buf()).unwrap();
    for (name, file) in [("../up", "..-up.md"), ("con", "_con.md"), ("...", "Template.md")] {
        let id = saved_id(core.save_markdown_template(None, &draft(name, "x"), false).unwrap());
        assert_eq!(id, format!("custom:{file}"));
        assert!(temp.path().join("templates").join(file).is_file());
    }
    assert!(core.save_markdown_template(None, &draft("  ", "x"), false).is_err());
}

#[test]
fn never_changes_built_in_templates_or_other_files() {
    let temp = TempDir::new().unwrap();
    let core = AppCore::new(temp.path().join("data")).unwrap();
    let outside = temp.path().join("data").join("outside.md");
    fs::write(&outside, "keep").unwrap();
    for id in ["builtin:everyday-notes/meeting-notes.md", "custom:../outside.md"] {
        assert!(core.save_markdown_template(Some(id), &draft("New", "x"), true).is_err());
        assert!(core.delete_markdown_template(id).is_err());
    }
    assert_eq!(fs::read_to_string(&outside).unwrap(), "keep");
}

#[cfg(windows)]
#[test]
fn moves_a_deleted_template_out_of_the_folder() {
    let temp = TempDir::new().unwrap();
    let core = AppCore::new(temp.path().to_path_buf()).unwrap();
    let name = "JazzDocs test template";
    let id = saved_id(core.save_markdown_template(None, &draft(name, "x"), false).unwrap());
    core.delete_markdown_template(&id).unwrap();
    assert!(custom_templates(&core).is_empty());
}
