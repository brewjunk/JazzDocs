import type { MarkdownTemplateInfo } from "./ipc";

export interface TemplateCategoryGroup {
  category: string;
  templates: MarkdownTemplateInfo[];
}

export function localDateIso(now: Date = new Date()): string {
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export function fileNameFromPath(path: string): string {
  const normalized = path.replaceAll("\\", "/");
  const idx = normalized.lastIndexOf("/");
  return idx >= 0 ? normalized.slice(idx + 1) : normalized;
}

export function directoryFromPath(path: string | null): string | null {
  if (!path) return null;
  const trimmed = path.trim();
  if (!trimmed) return null;
  const lastSlash = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
  if (lastSlash < 0) return null;
  if (lastSlash === 0) return trimmed.slice(0, 1);
  // Preserve Windows drive root like "C:\"
  if (lastSlash === 2 && trimmed[1] === ":") {
    return trimmed.slice(0, 3);
  }
  return trimmed.slice(0, lastSlash);
}

export function titleFromFilename(pathOrName: string): string {
  const base = fileNameFromPath(pathOrName);
  const stem = base.replace(/\.(md|markdown)$/i, "").trim();
  if (!stem) return "Untitled";

  const letters = stem.replace(/[^A-Za-z]/g, "");
  if (letters.length > 0 && letters === letters.toUpperCase()) {
    return stem;
  }

  const words = stem
    .split(/[-_\s]+/)
    .filter((w) => w.length > 0)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1));
  return words.length > 0 ? words.join(" ") : "Untitled";
}

export function renderTemplatePreview(
  body: string,
  title: string,
  date: string,
): string {
  const resolvedTitle = title.trim() || "Untitled";
  const resolvedDate = date.trim() || localDateIso();
  return body
    .replaceAll("{{title}}", resolvedTitle)
    .replaceAll("{{date}}", resolvedDate);
}

export const CUSTOM_CATEGORY = "Custom";

/** The categories in use, in the order of the list. "Custom" is always one of them. */
export function templateCategories(templates: MarkdownTemplateInfo[]): string[] {
  const categories = new Set(templates.map((t) => t.category));
  categories.add(CUSTOM_CATEGORY);
  return [...categories];
}

export function groupTemplatesByCategory(
  templates: MarkdownTemplateInfo[],
  query: string,
): TemplateCategoryGroup[] {
  const needle = query.trim().toLowerCase();
  const filtered = needle
    ? templates.filter(
        (t) =>
          t.name.toLowerCase().includes(needle) ||
          t.category.toLowerCase().includes(needle) ||
          t.description.toLowerCase().includes(needle) ||
          t.defaultFilename.toLowerCase().includes(needle),
      )
    : templates;

  const groups: TemplateCategoryGroup[] = [];
  const byCategory = new Map<string, MarkdownTemplateInfo[]>();
  for (const tpl of filtered) {
    let bucket = byCategory.get(tpl.category);
    if (!bucket) {
      bucket = [];
      byCategory.set(tpl.category, bucket);
      groups.push({ category: tpl.category, templates: bucket });
    }
    bucket.push(tpl);
  }
  return groups;
}

export function buildDefaultTemplateSavePath(
  activeDocPath: string | null,
  defaultFilename: string,
): string {
  const cleanName = defaultFilename.trim() || "Untitled.md";
  const dir = directoryFromPath(activeDocPath);
  if (!dir) return cleanName;
  const sep = dir.includes("\\") ? "\\" : "/";
  const normalizedDir = dir.endsWith("\\") || dir.endsWith("/") ? dir : `${dir}${sep}`;
  return `${normalizedDir}${cleanName}`;
}
