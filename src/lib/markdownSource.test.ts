import { Editor } from "@tiptap/core";
import { describe, expect, it } from "vitest";
import { createMarkdownExtensions } from "./markdownExtensions";
import { MarkdownSource } from "./markdownSource";

interface OpenMarkdown {
  editor: Editor;
  save: () => string;
}

function openMarkdown(markdown: string): OpenMarkdown {
  const editor = new Editor({
    extensions: createMarkdownExtensions({ resolveImageSrc: (src) => src }),
  });
  const source = new MarkdownSource(markdown, editor.schema);
  editor.commands.setContent(source.doc);
  return { editor, save: () => source.toMarkdown(editor.state.doc) };
}

/** Opens `markdown`, lets `edit` change it in the inline editor, and returns what is saved. */
function editInline(markdown: string, edit: (editor: Editor) => void): string {
  const { editor, save } = openMarkdown(markdown);
  edit(editor);
  const saved = save();
  editor.destroy();
  return saved;
}

function positionAfter(editor: Editor, needle: string): number {
  let found = -1;
  editor.state.doc.descendants((node, pos) => {
    const index = node.isText ? (node.text ?? "").indexOf(needle) : -1;
    if (found < 0 && index >= 0) found = pos + index + needle.length;
  });
  if (found < 0) throw new Error(`"${needle}" is not shown in the inline editor`);
  return found;
}

function typeAfter(needle: string, text: string) {
  return (editor: Editor) => {
    editor.view.dispatch(editor.state.tr.insertText(text, positionAfter(editor, needle)));
  };
}

/**
 * Types one character into and after every run of text in turn, and checks nothing else
 * changes. A letter directly after a run could touch delimiters such as `__`, which then
 * stop working in any Markdown reader, so punctuation is typed there.
 */
function expectEveryEditToChangeOneCharacter(markdown: string) {
  const { editor, save } = openMarkdown(markdown);
  const original = editor.state.doc;
  const edits: Array<{ position: number; char: string }> = [];
  editor.state.doc.descendants((node, pos) => {
    if (!node.isText) return;
    // An address written as `<https://a.b>` has to become a full link when its text changes.
    if (node.marks.some((mark) => mark.attrs.href === node.text)) return;
    if (node.nodeSize > 1) edits.push({ position: pos + 1, char: "Ω" });
    edits.push({ position: pos + node.nodeSize, char: "·" });
  });
  expect(edits.length).toBeGreaterThan(0);

  for (const { position, char } of edits) {
    editor.commands.setContent(original);
    editor.view.dispatch(editor.state.tr.insertText(char, position));
    const saved = save();
    const line = saved.split("\n").find((l) => l.includes(char));
    expect(saved.replace(char, ""), `after editing "${line}"`).toBe(markdown);
  }
  editor.destroy();
}

describe("Editing a Markdown Document inline", () => {
  it("keeps frontmatter exactly as written", () => {
    const frontmatter = '---\ntitle:   "A: b"\ntags: [x,  y]\n# comment\n---\n';
    expect(editInline(`${frontmatter}# Heading\n`, typeAfter("Heading", "!"))).toBe(
      `${frontmatter}# Heading!\n`,
    );
  });

  it("keeps a leading horizontal rule visible instead of treating it as frontmatter", () => {
    const markdown = "---\n\nHello there\n\n---\n\nBye\n";
    expect(editInline(markdown, typeAfter("Hello", "!"))).toBe(
      "---\n\nHello! there\n\n---\n\nBye\n",
    );
  });

  it("keeps unsupported HTML and comments, next to and inside the edited paragraph", () => {
    expectEveryEditToChangeOneCharacter(
      [
        "<!-- toc -->",
        "",
        "Press <kbd>Ctrl</kbd>+C <!-- why --> now, <b>bold</b> <a href=\"https://a.b\" target=\"_blank\">out</a>.",
        "",
        "<details open>",
        "<summary>More</summary>",
        "",
        "Inside **details**",
        "",
        "</details>",
        "",
        '<p align="center"><img src="logo.png" width="200"></p>',
        "",
        "- item <!-- in list -->",
        "",
        "  <div class=\"x\">",
        "  block",
        "  </div>",
        "",
      ].join("\n"),
    );
  });

  it("keeps the author's own Markdown style everywhere except the edited character", () => {
    expectEveryEditToChangeOneCharacter(
      [
        "Setext Title",
        "============",
        "Tight paragraph wrapped",
        "over two lines with  \nhard and\\\nother breaks.",
        "",
        "",
        "Some (__bold__), (_italic_), ***both***, **bold *nested* bold**, ~~gone~~ and `` a`b ``.",
        "A [ref link][r], [relative](./other.md#x \"T\"), [`code`](https://x.y), <https://e.f>.",
        "",
        "https://g.h/a_b is a bare address.",
        "",
        "* star",
        "* list",
        "    * four spaces",
        "",
        "3) three",
        "4) four",
        "",
        "| Left | Right  |",
        "|:-----|-------:|",
        "| a    | b \\| c |",
        "| x<br>y | `p\\|q` |",
        "",
        "~~~js title=x",
        "const a = 1;",
        "~~~",
        "",
        "> quote",
        "> - with list",
        "",
        "1. [ ] ordered task",
        "",
        "***",
        "![alt *text*](a.png \"t\") tail &copy; &lt;b&gt;",
        "",
        '[r]: https://ref.example "Ref"',
        "",
      ].join("\n"),
    );
  });

  it("changes only the delimiters that stop working next to the edit", () => {
    expect(editInline("Some __bold__, _italic_ and\nmore.\n", typeAfter("Some ", "x"))).toBe(
      "Some x**bold**, _italic_ and\nmore.\n",
    );
  });
});

describe("Restructuring a Markdown Document inline", () => {
  const wrapped = "First line\nwraps _here_.\n\n* a\n* b\n\nLast\n";

  it("keeps the author's wording on both sides of a split paragraph", () => {
    expect(
      editInline(wrapped, (editor) => {
        editor.view.dispatch(editor.state.tr.split(positionAfter(editor, "First line wraps ")));
      }),
    ).toBe("First line\nwraps\n\n_here_.\n\n* a\n* b\n\nLast\n");
  });

  it("removes only what was deleted", () => {
    const deleteBlock = (index: number) => (editor: Editor) => {
      let from = 0;
      for (let i = 0; i < index; i += 1) from += editor.state.doc.child(i).nodeSize;
      const to = from + editor.state.doc.child(index).nodeSize;
      editor.view.dispatch(editor.state.tr.delete(from, to));
    };
    expect(editInline(wrapped, deleteBlock(0))).toBe("* a\n* b\n\nLast\n");
    expect(editInline(wrapped, deleteBlock(1))).toBe("First line\nwraps _here_.\n\nLast\n");
    expect(editInline(wrapped, deleteBlock(2))).toBe("First line\nwraps _here_.\n\n* a\n* b\n");
    // Without the paragraph, the indented code would become part of the list.
    expect(editInline("- a\n\npara\n\n    code\n", deleteBlock(1))).toBe(
      "- a\n\n```\ncode\n```\n",
    );
  });

  it("writes new blocks without touching their neighbours", () => {
    expect(
      editInline(wrapped, (editor) => {
        const end = editor.state.doc.content.size;
        editor.commands.insertContentAt(end, "<h2>New</h2><p>Text</p>");
      }),
    ).toBe(`${wrapped.trimEnd()}\n\n## New\n\nText\n`);
  });

  it("adds list items in the style of the list", () => {
    expect(
      editInline("1) one\n\n2) two\n", (editor) => {
        editor.commands.setTextSelection(positionAfter(editor, "one"));
        editor.commands.splitListItem("listItem");
        editor.commands.insertContent("new");
      }),
    ).toBe("1) one\n\n2) new\n\n3) two\n");
  });

  it("keeps only the frontmatter when everything shown is deleted", () => {
    expect(
      editInline("---\na: 1\n---\n# Title\n\nText\n", (editor) => {
        editor.commands.clearContent();
      }),
    ).toBe("---\na: 1\n---\n");
  });

  it("returns to the exact original when an edit is typed back", () => {
    expect(
      editInline(wrapped, (editor) => {
        typeAfter("wraps ", "x")(editor);
        const at = positionAfter(editor, "wraps x");
        editor.view.dispatch(editor.state.tr.delete(at - 1, at));
      }),
    ).toBe(wrapped);
  });
});

describe("List structure in a Markdown Document", () => {
  it("survives an edit inside nested lists, code blocks and multi-paragraph items", () => {
    expectEveryEditToChangeOneCharacter(
      [
        "1. one",
        "   - nested",
        "     - deeper",
        "2. two",
        "",
        "   second paragraph",
        "",
        "   ```js",
        "   if (x) {",
        "",
        "     y();",
        "   }",
        "   ```",
        "",
        "   after code",
        "10. ten",
        "",
        "- [ ] task",
        "  - [x] nested task",
        "",
        "    more",
        "",
      ].join("\n"),
    );
  });
});

describe("Literal characters in a Markdown Document", () => {
  it("survive an edit next to them", () => {
    expectEveryEditToChangeOneCharacter(
      "a \\* b \\_c\\_ \\<T> &lt;U&gt; Vec\\<T\\> \\`x\\` 1\\. snake_case 2 * 3 \\[x](y) \\\\* C:\\Temp &amp;amp;\n\n\\# not a heading\n\n1986\\. A year\n\n\\- not a list\n",
    );
  });

  const LITERALS = [
    "*not italic*",
    "**not bold**",
    "_a_ __b__",
    "~~x~~ ~y~",
    "`code`",
    "``",
    "List<T> and <div> and </p> and <!-- c -->",
    "[a](b) and ![c](d) and [x]",
    "[label]: value",
    "&lt; &copy; &#35; AT&T",
    "back\\slash \\* C:\\Temp\\_x \\",
    "a | b",
    "# heading",
    "#hashtag",
    "> quote",
    "- item",
    "* item",
    "+ item",
    "1. item",
    "2) item",
    "---",
    "***",
    "===",
    "```js",
    "~~~",
    "[ ] box",
    "wow!",
    "ends with #",
    "https://a.b/c_d_e",
  ];

  function plainText(editor: Editor): string {
    return editor.state.doc.textContent;
  }

  it.each(LITERALS)("typed as %j are still there after reopening", (literal) => {
    const contexts = {
      "X\n": "X",
      "- X\n": "X",
      "# X\n": "X",
      "> X\n": "X",
      "1. a\n   - X\n": "X",
      "| h |\n| --- |\n| X |\n": "X",
      "**bold** X [l](https://x.y)\n": "X",
      "line  \nX\n": "X",
    };
    for (const [markdown, placeholder] of Object.entries(contexts)) {
      const { editor, save } = openMarkdown(markdown);
      const end = positionAfter(editor, placeholder);
      editor.view.dispatch(editor.state.tr.insertText(literal, end - 1, end));
      const shown = plainText(editor);
      const kinds = editor.state.doc.toString().replace(/"(?:[^"\\]|\\.)*"/g, "text");
      const saved = save();
      editor.destroy();

      const reopened = openMarkdown(saved);
      expect(plainText(reopened.editor), saved).toBe(shown);
      if (!literal.startsWith("https:")) {
        expect(
          reopened.editor.state.doc.toString().replace(/"(?:[^"\\]|\\.)*"/g, "text"),
          saved,
        ).toBe(kinds);
      }
      reopened.editor.destroy();
    }
  });

  it("are not escaped when Markdown would not act on them", () => {
    const plain = "snake_case_name 5*3 a[0] C:\\Temp x < y AT&T ~100 wow! #1 (a) - b 1.5";
    expect(editInline("Text \n", typeAfter("Text", ` ${plain}`))).toBe(`Text ${plain} \n`);
  });
});

describe("Formatting made in the inline editor", () => {
  /** Pastes HTML into an empty Markdown Document, then saves and reopens it. */
  function saveNew(html: string): string {
    const { editor, save } = openMarkdown("");
    editor.commands.setContent(html);
    const saved = save();
    const before = editor.getJSON();
    editor.destroy();
    const reopened = openMarkdown(saved);
    const withoutListStyle = (json: unknown) =>
      JSON.stringify(json).replace(/"loose":(?:true|false)/g, '""');
    expect(withoutListStyle(reopened.editor.getJSON()), saved).toBe(withoutListStyle(before));
    reopened.editor.destroy();
    return saved;
  }

  it("is saved as Markdown that reads back the same", () => {
    expect(saveNew("<p><strong>bold <em>it</em> more</strong> <s>x</s></p>")).toBe(
      "**bold *it* more** ~~x~~",
    );
    expect(saveNew('<p><a href="https://a.b"><strong>B</strong> <code>c`d</code></a></p>')).toBe(
      "[**B** ``c`d``](https://a.b)",
    );
    expect(saveNew("<p>a <u>under</u> b</p>")).toBe("a <u>under</u> b");
    expect(saveNew("<p><strong>“Hi.”</strong>there</p>")).toBe("<strong>“Hi.”</strong>there");
    expect(saveNew("<p>Hey!<a href=\"https://a.b\">x</a></p>")).toBe("Hey\\![x](https://a.b)");
    expect(saveNew("<pre><code>a\n```\n\nb\n</code></pre>")).toBe("````\na\n```\n\nb\n\n````");
  });

  it("keeps nested list content attached to its item", () => {
    expect(
      saveNew(
        "<ol><li><p>one</p><ul><li><p>a</p><ol><li><p>deep</p></li></ol></li></ul></li>" +
          "<li><p>two</p><p>more</p><pre><code>x\n\ny</code></pre></li></ol>",
      ),
    ).toBe(
      "1. one\n\n   - a\n     1. deep\n\n2. two\n\n   more\n\n   ```\n   x\n\n   y\n   ```",
    );
  });
});
