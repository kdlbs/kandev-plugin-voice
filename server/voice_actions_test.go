package main

import (
	"context"
	"encoding/json"
	"net/http"
	"testing"

	"github.com/kdlbs/kandev/pluginsdk"
	"github.com/stretchr/testify/require"
)

type voiceFixtureHost struct {
	*fakeHost
	*voiceFixtureData
}

func (h *voiceFixtureHost) Messages() pluginsdk.MessageReader { return h.voiceFixtureData }
func (h *voiceFixtureHost) Sessions() pluginsdk.SessionReader {
	return voiceFixtureSessions{h.voiceFixtureData, nil}
}

type voiceFixtureData struct {
	state  string
	prompt string
	rows   []pluginsdk.Message
}

func (d *voiceFixtureData) Send(_ context.Context, task, session, text string) (*pluginsdk.MessageDispatch, error) {
	if task != "task" || session != "session" {
		panic("unexpected target")
	}
	d.prompt = text
	return &pluginsdk.MessageDispatch{SessionID: session, Status: "sent"}, nil
}
func (d *voiceFixtureData) List(_ context.Context, f pluginsdk.MessageFilter, _ pluginsdk.Page) ([]pluginsdk.Message, *pluginsdk.PageInfo, error) {
	if len(f.TaskIDs) != 1 || f.TaskIDs[0] != "task" || len(f.SessionIDs) != 1 || f.SessionIDs[0] != "session" {
		panic("unscoped read")
	}
	return d.rows, &pluginsdk.PageInfo{}, nil
}

type voiceFixtureSessions struct {
	data *voiceFixtureData
	pluginsdk.SessionReader
}

func (d voiceFixtureSessions) List(_ context.Context, f pluginsdk.SessionFilter, _ pluginsdk.Page) ([]pluginsdk.Session, *pluginsdk.PageInfo, error) {
	if len(f.TaskIDs) != 1 || f.TaskIDs[0] != "task" {
		panic("unscoped session lookup")
	}
	return []pluginsdk.Session{{TaskID: "task", ID: "session", State: d.data.state}}, &pluginsdk.PageInfo{}, nil
}
func TestStockVoiceRoutesOnlyTheVerifiedPromptAndReply(t *testing.T) {
	data := &voiceFixtureData{state: "RUNNING"}
	p := &voicePlugin{}
	p.SetHost(&voiceFixtureHost{newFakeHost(nil), data})
	scope := pluginsdk.VerifiedActionContext{WorkspaceID: "workspace", TaskID: "task", SessionID: "session", ActorID: "admin"}
	invoke := func(scope pluginsdk.VerifiedActionContext, key string, body map[string]string) (int, map[string]string) {
		t.Helper()
		raw, err := json.Marshal(body)
		require.NoError(t, err)
		resp, err := p.HandleAction(context.Background(), &pluginsdk.PluginActionRequest{ActionKey: key, Context: scope, Body: raw})
		require.NoError(t, err)
		require.NotNil(t, resp)
		var result map[string]string
		require.NoError(t, json.Unmarshal(resp.Body, &result))
		return resp.Status, result
	}
	invalid := scope
	invalid.SessionID = ""
	status, _ := invoke(invalid, "voice.send", map[string]string{"text": "test", "sessionId": "session"})
	require.Equal(t, http.StatusBadRequest, status)
	require.Empty(t, data.prompt)
	status, activity := invoke(scope, "voice.activity", map[string]string{})
	require.Equal(t, http.StatusOK, status)
	require.Equal(t, "working", activity["state"])
	status, receipt := invoke(scope, "voice.send", map[string]string{"text": "Check the task", "sessionId": "other-session"})
	require.Equal(t, http.StatusOK, status)
	require.Equal(t, "submitted", receipt["status"])
	require.Regexp(t, `^[0-9a-f-]{36}$`, receipt["requestId"])
	require.Equal(t, "Check the task\n\n[voice request "+receipt["requestId"]+"]", data.prompt)
	poll := map[string]string{"requestId": receipt["requestId"]}
	data.rows = []pluginsdk.Message{
		{ID: "u", TaskID: "task", SessionID: "session", TurnID: "turn", AuthorType: "user", Content: data.prompt},
		{ID: "a1", TaskID: "task", SessionID: "session", TurnID: "turn", AuthorType: "agent", Type: "message", Content: "I'll check."},
		{ID: "a2", TaskID: "task", SessionID: "session", TurnID: "turn", AuthorType: "agent", Type: "message", Content: "Two files changed."},
		{ID: "a3", TaskID: "task", SessionID: "session", TurnID: "another-turn", AuthorType: "agent", Type: "message", Content: "Unrelated."},
	}
	_, running := invoke(scope, "voice.reply", poll)
	require.Equal(t, "pending", running["status"])
	data.state = "WAITING_FOR_INPUT"
	_, activity = invoke(scope, "voice.activity", map[string]string{})
	require.Equal(t, "waiting", activity["state"])
	other := scope
	other.ActorID = "another-admin"
	_, denied := invoke(other, "voice.reply", poll)
	require.Equal(t, "no-reply", denied["status"])
	_, reply := invoke(scope, "voice.reply", poll)
	require.Equal(t, map[string]string{"status": "completed", "sessionId": "session", "turnId": "turn", "text": "Two files changed."}, reply)

	_, receipt = invoke(scope, "voice.send", map[string]string{"text": "Check again"})
	data.rows[0].Content = data.prompt
	data.rows = append(data.rows, pluginsdk.Message{ID: "u2", TaskID: "task", SessionID: "session", TurnID: "turn", AuthorType: "user", Content: "Unrelated message merged into turn."})
	_, ambiguous := invoke(scope, "voice.reply", map[string]string{"requestId": receipt["requestId"]})
	require.Equal(t, map[string]string{"status": "no-reply"}, ambiguous)
}
