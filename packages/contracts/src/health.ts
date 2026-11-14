import { z } from 'zod'

// `capabilities` stays optional with an empty default: Boxes self-update on their own schedule, so
// the UI keeps talking to engines that predate any given feature and has to detect them, not assume.
export const healthSchema = z.object({
    status: z.string(),
    activeAgents: z.number(),
    capabilities: z.array(z.string()).default([]),
    // The data-dir migration ladder: where the folder is, and where this build takes it.
    dataVersion: z.number().optional(),
    dataVersionTarget: z.number().optional(),
})
export type Health = z.infer<typeof healthSchema>

export const engineDoctorCheckSchema = z.object({ name: z.string(), ok: z.boolean(), detail: z.string().optional() })
export type EngineDoctorCheck = z.infer<typeof engineDoctorCheckSchema>

// What `GET /doctor` finds on disk, without fixing anything. `agentIds` is the engine's agent index,
// for the hub to hold against the agents it has on record.
export const engineDoctorSchema = z.object({
    ok: z.boolean(),
    dataVersion: z.number(),
    dataVersionTarget: z.number(),
    agentIds: z.array(z.string()),
    checks: z.array(engineDoctorCheckSchema),
})
export type EngineDoctor = z.infer<typeof engineDoctorSchema>

export const ENGINE_CAPABILITY_FILES_STREAM = 'files.stream'

// The steward's own workspace takes the files of a chat message, and its runs can be read back.
export const ENGINE_CAPABILITY_STEWARD_FILES = 'steward.files'

// The box has a window manager and a VNC server, so its screen can be watched and driven.
export const ENGINE_CAPABILITY_DESKTOP = 'desktop'

// A schedule's PATCH takes a new `name` and writes it into the schedule's own file, its slug unchanged.
export const ENGINE_CAPABILITY_SCHEDULE_RENAME = 'schedules.rename'

// `POST /update` takes a prebuilt artifact (`{ artifact: { url, sha256, commit } }`) instead of pulling and building.
export const ENGINE_CAPABILITY_ARTIFACT_UPDATE = 'update.artifact'

// The engine runs OpenCode connections: the hub offers OpenCode only to a box that says so.
export const ENGINE_CAPABILITY_OPENCODE = 'connections.opencode'

// The engine runs custom OpenAI-compatible connections and answers `POST /connections/probe`.
export const ENGINE_CAPABILITY_CUSTOM = 'connections.custom'

// The engine runs the built-in assistant of the plain Chat (`ASSISTANT_AGENT_ID`).
export const ENGINE_CAPABILITY_ASSISTANT = 'assistant'

// `DELETE /agents/assistant/sessions/:sid` erases one conversation of the assistant for good.
export const ENGINE_CAPABILITY_ASSISTANT_SESSION_DELETE = 'assistant.sessions.delete'

// The engine starts issue runs (`POST /agents/:id/issue-runs`) and works the queue of assigned issues:
// a coworker assigned an issue on an engine without it is never woken.
export const ENGINE_CAPABILITY_ISSUE_RUNS = 'issues.runs'

// The engine keeps a folder or a git worktree per issue, reads it back (files, git status, diff,
// delegated tasks) and drafts an issue from a conversation.
export const ENGINE_CAPABILITY_ISSUE_WORKSPACES = 'issues.workspaces'

// What the last `lumvika update` on a box did, as `/health` reports it.
export const engineLastUpdateSchema = z.object({
    status: z.enum(['running', 'error', 'restarting', 'success']),
    commit: z.string().nullable(),
    error: z.string().optional(),
    at: z.string(),
})
export type EngineLastUpdate = z.infer<typeof engineLastUpdateSchema>

export const ENGINE_LAYOUTS = ['release', 'monorepo', 'image'] as const
export type EngineLayout = (typeof ENGINE_LAYOUTS)[number]
