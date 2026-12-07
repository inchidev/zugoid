import { useTitle } from '@vueuse/core'
import { computed, inject, onScopeDispose, provide, shallowReactive, type InjectionKey } from 'vue'
import type { RouteLocationNormalizedLoaded } from 'vue-router'
import { DEFAULT_APP_NAME } from '~~/shared/app-branding'
import { SERVER_NAVIGATION_LABELS, serverNavigationSection } from '~~/shared/server-navigation'

type PageTitle = (route: RouteLocationNormalizedLoaded) => string | undefined
const pageTitlesKey: InjectionKey<Set<PageTitle>> = Symbol('browser-page-titles')

export function useBrowserTabTitle() {
  const route = useRouter().currentRoute
  const session = useSessionStore()
  const unread = useState('zugoid-unread', () => 0)
  const pageTitles = shallowReactive(new Set<PageTitle>())
  provide(pageTitlesKey, pageTitles)

  useTitle(computed(() => {
    const current = route.value
    const serverName = session.health?.appName || DEFAULT_APP_NAME
    const pageTitle = typeof current.meta.browserTitle === 'string' ? current.meta.browserTitle : undefined
    if (current.meta.layout === 'auth') return pageTitle || serverName

    const section = serverNavigationSection(current.path)
    let label = pageTitle || (section ? SERVER_NAVIGATION_LABELS[section] : '')
    for (const getTitle of pageTitles) {
      const title = getTitle(current)
      if (title) {
        label = title
        break
      }
    }
    const title = label ? `${label} · ${serverName}` : serverName
    return session.user && unread.value ? `(${unread.value}) ${title}` : title
  }))
}

/** The owning page supplies its loaded name for the active route only. */
export function useBrowserPageTitle(getTitle: PageTitle) {
  const pageTitles = inject(pageTitlesKey, null)
  pageTitles?.add(getTitle)
  onScopeDispose(() => { pageTitles?.delete(getTitle) })
}
