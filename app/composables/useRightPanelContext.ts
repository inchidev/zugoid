import { computed, ref, type InjectionKey, type Ref } from 'vue'
import { serverNavigationSection, SERVER_NAVIGATION_LABELS } from '~~/shared/server-navigation'

// The same composer can move between the Desktop footer and the side panel.
export const desktopAgentDockKey: InjectionKey<Ref<HTMLElement | null>> = Symbol('desktop-agent-dock')

export type RightPanelPeek = {
  kind: 'task' | 'mail' | 'inbox' | 'data' | 'factory' | 'page'
  title: string
  subtitle?: string
  path?: string
  summary?: string
  actions?: Array<{ label: string; icon?: string; to?: string; prompt?: string }>
}

const fallbackPeek = ref<RightPanelPeek | null>(null)
const fallbackPrompt = ref('')

/**
 * Shared context bridge between the active Server page and the global Right Side Panel.
 * Any page can register richer peek details; otherwise the current route supplies a clean fallback.
 */
export function useRightPanelContext() {
  const peek = typeof useState === 'function' ? useState<RightPanelPeek | null>('right-panel:peek', () => null) : fallbackPeek
  const pendingPrompt = typeof useState === 'function' ? useState<string>('right-panel:pending-prompt', () => '') : fallbackPrompt
  const route = typeof useRouter === 'function' ? useRouter().currentRoute : ref({ path: '/', fullPath: '/' })

  const currentContext = computed<RightPanelPeek>(() => {
    if (peek.value) return peek.value
    const section = serverNavigationSection(route.value.path)
    const sectionLabel = section ? SERVER_NAVIGATION_LABELS[section] : 'Server'
    const docTitle = import.meta.client && typeof document !== 'undefined'
      ? document.title.replace(/\s*[·—-]\s*Zugoid.*$/u, '').trim()
      : ''
    return {
      kind: 'page',
      title: docTitle || sectionLabel,
      subtitle: sectionLabel,
      path: route.value.fullPath,
    }
  })

  function setPeek(next: RightPanelPeek | null) {
    peek.value = next
  }

  function askAgent(prompt: string) {
    pendingPrompt.value = prompt
    const ui = useUiStore()
    const isMobile = useIsMobile()
    if (isMobile.value) {
      ui.globalRightPanelTab = 'agent'
      ui.mobilePane = 'assistant'
    }
    else {
      ui.openGlobalRightPanel('agent')
    }
  }

  function consumePendingPrompt(): string {
    const value = pendingPrompt.value
    pendingPrompt.value = ''
    return value
  }

  return { peek, currentContext, pendingPrompt, setPeek, askAgent, consumePendingPrompt }
}
