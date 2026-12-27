package main

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"
	"github.com/kdlbs/kandev/pluginsdk"
)

const (
	voiceReplyTTL     = 10 * time.Minute
	voicePageSize     = 200
	maxVoiceReadPages = 16
	maxVoiceRequests  = 128
)

type voiceRequest struct {
	scope     pluginsdk.VerifiedActionContext
	prompt    string
	expiresAt time.Time
}

type voiceRequestStore struct {
	mu       sync.Mutex
	requests map[string]voiceRequest
}

func (s *voiceRequestStore) reserve(id string, request voiceRequest) bool {
	s.mu.Lock()
	defer s.mu.Unlock()

	now := time.Now()
	for id, entry := range s.requests {
		if !entry.expiresAt.After(now) {
			delete(s.requests, id)
		}
	}
	if len(s.requests) >= maxVoiceRequests {
		return false
	}
	if s.requests == nil {
		s.requests = make(map[string]voiceRequest)
	}
	s.requests[id] = request
	return true
}

func (s *voiceRequestStore) find(id string, scope pluginsdk.VerifiedActionContext) (voiceRequest, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()

	entry, ok := s.requests[id]
	if !ok || !entry.expiresAt.After(time.Now()) {
		delete(s.requests, id)
		return voiceRequest{}, false
	}
	if entry.scope.ActorID != scope.ActorID || entry.scope.WorkspaceID != scope.WorkspaceID ||
		entry.scope.TaskID != scope.TaskID || entry.scope.SessionID != scope.SessionID {
		return voiceRequest{}, false
	}
	return entry, true
}

func (s *voiceRequestStore) remove(id string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	delete(s.requests, id)
}

func (p *voicePlugin) HandleAction(ctx context.Context, req *pluginsdk.PluginActionRequest) (*pluginsdk.PluginActionResponse, error) {
	scope := req.Context
	if req.ActionKey == "voice.provider" && scope.ActorID != "" && scope.WorkspaceID != "" {
		return p.provider(ctx, scope.ActorID, req.Body), nil
	}
	if scope.ActorID == "" || scope.WorkspaceID == "" || scope.TaskID == "" || scope.SessionID == "" {
		return voiceActionResponse(http.StatusBadRequest, "unavailable"), nil
	}
	switch req.ActionKey {
	case "voice.signal":
		return p.handleCoordinatorSDP(ctx, req.Body), nil
	case "voice.send":
		return p.sendVoiceRequest(ctx, req), nil
	case "voice.reply":
		return p.readVoiceReply(ctx, req), nil
	case "voice.activity":
		return p.readVoiceActivity(ctx, scope), nil
	default:
		return voiceActionResponse(http.StatusNotFound, "unavailable"), nil
	}
}

func (p *voicePlugin) readVoiceActivity(ctx context.Context, scope pluginsdk.VerifiedActionContext) *pluginsdk.PluginActionResponse {
	host := p.Host()
	if host == nil {
		return voiceActionResponse(http.StatusServiceUnavailable, "unavailable")
	}
	state, err := readVoiceSessionState(ctx, host.Sessions(), scope)
	if err != nil {
		return voiceActionResponse(http.StatusServiceUnavailable, "unavailable")
	}
	switch state {
	case "STARTING", "RUNNING":
		state = "working"
	case "WAITING_FOR_INPUT":
		state = "waiting"
	case "CREATED", "COMPLETED", "CANCELLED", "FAILED", "IDLE":
		state = "idle"
	default:
		return voiceActionResponse(http.StatusServiceUnavailable, "unavailable")
	}
	return voiceActionJSON(http.StatusOK, map[string]string{"state": state})
}

func (p *voicePlugin) sendVoiceRequest(ctx context.Context, req *pluginsdk.PluginActionRequest) *pluginsdk.PluginActionResponse {
	var body struct {
		Text string `json:"text"`
	}
	if json.Unmarshal(req.Body, &body) != nil {
		return voiceActionResponse(http.StatusBadRequest, "unavailable")
	}
	text := strings.TrimSpace(body.Text)
	if text == "" || len(text) > 4096 {
		return voiceActionResponse(http.StatusBadRequest, "unavailable")
	}
	host := p.Host()
	if host == nil {
		return voiceActionResponse(http.StatusServiceUnavailable, "unavailable")
	}
	id, err := uuid.NewRandom()
	if err != nil {
		return voiceActionResponse(http.StatusServiceUnavailable, "unavailable")
	}
	requestID := id.String()
	prompt := text + "\n\n[voice request " + requestID + "]"
	request := voiceRequest{scope: req.Context, prompt: prompt, expiresAt: time.Now().Add(voiceReplyTTL)}
	if !p.voiceRequests.reserve(requestID, request) {
		return voiceActionResponse(http.StatusTooManyRequests, "unavailable")
	}
	dispatch, err := host.Messages().Send(ctx, req.Context.TaskID, req.Context.SessionID, prompt)
	if err != nil || dispatch == nil || dispatch.SessionID != req.Context.SessionID {
		p.voiceRequests.remove(requestID)
		return voiceActionResponse(http.StatusServiceUnavailable, "unavailable")
	}
	return voiceActionJSON(http.StatusOK, map[string]string{"status": "submitted", "requestId": requestID})
}

func (p *voicePlugin) readVoiceReply(ctx context.Context, req *pluginsdk.PluginActionRequest) *pluginsdk.PluginActionResponse {
	var body struct {
		RequestID string `json:"requestId"`
	}
	if json.Unmarshal(req.Body, &body) != nil {
		return voiceActionResponse(http.StatusBadRequest, "unavailable")
	}
	entry, ok := p.voiceRequests.find(body.RequestID, req.Context)
	if !ok {
		// Empty requestId is also the read-only launch preflight.
		return voiceActionResponse(http.StatusOK, "no-reply")
	}
	host := p.Host()
	if host == nil {
		return voiceActionResponse(http.StatusServiceUnavailable, "unavailable")
	}
	state, err := readVoiceSessionState(ctx, host.Sessions(), entry.scope)
	if err != nil {
		return voiceActionResponse(http.StatusServiceUnavailable, "unavailable")
	}
	switch state {
	case "WAITING_FOR_INPUT", "IDLE", "COMPLETED":
	case "CREATED", "STARTING", "RUNNING":
		return voiceActionResponse(http.StatusOK, "pending")
	default:
		return voiceActionResponse(http.StatusOK, "no-reply")
	}

	messages, complete, err := readVoiceMessages(ctx, host.Messages(), entry.scope)
	if err != nil {
		return voiceActionResponse(http.StatusServiceUnavailable, "unavailable")
	}
	if !complete {
		return voiceActionResponse(http.StatusOK, "no-reply")
	}
	outcome, turnID, text := correlateVoiceReply(messages, entry)
	if outcome != "completed" {
		return voiceActionResponse(http.StatusOK, outcome)
	}
	return voiceActionJSON(http.StatusOK, map[string]string{
		"status": "completed", "sessionId": entry.scope.SessionID, "turnId": turnID, "text": text,
	})
}

func readVoiceSessionState(ctx context.Context, reader pluginsdk.SessionReader, scope pluginsdk.VerifiedActionContext) (string, error) {
	filter := pluginsdk.SessionFilter{TaskIDs: []string{scope.TaskID}}
	page := pluginsdk.Page{Limit: voicePageSize}
	for range maxVoiceReadPages {
		sessions, info, err := reader.List(ctx, filter, page)
		if err != nil {
			return "", err
		}
		for _, session := range sessions {
			if session.ID == scope.SessionID && session.TaskID == scope.TaskID {
				return session.State, nil
			}
		}
		if info == nil || !info.HasMore || info.NextCursor == "" || info.NextCursor == page.Cursor {
			break
		}
		page.Cursor = info.NextCursor
	}
	return "", nil
}

func readVoiceMessages(ctx context.Context, reader pluginsdk.MessageReader, scope pluginsdk.VerifiedActionContext) ([]pluginsdk.Message, bool, error) {
	filter := pluginsdk.MessageFilter{TaskIDs: []string{scope.TaskID}, SessionIDs: []string{scope.SessionID}}
	page := pluginsdk.Page{Limit: voicePageSize}
	var messages []pluginsdk.Message
	for range maxVoiceReadPages {
		rows, info, err := reader.List(ctx, filter, page)
		if err != nil {
			return nil, false, err
		}
		messages = append(messages, rows...)
		if info == nil || !info.HasMore {
			return messages, true, nil
		}
		if info.NextCursor == "" || info.NextCursor == page.Cursor {
			break
		}
		page.Cursor = info.NextCursor
	}
	return nil, false, nil
}

func correlateVoiceReply(messages []pluginsdk.Message, request voiceRequest) (outcome, turnID, reply string) {
	for _, msg := range messages {
		if msg.SessionID != request.scope.SessionID || msg.TaskID != request.scope.TaskID {
			return "no-reply", "", ""
		}
		if msg.AuthorType == "user" && msg.Content == request.prompt {
			if turnID != "" || msg.TurnID == "" {
				return "no-reply", "", ""
			}
			turnID = msg.TurnID
		}
	}
	if turnID == "" {
		return "pending", "", ""
	}

	for _, msg := range messages {
		if msg.TurnID != turnID {
			continue
		}
		if msg.AuthorType == "user" && msg.Content != request.prompt {
			return "no-reply", "", ""
		}
		if msg.AuthorType == "agent" && (msg.Type == "" || msg.Type == "message") && strings.TrimSpace(msg.Content) != "" {
			reply = msg.Content
		}
	}
	if reply == "" {
		return "pending", "", ""
	}
	if len(reply) > 64<<10 {
		return "no-reply", "", ""
	}
	return "completed", turnID, reply
}

func voiceActionResponse(status int, outcome string) *pluginsdk.PluginActionResponse {
	return voiceActionJSON(status, map[string]string{"status": outcome})
}

func voiceActionJSON(status int, fields map[string]string) *pluginsdk.PluginActionResponse {
	body, _ := json.Marshal(fields)
	return &pluginsdk.PluginActionResponse{
		Status:  status,
		Headers: map[string]string{"Content-Type": "application/json", "Cache-Control": "no-store"},
		Body:    body,
	}
}
