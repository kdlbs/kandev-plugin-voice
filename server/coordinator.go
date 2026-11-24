package main

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"log"
	"mime"
	"mime/multipart"
	"net/http"
	"net/textproto"
	"net/url"
	"strings"
	"time"

	"github.com/kdlbs/kandev/pluginsdk"
)

const (
	coordinatorSDPWebhook = "coordinator-sdp"
	coordinatorEndpoint   = "https://api.openai.com/v1/realtime/calls"
	defaultRealtimeModel  = "gpt-realtime-2.1-mini"
	sdpMediaType          = "application/sdp"
	maxSDPBytes           = 64 << 10
)

// Only the SDP exchange crosses the plugin webhook. The browser sends audio
// and session events directly over the resulting WebRTC connection.
func (p *voicePlugin) handleCoordinatorSDP(ctx context.Context, req *pluginsdk.WebhookRequest) *pluginsdk.WebhookResponse {
	if !strings.EqualFold(req.Method, http.MethodPost) {
		return jsonError(http.StatusMethodNotAllowed, "voice signaling accepts POST")
	}
	mediaType, _, err := mime.ParseMediaType(headerValue(req.Headers, "Content-Type"))
	if err != nil || mediaType != sdpMediaType {
		return jsonError(http.StatusUnsupportedMediaType, "expected application/sdp")
	}
	if len(req.Body) > maxSDPBytes {
		return jsonError(http.StatusRequestEntityTooLarge, "SDP offer is too large")
	}
	if !hasSDPVersion(req.Body) {
		return jsonError(http.StatusBadRequest, "invalid SDP offer")
	}

	host := p.Host()
	if host == nil {
		return jsonError(http.StatusServiceUnavailable, "could not read Voice Mode settings")
	}
	config, err := host.GetConfig(ctx)
	if err != nil {
		return jsonError(http.StatusServiceUnavailable, "could not read Voice Mode settings")
	}
	key := modeAPIKey(config, "openai_realtime_api_key")
	if key == "" {
		return coordinatorSignalError(http.StatusServiceUnavailable, "openai_key_missing",
			"Configure the OpenAI Realtime API key in Voice Mode settings.")
	}

	model, modelStatus := realtimeModel(req.Query, config["openai_realtime_model"])
	if modelStatus != http.StatusOK {
		return coordinatorSignalError(modelStatus, "openai_model_invalid",
			"Choose a supported OpenAI Realtime model.")
	}

	body, contentType, err := buildCoordinatorCall(req.Body, model)
	if err != nil {
		return jsonError(http.StatusInternalServerError, "could not prepare voice signaling")
	}
	client := http.Client{Timeout: 20 * time.Second}
	if p.httpClient != nil {
		client.Transport = p.httpClient.Transport
	}
	client.CheckRedirect = func(*http.Request, []*http.Request) error {
		return http.ErrUseLastResponse
	}

	upstream, err := http.NewRequestWithContext(ctx, http.MethodPost, coordinatorEndpoint, body)
	if err != nil {
		return jsonError(http.StatusInternalServerError, "could not prepare voice signaling")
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
	return &pluginsdk.WebhookResponse{
		Status: http.StatusOK,
		Headers: map[string]string{
			"Content-Type":  sdpMediaType,
			"Cache-Control": "no-store",
		},
		Body: answer,
	}
}

func coordinatorUpstreamError(resp *http.Response) *pluginsdk.WebhookResponse {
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

func coordinatorSignalError(status int, code, message string) *pluginsdk.WebhookResponse {
	body, _ := json.Marshal(map[string]string{"code": code, "error": message})
	return &pluginsdk.WebhookResponse{
		Status: int32(status),
		Headers: map[string]string{
			"Content-Type":  "application/json",
			"Cache-Control": "no-store",
		},
		Body: body,
	}
}

func realtimeModel(query string, configured any) (string, int) {
	params, err := url.ParseQuery(query)
	if err != nil || len(params["model"]) > 1 {
		return "", http.StatusBadRequest
	}
	if requested := params.Get("model"); requested != "" {
		if !supportsRealtimeModel(requested) {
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
