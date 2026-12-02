import { ref } from 'vue'
// Active team members, for the job assignee picker. Comes from the app's
// team list (Settings → Team), so nobody is hardcoded. Cached per company so
// the picker still works with no signal.
export interface TeamMember { userId: string, name: string, email: string, role: 'owner' | 'admin' | 'tech' }

const members = ref<TeamMember[]>([])
let loadedFor = ''

export const memberLabel = (m: Pick<TeamMember, 'name' | 'email'>) => m.name.trim() || m.email.split('@')[0] || 'Team member'

export function useTeam() {
  const supabase = useSupabaseClient()
  const { session } = useSession()
  const key = () => `qm.${session.member?.orgId}.team`

  if (session.member && loadedFor !== session.member.orgId) {
    loadedFor = session.member.orgId
    try { members.value = JSON.parse(localStorage.getItem(key()) || '[]') } catch { members.value = [] }
  }

  async function refresh() {
    const orgId = session.member?.orgId
    if (!orgId) return
    const { data, error } = await supabase.from('members')
      .select('user_id, email, display_name, role')
      .eq('org_id', orgId).eq('active', true).order('created_at')
    if (error || !data) return // offline: keep the cached list
    const rows = data as unknown as Array<{ user_id: string, email: string | null, display_name: string | null, role: TeamMember['role'] }>
    members.value = rows.map((r) => ({ userId: r.user_id, name: r.display_name ?? '', email: r.email ?? '', role: r.role }))
    localStorage.setItem(key(), JSON.stringify(members.value))
  }

  return { members, refresh }
}
