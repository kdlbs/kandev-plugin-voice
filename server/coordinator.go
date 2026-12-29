package main

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"io"
	"log"
	"mime"
	"mime/multipart"
	"net/http"
	"net/textproto"
	"strings"
	"time"

	"github.com/kdlbs/kandev/pluginsdk"
)

const (
	coordinatorEndpoint  = "https://api.openai.com/v1/realtime/calls"
	liveDraftModel       = "gpt-live-transcribe"
	defaultRealtimeModel = "gpt-realtime-2.1-mini"
	sdpMediaType         = "application/sdp"
	maxSDPBytes          = 64 << 10
	hintsHeader          = "X-Voice-Hints"
)

// Only the SDP exchange crosses the verified plugin action. The browser sends audio
// and session events directly over the resulting WebRTC connection.
func (p *voicePlugin) handleCoordinatorSDP(ctx context.Context, raw []byte) *pluginsdk.PluginActionResponse {
	var offer struct {
		SDP   string             `json:"sdp"`
		Model string             `json:"model"`
		Hints transcriptionHints `json:"hints"`
	}
	if json.Unmarshal(raw, &offer) != nil {
		return voiceActionResponse(http.StatusBadRequest, "invalid-offer")
	}
	if len(offer.SDP) > maxSDPBytes {
		return voiceActionResponse(http.StatusRequestEntityTooLarge, "SDP offer is too large")
	}
	if !hasSDPVersion([]byte(offer.SDP)) {
		return voiceActionResponse(http.StatusBadRequest, "invalid SDP offer")
	}

	host := p.Host()
	if host == nil {
		return voiceActionResponse(http.StatusServiceUnavailable, "could not read Voice Mode settings")
	}
	config, err := host.GetConfig(ctx)
	if err != nil {
		return voiceActionResponse(http.StatusServiceUnavailable, "could not read Voice Mode settings")
	}
	key := modeAPIKey(config, "openai_realtime_api_key")
	if key == "" {
		return coordinatorSignalError(http.StatusServiceUnavailable, "openai_key_missing",
			"Configure the OpenAI Realtime API key in Voice Mode settings.")
	}

	model, modelStatus := realtimeModel(offer.Model, config["openai_realtime_model"])
	if modelStatus != http.StatusOK {
		return coordinatorSignalError(modelStatus, "openai_model_invalid",
			"Choose a supported OpenAI Realtime model.")
	}

	client := http.Client{Timeout: 20 * time.Second}
	if p.httpClient != nil {
		client.Transport = p.httpClient.Transport
	}
	client.CheckRedirect = func(*http.Request, []*http.Request) error {
		return http.ErrUseLastResponse
	}

	var body io.Reader
	var contentType string
	hintsRejected := false
	if model == liveDraftModel {
		var secret string
		var failure *pluginsdk.PluginActionResponse
		secret, hintsRejected, failure = draftSessionSecret(ctx, &client, key, offer.Hints.sanitize())
		if failure != nil {
			return failure
		}
		key, body, contentType = secret, strings.NewReader(offer.SDP), sdpMediaType
	} else {
		body, contentType, err = buildCoordinatorCall([]byte(offer.SDP), model)
		if err != nil {
			return voiceActionResponse(http.StatusInternalServerError, "could not prepare voice signaling")
		}
	}
	upstream, err := http.NewRequestWithContext(ctx, http.MethodPost, coordinatorEndpoint, body)
	if err != nil {
		return voiceActionResponse(http.StatusInternalServerError, "could not prepare voice signaling")
	}
	upstream.Header.Set("Content-Type", contentType)
	upstream.Header.Set("Accept", sdpMediaType)
	upstream.Header.Set("Authorization", "Bearer "+key)
	resp, err := client.Do(upstream)
	if err != nil {
		return coordinatorSignalError(http.StatusBadGateway, "openai_unavailable",
			"Could not reach OpenAI Realtime.")
	}
	defer func() { _ = resp.Body.Close() }()

	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return coordinatorUpstreamError(resp)
	}
	answer, err := io.ReadAll(io.LimitReader(resp.Body, maxSDPBytes+1))
	if err != nil || len(answer) > maxSDPBytes || !hasSDPVersion(answer) {
		return coordinatorSignalError(http.StatusBadGateway, "openai_unavailable",
			"OpenAI returned an invalid SDP answer.")
	}
	headers := map[string]string{
		"Content-Type":  sdpMediaType,
		"Cache-Control": "no-store",
	}
	if hintsRejected {
		headers[hintsHeader] = "rejected"
	}
	return &pluginsdk.PluginActionResponse{Status: http.StatusOK, Headers: headers, Body: answer}
}

// Transcription-only WebRTC sessions use a scoped client secret. Keep both
// credentials on the server and return only the SDP answer to the browser.
func draftSessionSecret(ctx context.Context, client *http.Client, key string, hints transcriptionHints) (string, bool, *pluginsdk.PluginActionResponse) {
	secret, status, failure := requestDraftSecret(ctx, client, key, hints)
	if status == http.StatusBadRequest && !hints.empty() {
		log.Printf("voice: live transcription hints rejected, retrying without them")
		secret, _, failure = requestDraftSecret(ctx, client, key, transcriptionHints{})
		return secret, failure == nil, failure
	}
	return secret, false, failure
}

func requestDraftSecret(ctx context.Context, client *http.Client, key string, hints transcriptionHints) (string, int, *pluginsdk.PluginActionResponse) {
	transcription := struct {
		Model string `json:"model"`
		transcriptionHints
	}{liveDraftModel, hints}
	session, _ := json.Marshal(map[string]any{"session": map[string]any{
		"type":  "transcription",
		"audio": map[string]any{"input": map[string]any{"transcription": transcription, "turn_detection": nil}},
	}})
	unavailable := coordinatorSignalError(http.StatusBadGateway, "openai_unavailable", "Could not start live transcription.")
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, "https://api.openai.com/v1/realtime/client_secrets", bytes.NewReader(session))
	if err != nil {
		return "", 0, unavailable
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+key)
	resp, err := client.Do(req)
	if err != nil {
		return "", 0, unavailable
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return "", resp.StatusCode, coordinatorUpstreamError(resp)
	}
	var result struct {
		Value string `json:"value"`
	}
	if json.NewDecoder(io.LimitReader(resp.Body, maxSDPBytes)).Decode(&result) != nil || result.Value == "" {
		return "", 0, unavailable
	}
	return result.Value, resp.StatusCode, nil
}

func coordinatorUpstreamError(resp *http.Response) *pluginsdk.PluginActionResponse {
	var details struct {
		Error struct {
			Code  string `json:"code"`
			Param string `json:"param"`
		} `json:"error"`
	}
	// Only fixed error codes leave this function. Provider messages can include
	// sensitive request details.
	_ = json.NewDecoder(io.LimitReader(resp.Body, 8<<10)).Decode(&details)
	code := "openai_unavailable"
	message := "OpenAI could not start the voice conversation."
	switch resp.StatusCode {
	case http.StatusUnauthorized, http.StatusForbidden:
		code, message = "openai_key_rejected", "OpenAI rejected the API key or its permissions."
	case http.StatusTooManyRequests:
		code, message = "openai_rate_limited", "OpenAI Realtime is rate limited. Try again shortly."
		if details.Error.Code == "insufficient_quota" {
			code, message = "openai_quota_exceeded", "The OpenAI project has insufficient API quota."
		}
	case http.StatusBadRequest, http.StatusUnsupportedMediaType, http.StatusUnprocessableEntity:
		code, message = "openai_offer_rejected", "OpenAI rejected the WebRTC SDP or session configuration."
	}
	if details.Error.Code == "model_not_found" ||
		(code == "openai_offer_rejected" && (details.Error.Param == "model" || details.Error.Param == "session.model")) {
		code, message = "openai_model_unavailable", "The OpenAI Realtime model is unavailable for this project."
	}
	log.Printf("voice: signaling upstream returned %d (%s)", resp.StatusCode, code)
	return coordinatorSignalError(http.StatusBadGateway, code, message)
}

func coordinatorSignalError(status int, code, message string) *pluginsdk.PluginActionResponse {
	body, _ := json.Marshal(map[string]string{"code": code, "error": message})
	return &pluginsdk.PluginActionResponse{
		Status: status,
		Headers: map[string]string{
			"Content-Type":  "application/json",
			"Cache-Control": "no-store",
		},
		Body: body,
	}
}

func realtimeModel(requested string, configured any) (string, int) {
	if requested != "" {
		if requested != liveDraftModel && !supportsRealtimeModel(requested) {
			return "", http.StatusBadRequest
		}
		return requested, http.StatusOK
	}
	model, ok := configured.(string)
	if configured != nil && !ok {
		return "", http.StatusServiceUnavailable
	}
	model = strings.TrimSpace(model)
	if model == "" {
		return defaultRealtimeModel, http.StatusOK
	}
	if !supportsRealtimeModel(model) {
		return "", http.StatusServiceUnavailable
	}
	return model, http.StatusOK
}

func supportsRealtimeModel(model string) bool {
	return model == defaultRealtimeModel || model == "gpt-realtime-2.1"
}

func buildCoordinatorCall(offer []byte, model string) (io.Reader, string, error) {
	session, err := json.Marshal(map[string]string{"type": "realtime", "model": model})
	if err != nil {
		return nil, "", err
	}
	var body bytes.Buffer
	writer := multipart.NewWriter(&body)
	for _, field := range []struct {
		name, contentType string
		body              []byte
	}{
		{"sdp", sdpMediaType, offer},
		{"session", "application/json", session},
	} {
		header := textproto.MIMEHeader{}
		header.Set("Content-Disposition", mime.FormatMediaType("form-data", map[string]string{"name": field.name}))
		header.Set("Content-Type", field.contentType)
		part, err := writer.CreatePart(header)
		if err != nil {
			return nil, "", err
		}
		if _, err := part.Write(field.body); err != nil {
			return nil, "", err
		}
	}
	if err := writer.Close(); err != nil {
		return nil, "", err
	}
	return &body, writer.FormDataContentType(), nil
}

func hasSDPVersion(body []byte) bool {
	return bytes.HasPrefix(body, []byte("v=0\r\n")) || bytes.HasPrefix(body, []byte("v=0\n"))
}

// A settings test uses the same signaling endpoint as a call, with no microphone.
// Remember only successful checks for this operator and configuration lifetime.
func (p *voicePlugin) provider(ctx context.Context, actor string, raw []byte) *pluginsdk.PluginActionResponse {
	var request struct {
		Model string
		SDP   string
	}
	if json.Unmarshal(raw, &request) != nil || p.Host() == nil {
		return voiceActionResponse(http.StatusBadRequest, "invalid")
	}
	config, err := p.Host().GetConfig(ctx)
	if err != nil {
		return voiceActionResponse(http.StatusServiceUnavailable, "unavailable")
	}
	model, status := realtimeModel(request.Model, config["openai_realtime_model"])
	if status != http.StatusOK {
		return voiceActionResponse(status, "invalid-model")
	}
	id := [2]string{actor, model}
	key := modeAPIKey(config, "openai_realtime_api_key")
	if key == "" {
		p.testedProviders.Delete(id)
		return voiceActionResponse(http.StatusOK, "missing-key")
	}
	digest := sha256.Sum256([]byte(key))
	if request.SDP == "" {
		if saved, ok := p.testedProviders.Load(id); ok && saved == digest {
			return voiceActionResponse(http.StatusOK, "ready")
		}
		return voiceActionResponse(http.StatusOK, "untested")
	}
	p.testedProviders.Delete(id)
	result := p.handleCoordinatorSDP(ctx, raw)
	if result.Status != http.StatusOK {
		return result
	}
	p.testedProviders.Store(id, digest)
	if result.Headers[hintsHeader] != "" {
		return voiceActionJSON(http.StatusOK, map[string]string{"status": "ready", "hints": "rejected"})
	}
	return voiceActionResponse(http.StatusOK, "ready")
}
