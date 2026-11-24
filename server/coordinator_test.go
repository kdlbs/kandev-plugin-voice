package main

import (
	"context"
	"io"
	"mime"
	"mime/multipart"
	"net/http"
	"strings"
	"testing"

	"github.com/kdlbs/kandev/pluginsdk"
	"github.com/stretchr/testify/require"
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

	resp, err := p.HandleWebhook(context.Background(), &pluginsdk.WebhookRequest{
		WebhookKey: "coordinator-sdp", Method: http.MethodPost,
		Headers: map[string]string{"content-type": "application/sdp"},
		Body:    []byte(offer),
	})

	require.NoError(t, err)
	require.EqualValues(t, http.StatusOK, resp.Status)
	require.Equal(t, "application/sdp", resp.Headers["Content-Type"])
	require.Equal(t, answer, string(resp.Body))
}

func TestCoordinatorSDPRejectsInvalidOfferAndConfiguration(t *testing.T) {
	for _, tc := range []struct {
		name, method, contentType, offer, key string
		status                                int
	}{
		{"method", http.MethodGet, "application/sdp", "v=0\n", "key", http.StatusMethodNotAllowed},
		{"content type", http.MethodPost, "application/json", "v=0\n", "key", http.StatusUnsupportedMediaType},
		{"malformed", http.MethodPost, "application/sdp", "{}", "key", http.StatusBadRequest},
		{"oversize", http.MethodPost, "application/sdp", "v=0\n" + strings.Repeat("x", 64<<10), "key", http.StatusRequestEntityTooLarge},
		{"missing key", http.MethodPost, "application/sdp", "v=0\n", "   ", http.StatusServiceUnavailable},
	} {
		t.Run(tc.name, func(t *testing.T) {
			p := &voicePlugin{httpClient: &http.Client{Transport: roundTripFunc(func(*http.Request) (*http.Response, error) {
				t.Fatal("invalid request reached the provider")
				return nil, nil
			})}}
			p.SetHost(newFakeHost(map[string]any{"openai_api_key": tc.key}))
			resp, err := p.HandleWebhook(context.Background(), &pluginsdk.WebhookRequest{
				WebhookKey: "coordinator-sdp", Method: tc.method,
				Headers: map[string]string{"Content-Type": tc.contentType}, Body: []byte(tc.offer),
			})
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
		{"user choice", "model=gpt-realtime-2.1-mini", "gpt-realtime-2.1-mini"},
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
			request := coordinatorOfferRequest()
			request.Query = tc.query
			resp, err := p.HandleWebhook(context.Background(), request)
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
		{"user choice", "model=gpt-unknown", "gpt-realtime-2.1-mini", http.StatusBadRequest},
		{"ambiguous model choice", "model=gpt-realtime-2.1&model=gpt-realtime-2.1-mini", "", http.StatusBadRequest},
		{"malformed query", "model=%0z", "", http.StatusBadRequest},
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
			request := coordinatorOfferRequest()
			request.Query = tc.query
			resp, err := p.HandleWebhook(context.Background(), request)
			require.NoError(t, err)
			require.EqualValues(t, tc.status, resp.Status)
			require.Equal(t, "openai_model_invalid", decodeBody(t, resp)["code"])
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
			resp, err := p.HandleWebhook(context.Background(), coordinatorOfferRequest())
			require.NoError(t, err)
			require.EqualValues(t, http.StatusBadGateway, resp.Status)
			require.Equal(t, tc.code, decodeBody(t, resp)["code"])
			require.NotContains(t, string(resp.Body), "upstream details")
		})
	}
}

func TestCoordinatorSDPClassifiesMissingKey(t *testing.T) {
	p := &voicePlugin{}
	p.SetHost(newFakeHost(map[string]any{"openai_transcription_api_key": "transcription-key"}))
	resp, err := p.HandleWebhook(context.Background(), coordinatorOfferRequest())
	require.NoError(t, err)
	require.EqualValues(t, http.StatusServiceUnavailable, resp.Status)
	require.Equal(t, "openai_key_missing", decodeBody(t, resp)["code"])
}

func TestCoordinatorSDPClassifiesUnknownConnectionFailure(t *testing.T) {
	p := &voicePlugin{httpClient: &http.Client{Transport: roundTripFunc(func(*http.Request) (*http.Response, error) {
		return nil, io.ErrUnexpectedEOF
	})}}
	p.SetHost(newFakeHost(map[string]any{"openai_api_key": "key"}))
	resp, err := p.HandleWebhook(context.Background(), coordinatorOfferRequest())
	require.NoError(t, err)
	require.EqualValues(t, http.StatusBadGateway, resp.Status)
	require.Equal(t, "openai_unavailable", decodeBody(t, resp)["code"])
	require.NotContains(t, string(resp.Body), io.ErrUnexpectedEOF.Error())
}

func coordinatorOfferRequest() *pluginsdk.WebhookRequest {
	return &pluginsdk.WebhookRequest{
		WebhookKey: "coordinator-sdp", Method: http.MethodPost,
		Headers: map[string]string{"Content-Type": "application/sdp"}, Body: []byte("v=0\n"),
	}
}
