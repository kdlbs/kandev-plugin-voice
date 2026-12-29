package main

import (
	"bytes"
	"context"
	"io"
	"mime/multipart"
	"net/http"
	"strings"
	"testing"

	"github.com/stretchr/testify/require"
)

func hintedUpload(t *testing.T) ([]byte, string) {
	t.Helper()
	buf := &bytes.Buffer{}
	w := multipart.NewWriter(buf)
	for _, field := range [][2]string{
		{"languages", "en"}, {"languages", "PT"}, {"languages", "pt-BR"},
		{"keywords", "QA"}, {"keywords", "PR"}, {"keywords", "<script>"},
	} {
		require.NoError(t, w.WriteField(field[0], field[1]))
	}
	part, err := w.CreateFormFile(audioFormField, "a.webm")
	require.NoError(t, err)
	_, err = part.Write([]byte("audio"))
	require.NoError(t, err)
	require.NoError(t, w.Close())
	return buf.Bytes(), w.FormDataContentType()
}

func TestRecordedHintsUseTheFieldsOfTheSelectedModel(t *testing.T) {
	for model, want := range map[string]map[string][]string{
		"":          {"model": {"gpt-transcribe"}, "languages[]": {"en", "pt"}, "keywords[]": {"QA", "PR"}},
		"whisper-1": {"model": {"whisper-1"}, "prompt": {"QA, PR"}},
	} {
		var got map[string][]string
		p := &voicePlugin{httpClient: &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
			require.Equal(t, defaultEndpoint, r.URL.String())
			require.NoError(t, r.ParseMultipartForm(1<<20))
			got = r.MultipartForm.Value
			return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(`{"text":"ok"}`))}, nil
		})}}
		p.SetHost(newFakeHost(map[string]any{"openai_api_key": "key", "openai_model": model}))
		resp, err := p.HandleWebhook(context.Background(), transcribeRequest(hintedUpload(t)))
		require.NoError(t, err)
		require.Equal(t, want["model"][0], decodeBody(t, resp)["billingModel"])
		want["response_format"] = []string{"json"}
		require.Equal(t, want, got)
	}
}

func TestCustomEndpointNeverReceivesHints(t *testing.T) {
	tr := NewTranscriber("key", "https://speech.example/v1", "", nil)
	tr.hints = transcriptionHints{Languages: []string{"en"}, Keywords: []string{"QA"}}
	require.Empty(t, tr.hintFields())
	require.Equal(t, legacyModel, tr.model)
}

func TestRejectedHintsDoNotLoseTheRecording(t *testing.T) {
	calls := 0
	tr := NewTranscriber("key", "", "", &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
		calls++
		require.NoError(t, r.ParseMultipartForm(1<<20))
		if len(r.MultipartForm.Value["languages[]"]) > 0 {
			return &http.Response{StatusCode: 400, Body: io.NopCloser(strings.NewReader(`{}`))}, nil
		}
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(`{"text":"kept"}`))}, nil
	})})
	tr.hints = transcriptionHints{Languages: []string{"zz"}}
	text, err := tr.Transcribe(context.Background(), []byte("audio"), "", "a.webm")
	require.NoError(t, err)
	require.Equal(t, "kept", text)
	require.Equal(t, 2, calls)
}

func TestLiveHintsFallBackToAPlainSession(t *testing.T) {
	var sessions []string
	client := &http.Client{Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
		body, err := io.ReadAll(r.Body)
		require.NoError(t, err)
		sessions = append(sessions, string(body))
		if len(sessions) == 1 {
			return &http.Response{StatusCode: 400, Body: io.NopCloser(strings.NewReader(`{}`))}, nil
		}
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(`{"value":"secret"}`))}, nil
	})}
	hints := transcriptionHints{Languages: []string{"en", "pt"}, Keywords: []string{"QA"}, Delay: "low"}
	secret, rejected, failure := draftSessionSecret(context.Background(), client, "key", hints)
	require.Nil(t, failure)
	require.True(t, rejected)
	require.Equal(t, "secret", secret)
	require.JSONEq(t, `{"session":{"type":"transcription","audio":{"input":{"transcription":{"model":"gpt-live-transcribe","languages":["en","pt"],"keywords":["QA"],"delay":"low"},"turn_detection":null}}}}`, sessions[0])
	require.JSONEq(t, `{"session":{"type":"transcription","audio":{"input":{"transcription":{"model":"gpt-live-transcribe"},"turn_detection":null}}}}`, sessions[1])
}
