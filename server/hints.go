package main

import (
	"regexp"
	"strings"
)

const (
	maxHintLanguages = 10
	maxHintKeywords  = 100
	maxKeywordLength = 80
)

// The provider rejects the whole request for a malformed code.
var languageCode = regexp.MustCompile(`^[a-z]{2,3}$`)

// transcriptionHints improve recognition and are always optional: a provider
// that refuses them must never cost the user their dictation.
type transcriptionHints struct {
	Languages []string `json:"languages,omitempty"`
	Keywords  []string `json:"keywords,omitempty"`
	Delay     string   `json:"delay,omitempty"`
}

func (h transcriptionHints) empty() bool {
	return len(h.Languages) == 0 && len(h.Keywords) == 0 && h.Delay == ""
}

// sanitize drops values OpenAI documents as invalid instead of failing.
func (h transcriptionHints) sanitize() transcriptionHints {
	var clean transcriptionHints
	seen := map[string]bool{}
	for _, language := range h.Languages {
		language = strings.ToLower(strings.TrimSpace(language))
		if len(clean.Languages) < maxHintLanguages && languageCode.MatchString(language) && !seen[language] {
			seen[language] = true
			clean.Languages = append(clean.Languages, language)
		}
	}
	for _, keyword := range h.Keywords {
		keyword = strings.TrimSpace(keyword)
		if len(clean.Keywords) < maxHintKeywords && keyword != "" && len(keyword) <= maxKeywordLength &&
			!strings.ContainsAny(keyword, "<>\r\n") {
			clean.Keywords = append(clean.Keywords, keyword)
		}
	}
	switch h.Delay {
	case "minimal", "low", "medium", "high", "xhigh":
		clean.Delay = h.Delay
	}
	return clean
}
