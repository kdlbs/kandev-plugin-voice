import { useState } from "react";
import { t } from "./strings";

/** A few exclusive choices shown side by side. */
export function Segmented<T extends string>({
  label,
  describedBy,
  value,
  options,
  onChange,
}: {
  label: string;
  describedBy?: string;
  value: T;
  options: ReadonlyArray<{ value: T; label: string }>;
  onChange: (value: T) => void;
}) {
  return (
    <div className="kv-toolbar-choice" role="group" aria-label={label} aria-describedby={describedBy}>
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          aria-pressed={option.value === value}
          onClick={() => {
            if (option.value !== value) onChange(option.value);
          }}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

function Chips({
  items,
  onRemove,
  children,
}: {
  items: ReadonlyArray<{ value: string; label: string }>;
  onRemove: (value: string) => void;
  children: React.ReactNode;
}) {
  return (
    <div className="kv-chips">
      {items.map((item) => (
        <span key={item.value} className="kv-chip">
          {item.label}
          <button
            type="button"
            aria-label={t("settingsRemove", { item: item.label })}
            onClick={() => onRemove(item.value)}
          >
            ×
          </button>
        </span>
      ))}
      {children}
    </div>
  );
}

export function LanguagesField({
  id,
  selected,
  options,
  onChange,
}: {
  id: string;
  selected: string[];
  options: ReadonlyArray<{ value: string; label: string }>;
  onChange: (next: string[]) => void;
}) {
  return (
    <Chips
      items={selected.map((value) => ({
        value,
        label: options.find((option) => option.value === value)?.label ?? value,
      }))}
      onRemove={(value) => onChange(selected.filter((item) => item !== value))}
    >
      <select
        id={id}
        className="kv-chip-add"
        aria-describedby={`${id}-help`}
        value=""
        onChange={(event) => {
          if (event.currentTarget.value) onChange([...selected, event.currentTarget.value]);
        }}
      >
        <option value="">{t("settingsLanguageAdd")}</option>
        {options
          .filter((option) => !selected.includes(option.value))
          .map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
      </select>
    </Chips>
  );
}

export function WordsField({
  id,
  words,
  onChange,
}: {
  id: string;
  words: string[];
  onChange: (next: string[]) => void;
}) {
  const [text, setText] = useState("");
  const add = () => {
    const added = text.split(",").map((word) => word.trim()).filter((word) => word && !words.includes(word));
    if (added.length) onChange([...words, ...new Set(added)]);
    setText("");
  };
  return (
    <Chips
      items={words.map((word) => ({ value: word, label: word }))}
      onRemove={(word) => onChange(words.filter((item) => item !== word))}
    >
      <input
        id={id}
        className="kv-chip-add"
        aria-describedby={`${id}-help`}
        placeholder={t("settingsVocabularyAdd")}
        maxLength={80}
        value={text}
        onChange={(event) => setText(event.currentTarget.value)}
        onBlur={add}
        onKeyDown={(event) => {
          if (event.key !== "Enter") return;
          event.preventDefault();
          add();
        }}
      />
    </Chips>
  );
}

/** Saves on Enter or when the field loses focus, never halfway through typing. */
export function PhraseField({
  id,
  value,
  placeholder,
  validate,
  onChange,
}: {
  id: string;
  value: string;
  placeholder: string;
  validate: (value: string) => string | undefined;
  onChange: (value: string) => void;
}) {
  const [draft, setDraft] = useState<string>();
  const [error, setError] = useState<string>();
  const save = () => {
    if (draft === undefined) return;
    const next = draft.trim();
    const problem = next ? validate(next) : undefined;
    setError(problem);
    if (problem) return;
    setDraft(undefined);
    if (next !== value) onChange(next);
  };
  return (
    <div className="kv-phrase">
      <input
        id={id}
        className="kv-input"
        aria-describedby={`${id}-help`}
        aria-invalid={!!error}
        aria-errormessage={error ? `${id}-error` : undefined}
        placeholder={placeholder}
        maxLength={80}
        value={draft ?? value}
        onChange={(event) => setDraft(event.currentTarget.value)}
        onBlur={save}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            save();
          }
        }}
      />
      {error && (
        <p id={`${id}-error`} role="alert" className="kv-error">
          {error}
        </p>
      )}
    </div>
  );
}
