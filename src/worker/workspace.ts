// Which workspace the panel is looking at, and whether its files are on this computer. The
// worker always runs on the desktop machine, so a project on an SSH host, a paired runtime or a
// WSL distribution is never given local commands.
import type { WorkspaceInfo } from '../shared/types.ts'

export interface ActiveWorkspace {
  info: WorkspaceInfo
  /** The project folder, only when it is on this computer. */
  path: string | null
}

type FocusedContext = { workspaceId?: string; displayName: string } | null
type WorkspaceList = { workspaces: { id: string; name: string; project?: string | null; projectId?: string | null; path: string; hostId: string | null }[]; truncated: boolean }

/** The host calls this needs (`workspace:read`), narrowed so tests can stand in for them. */
export interface WorkspaceHost {
  has(method: 'project.list'): boolean
  call(method: 'workspace.readContext' | 'workspace.list' | 'project.list'): Promise<unknown>
}

export interface Directory {
  workspaces: WorkspaceList['workspaces']
  projects: { id: string; name: string }[]
}

/** Read independently so a host without project.list still contributes workspace.project. */
export async function knownWorkspaces(host: WorkspaceHost): Promise<Directory> {
  const [listed, registered] = await Promise.all([
    host.call('workspace.list').catch(() => null) as Promise<WorkspaceList | null>,
    host.has('project.list') ? host.call('project.list').catch(() => null) as Promise<Pick<Directory, 'projects'> | null> : null
  ])
  return {
    workspaces: Array.isArray(listed?.workspaces)
      ? listed.workspaces.filter((item) => item && typeof item.id === 'string' && typeof item.name === 'string' && typeof item.path === 'string')
      : [],
    projects: Array.isArray(registered?.projects)
      ? registered.projects.filter((item) => item && typeof item.id === 'string' && typeof item.name === 'string')
      : []
  }
}

const WSL_PATH =/^(?:\\\\wsl(?:\.localhost|\$)\\|\/\/wsl(?:\.localhost|\$)\/)/i

export async function activeWorkspace(host: WorkspaceHost): Promise<ActiveWorkspace> {
  const none = (note: string): ActiveWorkspace => ({ info: { key: 'none', name: null, location: 'none', note }, path: null })
  let context: FocusedContext
  try {
    context = (await host.call('workspace.readContext')) as FocusedContext
  } catch {
    return none('The focused workspace could not be read, so project actions are unavailable.')
  }
  if (!context || !context.workspaceId) return none('No workspace is focused. Open one to manage its project Skill.')
  const id = context.workspaceId
  let name = typeof context.displayName === 'string' ? context.displayName : null
  const remote = (note: string): ActiveWorkspace => ({ info: { key: id, name, location: 'remote', note }, path: null })
  try {
    const { workspaces } = (await host.call('workspace.list')) as WorkspaceList
    const found = workspaces.find((workspace) => workspace.id === id)
    if (!found) return remote('This workspace is not listed on this computer, so its project is managed from its own terminal.')
    if (typeof found.project === 'string' && found.project.trim()) name = found.project
    if (found.hostId !== null && found.hostId !== 'local') return remote('This workspace is on another host. Commands for its project are not run on this computer.')
    if (WSL_PATH.test(found.path)) return remote('This workspace is in WSL. Commands for its project are not run on Windows.')
    return { info: { key: id, name, location: 'local', note: null }, path: found.path }
  } catch {
    return remote('The workspace list could not be read, so project actions are unavailable.')
  }
}
