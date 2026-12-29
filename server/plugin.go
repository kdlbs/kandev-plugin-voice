package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"mime"
	"mime/multipart"
	"net/http"
	"net/url"
	"strings"
	"sync"

	"github.com/kdlbs/kandev/pluginsdk"
)

// audioFormField is the multipart field the UI uploads the recording under.
const audioFormField = "audio"

// maxAudioBytes caps what this plugin will read out of the multipart body.
// kandev already enforces the manifest's max_body_bytes before we are called;
// this is the second, plugin-owned bound so a manifest edit cannot make the
// plugin buffer an unbounded recording in memory.
const maxAudioBytes = 16 << 20

// voicePlugin keeps the operator's keys server-side for transcription and
// voice coordinator signaling.
type voicePlugin struct {
	pluginsdk.UnimplementedPlugin

	voiceRequests   voiceRequestStore
	testedProviders sync.Map

	// httpClient is injected in tests. Production uses provider defaults.
	httpClient *http.Client
}

var _ pluginsdk.Plugin = (*voicePlugin)(nil)

// HandleWebhook serves the authenticated webhooks declared in the manifest.
func (p *voicePlugin) HandleWebhook(ctx context.Context, req *pluginsdk.WebhookRequest) (*pluginsdk.WebhookResponse, error) {
	if req.WebhookKey != "transcribe" {
		return jsonError(http.StatusNotFound, "unknown webhook"), nil
	}
	if !strings.EqualFold(req.Method, http.MethodPost) {
		return jsonError(http.StatusMethodNotAllowed, "transcribe accepts POST"), nil
	}

	transcriber, err := p.transcriber(ctx)
	if err != nil {
		log.Printf("voice: reading plugin config: %v", err)
		return jsonError(http.StatusServiceUnavailable, "voice transcription is not configured"), nil
	}
	// An empty capability check never uploads audio or contacts the provider.
	if len(req.Body) == 0 {
		if query, err := url.ParseQuery(req.Query); err == nil && query.Get("probe") == "1" {
			return &pluginsdk.WebhookResponse{
				Status:  http.StatusOK,
				Headers: map[string]string{"Content-Type": "application/json"},
				Body: []byte(fmt.Sprintf(`{"configured":%t,"retiring":%t}`, transcriber.Configured(),
					transcriber.endpoint == defaultEndpoint && transcriber.model == legacyModel)),
			}, nil
		}
	}
	if !transcriber.Configured() {
		return jsonError(http.StatusServiceUnavailable, "voice transcription is not configured"), nil
	}

	audio, mimeType, filename, hints, err := parseAudioUpload(req)
	if err != nil {
		if errors.Is(err, errAudioTooLarge) {
			return jsonError(http.StatusRequestEntityTooLarge, "audio payload too large"), nil
		}
		return jsonError(http.StatusBadRequest, err.Error()), nil
	}

	transcriber.hints = hints
	text, err := transcriber.Transcribe(ctx, audio, mimeType, filename)
	if err != nil {
		return transcribeErrorResponse(err), nil
	}

	// Only the byte count and result length are logged. Audio, transcripts,
	// keys and request headers never reach the log.
	log.Printf("voice: transcribed %d bytes into %d characters", len(audio), len(text))

	result := map[string]string{"text": text}
	if transcriber.endpoint == defaultEndpoint && (transcriber.model == defaultModel || transcriber.model == legacyModel) {
		result["billingModel"] = transcriber.model
	}
	body, err := json.Marshal(result)
	if err != nil {
		return jsonError(http.StatusInternalServerError, "failed to encode transcript"), nil
	}
	return &pluginsdk.WebhookResponse{
		Status:  http.StatusOK,
		Headers: map[string]string{"Content-Type": "application/json"},
		Body:    body,
	}, nil
}

// transcriber builds a Transcriber from the operator's saved settings. kandev
// restarts the plugin when config is saved, but reading on demand also keeps
// a long-lived process honest about a key rotated underneath it.
func (p *voicePlugin) transcriber(ctx context.Context) (*Transcriber, error) {
	host := p.Host()
	if host == nil {
		return nil, errors.New("host not injected")
	}
	config, err := host.GetConfig(ctx)
	if err != nil {
		return nil, fmt.Errorf("get config: %w", err)
	}
	key := modeAPIKey(config, "openai_transcription_api_key")
	endpoint, _ := config["openai_base_url"].(string)
	model, _ := config["openai_model"].(string)
	return NewTranscriber(key, endpoint, model, p.httpClient), nil
}

func modeAPIKey(config map[string]any, field string) string {
	key, _ := config[field].(string)
	if key = strings.TrimSpace(key); key != "" {
		return key
	}
	shared, _ := config["openai_api_key"].(string)
	return strings.TrimSpace(shared)
}

// transcribeErrorResponse maps a relay failure onto a status the UI can act
// on, without echoing the upstream body back to the browser.
func transcribeErrorResponse(err error) *pluginsdk.WebhookResponse {
	if errors.Is(err, ErrNotConfigured) {
		return jsonError(http.StatusServiceUnavailable, "voice transcription is not configured")
	}
	var upstream *UpstreamError
	if errors.As(err, &upstream) {
		log.Printf("voice: transcription upstream returned %d", upstream.StatusCode)
		return jsonError(http.StatusBadGateway, "upstream transcription error")
	}
	log.Printf("voice: transcription failed: %v", err)
	return jsonError(http.StatusInternalServerError, "transcription failed")
}

func jsonError(status int, message string) *pluginsdk.WebhookResponse {
	body, err := json.Marshal(map[string]string{"error": message})
	if err != nil {
		body = []byte(`{"error":"transcription failed"}`)
	}
	return &pluginsdk.WebhookResponse{
		Status:  int32(status),
		Headers: map[string]string{"Content-Type": "application/json"},
		Body:    body,
	}
}

var errAudioTooLarge = errors.New("audio payload too large")

// parseAudioUpload pulls the `audio` part out of the multipart body kandev
// relayed verbatim. kandev hands the plugin the raw bytes plus the original
// headers, so the boundary comes from Content-Type.
func parseAudioUpload(req *pluginsdk.WebhookRequest) (audio []byte, mimeType, filename string, hints transcriptionHints, err error) {
	contentType := headerValue(req.Headers, "Content-Type")
	if contentType == "" {
		return nil, "", "", hints, errors.New("missing Content-Type")
	}
	mediaType, params, err := mime.ParseMediaType(contentType)
	if err != nil || !strings.HasPrefix(mediaType, "multipart/") {
		return nil, "", "", hints, errors.New("expected a multipart/form-data body")
	}
	boundary := params["boundary"]
	if boundary == "" {
		return nil, "", "", hints, errors.New("multipart body has no boundary")
	}
	if len(req.Body) > maxAudioBytes {
		return nil, "", "", hints, errAudioTooLarge
	}

	reader := multipart.NewReader(strings.NewReader(string(req.Body)), boundary)
	for {
		part, err := reader.NextPart()
		if errors.Is(err, io.EOF) {
			break
		}
		if err != nil {
			return nil, "", "", hints, errors.New("malformed multipart body")
		}
		switch part.FormName() {
		case "languages", "keywords":
			value, readErr := io.ReadAll(io.LimitReader(part, 1<<10))
			_ = part.Close()
			if readErr != nil {
				return nil, "", "", hints, errors.New("malformed multipart body")
			}
			if part.FormName() == "languages" {
				hints.Languages = append(hints.Languages, string(value))
			} else {
				hints.Keywords = append(hints.Keywords, string(value))
			}
			continue
		case audioFormField:
		default:
			_ = part.Close()
			continue
		}
		if audio != nil {
			_ = part.Close()
			continue
		}
		// LimitReader is one byte over the cap so a payload that exactly
		// fills it is still distinguishable from one that overflows.
		data, readErr := io.ReadAll(io.LimitReader(part, maxAudioBytes+1))
		_ = part.Close()
		if readErr != nil {
			return nil, "", "", hints, errors.New("cannot read uploaded audio")
		}
		if len(data) > maxAudioBytes {
			return nil, "", "", hints, errAudioTooLarge
		}
		if len(data) == 0 {
			return nil, "", "", hints, errors.New("audio file is empty")
		}
		audio, mimeType, filename = data, part.Header.Get("Content-Type"), part.FileName()
	}
	if audio != nil {
		return audio, mimeType, filename, hints.sanitize(), nil
	}
	return nil, "", "", hints, fmt.Errorf("audio file is required (multipart field %q)", audioFormField)
}

// headerValue looks a header up case-insensitively. kandev canonicalises
// header names before relaying them, but the plugin should not depend on it.
func headerValue(headers map[string]string, name string) string {
	if v, ok := headers[name]; ok {
		return v
	}
	for k, v := range headers {
		if strings.EqualFold(k, name) {
			return v
		}
	}
	return ""
}
