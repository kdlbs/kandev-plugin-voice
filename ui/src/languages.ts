/**
 * Dictation languages offered on the settings page.
 *
 * Deliberately a short, curated list rather than every BCP-47 tag: Web Speech
 * and Whisper support different sets, and a picker with 200 entries makes the
 * common case slower. The value is stored verbatim, so an install that needs
 * a tag missing here is one entry away.
 *
 * `label` is intentionally the language's own endonym: a Portuguese speaker
 * looking for their language scans for "Português", not "Portuguese".
 */
export type LanguageOption = { value: string; label: string };

export const LANGUAGE_OPTIONS: LanguageOption[] = [
  { value: "en-US", label: "English (United States)" },
  { value: "en-GB", label: "English (United Kingdom)" },
  { value: "pt-PT", label: "Português (Portugal)" },
  { value: "pt-BR", label: "Português (Brasil)" },
  { value: "es-ES", label: "Español (España)" },
  { value: "es-419", label: "Español (Latinoamérica)" },
  { value: "fr-FR", label: "Français" },
  { value: "de-DE", label: "Deutsch" },
  { value: "it-IT", label: "Italiano" },
  { value: "nl-NL", label: "Nederlands" },
  { value: "pl-PL", label: "Polski" },
  { value: "ru-RU", label: "Русский" },
  { value: "tr-TR", label: "Türkçe" },
  { value: "ja-JP", label: "日本語" },
  { value: "ko-KR", label: "한국어" },
  { value: "zh-CN", label: "中文（简体）" },
  { value: "hi-IN", label: "हिन्दी" },
  { value: "ar-SA", label: "العربية" },
];

/**
 * Cloud dictation hints take a language without a region, so Portugal and
 * Brazil are one entry there.
 */
export const CLOUD_LANGUAGE_OPTIONS: LanguageOption[] = [
  ...new Map(
    LANGUAGE_OPTIONS.map(({ value, label }) => {
      const code = value.slice(0, 2);
      return [code, { value: code, label: label.replace(/\s*[（(].*$/, "") }];
    }),
  ).values(),
];
