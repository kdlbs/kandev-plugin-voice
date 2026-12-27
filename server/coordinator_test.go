package main

import (
	"context"
	"encoding/json"
	"io"
	"mime"
	"mime/multipart"
	"net/http"
	"os"
	"strings"
	"testing"

	"github.com/kdlbs/kandev/pluginsdk"
	"github.com/stretchr/testify/require"
	"gopkg.in/yaml.v3"
)

type roundTripFunc func(*http.Request) (*http.Response, error)

func (f roundTripFunc) RoundTrip(r *http.Request) (*http.Response, error) {
	return f(r)
}

func TestCoordinatorSDPRelaysOfferAndAnswer(t *testing.T) {
	const offer = "v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n"
	const answer = "v=0\r\nm=audio 9000 UDP/TLS/RTP/SAVPF 111\r\n"
	p := &voicePlugin{httpClient: &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
		require.Equal(t, http.MethodPost, r.Method)
		require.Equal(t, "https://api.openai.com/v1/realtime/calls", r.URL.String())
		require.Equal(t, "Bearer openai-test-key", r.Header.Get("Authorization"))
		mediaType, params, err := mime.ParseMediaType(r.Header.Get("Content-Type"))
		require.NoError(t, err)
		require.Equal(t, "multipart/form-data", mediaType)

		form := multipart.NewReader(r.Body, params["boundary"])
		offerPart, err := form.NextPart()
		require.NoError(t, err)
		require.Equal(t, "sdp", offerPart.FormName())
		require.Equal(t, "application/sdp", offerPart.Header.Get("Content-Type"))
		payload, err := io.ReadAll(offerPart)
		require.NoError(t, err)
		require.Equal(t, offer, string(payload))

		sessionPart, err := form.NextPart()
		require.NoError(t, err)
		require.Equal(t, "session", sessionPart.FormName())
		require.Equal(t, "application/json", sessionPart.Header.Get("Content-Type"))
		session, err := io.ReadAll(sessionPart)
		require.NoError(t, err)
		require.JSONEq(t, `{"type":"realtime","model":"gpt-realtime-2.1-mini"}`, string(session))
		_, err = form.NextPart()
		require.ErrorIs(t, err, io.EOF)
		return &http.Response{StatusCode: http.StatusCreated, Body: io.NopCloser(strings.NewReader(answer))}, nil
	})}}
	p.SetHost(newFakeHost(map[string]any{"openai_api_key": " openai-test-key ", "openai_base_url": "https://whisper.example.net/transcribe", "openai_model": "whisper-1"}))

	resp, err := p.HandleAction(context.Background(), coordinatorOfferRequest(offer, ""))
	require.NoError(t, err)
	require.EqualValues(t, http.StatusOK, resp.Status)
	require.Equal(t, "application/sdp", resp.Headers["Content-Type"])
	require.Equal(t, answer, string(resp.Body))
}

func TestCoordinatorSDPRejectsInvalidOfferAndConfiguration(t *testing.T) {
	for _, tc := range []struct {
		name, offer, key string
		status           int
	}{
		{"malformed", "{}", "key", http.StatusBadRequest},
		{"oversize", "v=0\n" + strings.Repeat("x", 64<<10), "key", http.StatusRequestEntityTooLarge},
		{"missing key", "v=0\n", " ", http.StatusServiceUnavailable},
	} {
		t.Run(tc.name, func(t *testing.T) {
			p := &voicePlugin{httpClient: &http.Client{Transport: roundTripFunc(func(*http.Request) (*http.Response, error) {
				t.Fatal("invalid request reached the provider")
				return nil, nil
			})}}
			p.SetHost(newFakeHost(map[string]any{"openai_api_key": tc.key}))
			resp, err := p.HandleAction(context.Background(), coordinatorOfferRequest(tc.offer, ""))
			require.NoError(t, err)
			require.EqualValues(t, tc.status, resp.Status)
		})
	}
}

func TestCoordinatorSDPSelectsModelWithItsOwnCredential(t *testing.T) {
	for _, tc := range []struct {
		name, query, model string
	}{
		{"installation default", "", "gpt-realtime-2.1"},
		{"user choice", "gpt-realtime-2.1-mini", "gpt-realtime-2.1-mini"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			p := &voicePlugin{httpClient: &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
				require.Equal(t, "https://api.openai.com/v1/realtime/calls", r.URL.String())
				require.Equal(t, "Bearer realtime-key", r.Header.Get("Authorization"))
				require.NoError(t, r.ParseMultipartForm(1<<20))
				require.JSONEq(t, `{"type":"realtime","model":"`+tc.model+`"}`, r.FormValue("session"))
				return &http.Response{StatusCode: http.StatusCreated, Body: io.NopCloser(strings.NewReader("v=0\n"))}, nil
			})}}
			p.SetHost(newFakeHost(map[string]any{
				"openai_api_key":               "shared-key",
				"openai_transcription_api_key": "transcription-key",
				"openai_realtime_api_key":      " realtime-key ",
				"openai_base_url":              "https://whisper.example.net/transcribe",
				"openai_realtime_model":        "gpt-realtime-2.1",
			}))
			request := coordinatorOfferRequest("v=0\n", tc.query)
			resp, err := p.HandleAction(context.Background(), request)
			require.NoError(t, err)
			require.EqualValues(t, http.StatusOK, resp.Status)
		})
	}
}

func TestCoordinatorSDPRejectsUnsupportedModelWithoutCallingOpenAI(t *testing.T) {
	for _, tc := range []struct {
		name, query, model string
		status             int
	}{
		{"operator configuration", "", "gpt-unknown", http.StatusServiceUnavailable},
		{"user choice", "gpt-unknown", "gpt-realtime-2.1-mini", http.StatusBadRequest},
	} {
		t.Run(tc.name, func(t *testing.T) {
			p := &voicePlugin{httpClient: &http.Client{Transport: roundTripFunc(func(*http.Request) (*http.Response, error) {
				t.Fatal("unsupported model reached OpenAI")
				return nil, nil
			})}}
			p.SetHost(newFakeHost(map[string]any{
				"openai_realtime_api_key": "realtime-key",
				"openai_realtime_model":   tc.model,
			}))
			request := coordinatorOfferRequest("v=0\n", tc.query)
			resp, err := p.HandleAction(context.Background(), request)
			require.NoError(t, err)
			require.EqualValues(t, tc.status, resp.Status)
			require.Equal(t, "openai_model_invalid", actionCode(t, resp))
		})
	}
}

func TestCoordinatorSDPClassifiesProviderFailureWithoutLeakingDetails(t *testing.T) {
	for _, tc := range []struct {
		status int
		code   string
		detail string
	}{
		{http.StatusBadRequest, "openai_offer_rejected", ""},
		{http.StatusUnauthorized, "openai_key_rejected", ""},
		{http.StatusForbidden, "openai_key_rejected", ""},
		{http.StatusUnprocessableEntity, "openai_offer_rejected", ""},
		{http.StatusTooManyRequests, "openai_rate_limited", "rate_limit_exceeded"},
		{http.StatusInternalServerError, "openai_unavailable", ""},
		{http.StatusTooManyRequests, "openai_quota_exceeded", "insufficient_quota"},
		{http.StatusNotFound, "openai_model_unavailable", "model_not_found"},
	} {
		t.Run(http.StatusText(tc.status), func(t *testing.T) {
			p := &voicePlugin{httpClient: &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
				require.Equal(t, "api.openai.com", r.URL.Host)
				return &http.Response{StatusCode: tc.status, Body: io.NopCloser(strings.NewReader(`{"error":{"message":"upstream details","code":"` + tc.detail + `"}}`))}, nil
			})}}
			p.SetHost(newFakeHost(map[string]any{"openai_api_key": "key"}))
			resp, err := p.HandleAction(context.Background(), coordinatorOfferRequest("v=0\n", ""))
			require.NoError(t, err)
			require.EqualValues(t, http.StatusBadGateway, resp.Status)
			require.Equal(t, tc.code, actionCode(t, resp))
			require.NotContains(t, string(resp.Body), "upstream details")
		})
	}
}

func TestCoordinatorSDPClassifiesMissingKey(t *testing.T) {
	p := &voicePlugin{}
	p.SetHost(newFakeHost(map[string]any{"openai_transcription_api_key": "transcription-key"}))
	resp, err := p.HandleAction(context.Background(), coordinatorOfferRequest("v=0\n", ""))
	require.NoError(t, err)
	require.EqualValues(t, http.StatusServiceUnavailable, resp.Status)
	require.Equal(t, "openai_key_missing", actionCode(t, resp))
}

func TestCoordinatorSDPClassifiesUnknownConnectionFailure(t *testing.T) {
	p := &voicePlugin{httpClient: &http.Client{Transport: roundTripFunc(func(*http.Request) (*http.Response, error) {
		return nil, io.ErrUnexpectedEOF
	})}}
	p.SetHost(newFakeHost(map[string]any{"openai_api_key": "key"}))
	resp, err := p.HandleAction(context.Background(), coordinatorOfferRequest("v=0\n", ""))
	require.NoError(t, err)
	require.EqualValues(t, http.StatusBadGateway, resp.Status)
	require.Equal(t, "openai_unavailable", actionCode(t, resp))
	require.NotContains(t, string(resp.Body), io.ErrUnexpectedEOF.Error())
}

func actionCode(t *testing.T, resp *pluginsdk.PluginActionResponse) string {
	var fields map[string]string
	require.NoError(t, json.Unmarshal(resp.Body, &fields))
	return fields["code"]
}

func coordinatorOfferRequest(sdp, model string) *pluginsdk.PluginActionRequest {
	body, _ := json.Marshal(map[string]string{"sdp": sdp, "model": model})
	return &pluginsdk.PluginActionRequest{ActionKey: "voice.signal", Context: pluginsdk.VerifiedActionContext{ActorID: "actor", WorkspaceID: "workspace", TaskID: "task", SessionID: "session"}, Body: body}
}

func TestRealtimeSignalingRequiresVerifiedAction(t *testing.T) {
	p := &voicePlugin{}
	response, err := p.HandleWebhook(context.Background(), &pluginsdk.WebhookRequest{WebhookKey: "coordinator-sdp"})
	require.NoError(t, err)
	require.EqualValues(t, http.StatusNotFound, response.Status)
}

func TestRealtimeSignalingAccess(t *testing.T) {
	var manifest struct {
		Actions []struct{ Key, Scope, Access string }
	}
	data, err := os.ReadFile("../manifest.yaml")
	require.NoError(t, err)
	require.NoError(t, yaml.Unmarshal(data, &manifest))
	for _, action := range manifest.Actions {
		if action.Key == "voice.signal" {
			require.Equal(t, "admin", action.Access)
			require.Equal(t, "task", action.Scope)
			return
		}
	}
	t.Fatal("missing signaling action")
}

func TestProviderRequiresSuccessfulSettingsTestForActorModelAndKey(t *testing.T) {
	calls := 0
	p := &voicePlugin{httpClient: &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
		calls++
		return &http.Response{StatusCode: 201, Body: io.NopCloser(strings.NewReader("v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n"))}, nil
	})}}
	config := map[string]any{}
	p.SetHost(newFakeHost(config))
	check := func(actor, body, want string) {
		t.Helper()
		result, err := p.HandleAction(context.Background(), &pluginsdk.PluginActionRequest{ActionKey: "voice.provider", Context: pluginsdk.VerifiedActionContext{ActorID: actor, WorkspaceID: "workspace"}, Body: []byte(body)})
		require.NoError(t, err)
		require.JSONEq(t, `{"status":"`+want+`"}`, string(result.Body))
	}
	check("admin", "{}", "missing-key")
	config["openai_api_key"] = "first"
	check("admin", "{}", "untested")
	check("admin", `{"sdp":"v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n"}`, "ready")
	check("admin", "{}", "ready")
	check("other", "{}", "untested")
	check("admin", `{"model":"gpt-realtime-2.1"}`, "untested")
	config["openai_api_key"] = "second"
	check("admin", "{}", "untested")
	require.Equal(t, 1, calls)
}

func TestDraftTranscriptionSignaling(t *testing.T) {
	const sdp = "v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n"
	calls := 0
	p := &voicePlugin{httpClient: &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
		calls++
		payload, err := io.ReadAll(r.Body)
		require.NoError(t, err)
		if calls == 1 {
			require.Equal(t, "https://api.openai.com/v1/realtime/client_secrets", r.URL.String())
			require.Equal(t, "Bearer project-key", r.Header.Get("Authorization"))
			require.JSONEq(t, `{"session":{"type":"transcription","audio":{"input":{"transcription":{"model":"gpt-live-transcribe"},"turn_detection":null}}}}`, string(payload))
			return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(`{"value":"scoped-key"}`))}, nil
		}
		require.Equal(t, coordinatorEndpoint, r.URL.String())
		require.Equal(t, "Bearer scoped-key", r.Header.Get("Authorization"))
		require.Equal(t, sdpMediaType, r.Header.Get("Content-Type"))
		require.Equal(t, sdp, string(payload))
		return &http.Response{StatusCode: 201, Body: io.NopCloser(strings.NewReader(sdp))}, nil
	})}}
	p.SetHost(newFakeHost(map[string]any{"openai_api_key": "project-key"}))
	resp, err := p.HandleAction(context.Background(), coordinatorOfferRequest(sdp, liveDraftModel))
	require.NoError(t, err)
	require.EqualValues(t, 200, resp.Status)
	require.Equal(t, sdp, string(resp.Body))
	require.Equal(t, 2, calls)
}
