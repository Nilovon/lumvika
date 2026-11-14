import { parseIssueRef } from '@lumvika/contracts'

// The page of an issue's workspace: its conversation, its files, its changes. Survives a reload.
export function issueWorkspaceHref(ref: string): string {
    const parsed = parseIssueRef(ref)
    return parsed ? `/projects/${parsed.projectKey}/issues/${parsed.number}` : '/projects'
}
