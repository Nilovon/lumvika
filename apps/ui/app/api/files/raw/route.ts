import { resolveRunTarget } from '@/app/api/_services/chat.service'
import { requireWorkspaceConnection } from '@/app/api/_auth/workspace-target'
import { issueWorkspaceTarget } from '@/app/api/_services/work/issue-workspace.service'
import * as engine from '@/lib/engine/client'
import { rawFileHeaders } from '@/lib/files/content-type'
import { withQueryWorkspace } from '@/lib/workspace/query-workspace'

const RANGE_HEADERS = ['Accept-Ranges', 'Content-Range', 'Content-Length'] as const

function pickHeaders(res: Response, names: readonly string[]): Record<string, string> {
    return Object.fromEntries(names.flatMap(name => {
        const value = res.headers.get(name)
        return value === null ? [] : [[name, value]]
    }))
}

async function read(req: Request) {
    try {
        const url = new URL(req.url)
        const path = url.searchParams.get('path')
        const agentId = url.searchParams.get('agentId')
        const issueId = url.searchParams.get('issueId')
        // `shared` is the whole workspace, so it carries no id: the session names the engine.
        const shared = url.searchParams.get('scope') === 'shared'

        if (!path) {
            return Response.json({ error: 'Missing path' }, { status: 400 })
        }

        let conn
        let base
        if (issueId) {
            const target = await issueWorkspaceTarget(issueId, 'read')
            conn = target.conn
            base = engine.issueFilesBase(issueId)
        } else if (agentId) {
            const target = await resolveRunTarget(agentId)
            conn = target.conn
            base = `/agents/${target.engineAgentId}/files`
        } else if (shared) {
            conn = await requireWorkspaceConnection()
            base = '/shared/files'
        } else {
            return Response.json({ error: 'Missing agentId, issueId or scope=shared' }, { status: 400 })
        }

        const res = await engine.fetchRawFile(conn, base, path, req.headers.get('range'))
        if (res.status === 416) {
            return new Response(null, { status: 416, headers: pickHeaders(res, RANGE_HEADERS) })
        }
        if (!res.ok || !res.body) {
            return Response.json({ error: 'File not found' }, { status: res.status === 404 ? 404 : 502 })
        }

        // An engine older than byte ranges answers 200 with the whole file, which is still a valid answer.
        return new Response(res.body, {
            status: res.status === 206 ? 206 : 200,
            headers: {
                ...pickHeaders(res, RANGE_HEADERS),
                // Our own mapping wins over the engine's: it labels a voice recording octet-stream,
                // which no browser will play back, and a `.html` text/html, which must not render here.
                ...rawFileHeaders(path),
                'Cache-Control': 'private, max-age=60',
            },
        })
    } catch (err) {
        console.error('[files/raw] failed', new URL(req.url).search, err)
        return Response.json({ error: err instanceof Error ? err.message : 'Failed to read file' }, { status: 500 })
    }
}

export const GET = withQueryWorkspace(read)
