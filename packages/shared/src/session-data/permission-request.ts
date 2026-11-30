import type { MessageContent } from '../ai';
import type { RequestPermissionRequest } from '@agentclientprotocol/sdk';
import {
  deriveLocationsFromToolCallContent,
  stripToolCallContentForHistory,
  resolveAcpToolName,
} from '../acp/tool-call-history';
type ToolCallMessageContent = Extract<MessageContent, { type: 'tool_call' }>;

// Bind bounded approval evidence to this request; stored display fields may be older.
const permissionScope = (requestId: string, tool: RequestPermissionRequest['toolCall']) => {
  const toolName = resolveAcpToolName(tool._meta);
  const locations = tool.locations;
  const scope = {
    version: 1,
    requestId,
    ...(toolName && toolName.length <= 200 ? { toolName } : {}),
    ...(typeof tool.title === 'string' && tool.title.length > 0
      ? {
          title: tool.title.slice(0, 512),
          ...(tool.title.length > 512 ? { titleTruncated: true } : {}),
        }
      : {}),
    ...(tool.kind ? { kind: tool.kind } : {}),
    ...(Array.isArray(locations) &&
    locations.length > 0 &&
    locations.length <= 32 &&
    locations.every(
      (location) =>
        typeof location.path === 'string' &&
        location.path.length > 0 &&
        location.path.length <= 32768
    )
      ? { locations: locations.map((location) => ({ path: location.path })) }
      : {}),
  };
  if (toolName !== 'mcp__agentstudio__session_history') return scope;
  const input = tool.rawInput;
  if (!input || typeof input !== 'object' || Array.isArray(input)) return scope;
  const fields = input as Record<string, unknown>;
  if (
    Object.keys(fields).some((key) => !['sessionId', 'limit'].includes(key)) ||
    typeof fields.sessionId !== 'string' ||
    !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(fields.sessionId) ||
    (fields.limit !== undefined &&
      (!Number.isInteger(fields.limit) ||
        (fields.limit as number) < 1 ||
        (fields.limit as number) > 20))
  )
    return scope;
  return {
    ...scope,
    historyRead: {
      sessionId: fields.sessionId,
      ...(fields.limit === undefined ? {} : { limit: fields.limit }),
    },
  };
};
const sanitizeToolCallContentForHistory = (
  content: ToolCallMessageContent['content'] | undefined,
  kind: ToolCallMessageContent['kind'] | undefined
): ToolCallMessageContent['content'] | undefined => {
  if (!content) return undefined;
  const filtered = stripToolCallContentForHistory(kind ?? null, content);
  return filtered.length ? filtered : undefined;
};

export const mergeToolCallWithPermission = (
  toolCall: ToolCallMessageContent,
  requestId: string,
  request: RequestPermissionRequest
): ToolCallMessageContent => {
  const tool = request.toolCall;
  const kind = (toolCall.kind ?? tool.kind ?? undefined) as
    | ToolCallMessageContent['kind']
    | undefined;
  // Permission enrichment must not project or reparse an existing stored list.
  const content =
    toolCall.content ?? sanitizeToolCallContentForHistory(tool.content ?? undefined, kind);
  const locations =
    toolCall.locations ??
    (Array.isArray(tool.locations) && tool.locations.length > 0 ? tool.locations : undefined) ??
    deriveLocationsFromToolCallContent(tool.content);
  const requestMeta = (request as { _meta?: unknown })._meta;
  const permissionMeta =
    typeof requestMeta === 'object' && requestMeta !== null && !Array.isArray(requestMeta)
      ? (requestMeta as Record<string, unknown>)
      : undefined;
  return {
    ...toolCall,
    title: toolCall.title ?? tool.title ?? null,
    toolName: toolCall.toolName ?? resolveAcpToolName(tool._meta),
    kind,
    status: toolCall.status ?? tool.status ?? 'pending',
    content,
    locations,
    permissionRequest: {
      requestId,
      options: request.options,
      _meta: { ...permissionMeta, lodyPermissionScope: permissionScope(requestId, tool) },
      outcome:
        toolCall.permissionRequest?.requestId === requestId
          ? toolCall.permissionRequest.outcome
          : undefined,
    },
  };
};

export const buildToolCallFromPermissionRequest = (
  requestId: string,
  request: RequestPermissionRequest
): ToolCallMessageContent => {
  const kind = request.toolCall.kind ?? undefined;
  const content = sanitizeToolCallContentForHistory(request.toolCall.content ?? undefined, kind);
  const explicitLocations =
    Array.isArray(request.toolCall.locations) && request.toolCall.locations.length > 0
      ? request.toolCall.locations
      : undefined;
  const locations =
    explicitLocations ?? deriveLocationsFromToolCallContent(request.toolCall.content);
  const base: ToolCallMessageContent = {
    type: 'tool_call',
    toolCallId: request.toolCall.toolCallId,
    title: request.toolCall.title ?? null,
    status: request.toolCall.status ?? 'pending',
    kind,
    content,
    locations,
  };
  return mergeToolCallWithPermission(base, requestId, request);
};
