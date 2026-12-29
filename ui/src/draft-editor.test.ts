import { expect, it, vi } from "vitest";
import { editDraft, insertSpoken } from "./draft-editor";

function draft() {
  const past: string[] = [];
  let text = "";
  const set = (next: string) => { past.push(text); text = next; };
  return {
    get text() { return text; },
    insertText: (added: string) => (set(text && !text.endsWith("\n") ? `${text} ${added}` : text + added), { status: "inserted" as const }),
    insertLineBreak: () => (set(`${text}\n`), { status: "inserted" as const }),
    clear: () => (text ? (set(""), { status: "cleared" as const }) : { status: "nothing" as const }),
    undo: vi.fn(() => {
      if (!past.length) return { status: "nothing" as const };
      text = past.pop()!;
      return { status: "undone" as const };
    }),
    focus: vi.fn(),
    submit: vi.fn(),
  };
}

it("undoes one spoken phrase at a time, however many pieces it arrived in", () => {
  const composer = draft();
  insertSpoken(composer, "Fix the header");
  insertSpoken(composer, "and");
  insertSpoken(composer, "the", true);
  insertSpoken(composer, "footer", true);
  editDraft(composer, "newline");
  expect(composer.text).toBe("Fix the header and the footer\n");
  editDraft(composer, "undo");
  editDraft(composer, "undo");
  expect(composer.text).toBe("Fix the header");
  editDraft(composer, "clear");
  expect(composer.text).toBe("");
  editDraft(composer, "undo");
  expect(composer.text).toBe("Fix the header");
});

it("stops undoing when the user has typed since", () => {
  const composer = draft();
  insertSpoken(composer, "one");
  insertSpoken(composer, "two", true);
  composer.undo.mockReturnValue({ status: "nothing" as never });
  expect(editDraft(composer, "undo")).toBe(true);
  expect(composer.undo).toHaveBeenCalledOnce();
  expect(composer.text).toBe("one two");
});
