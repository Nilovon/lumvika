import type { IssueRepository } from '@lumvika/contracts'

// What an issue run is told about the repository of its project: the issue gets a worktree of it.
export function issueRepositoryOf(project: { repository: string | null; repository_branch: string | null }): IssueRepository | null {
    const repository = project.repository?.trim()
    return repository ? { repository, baseBranch: project.repository_branch?.trim() || null } : null
}
