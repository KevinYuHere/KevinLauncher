import { createContext, useContext, useLayoutEffect, useMemo, type ReactElement, type ReactNode } from 'react'
import type { SpecialAreaId, SpecialThemeId } from '@shared/types'
import { SPECIAL_AREAS, resolveAreaTheme, type ThemeAssignments } from '@shared/specialTheme'
import { availableSelection, classicCatalog } from '@shared/classicAppearance'
import { resolveThemeSlot } from '@shared/themeChoice'
import { applySpecialTheme } from '../specialTheme'
import { useThemeLibrary } from './packRuntime'

const SpecialThemeContext = createContext<ThemeAssignments>({})

export function SpecialThemeProvider({ assignments, children }: {
  assignments: ThemeAssignments
  children: ReactNode
}): ReactElement {
  const state = useThemeLibrary()
  const catalog = classicCatalog(state)
  const effective = useMemo(() => {
    if (!catalog || !state) return {}
    return Object.fromEntries(SPECIAL_AREAS.map(({id}) => {
      const slot = id === 'transition' ? 'pageTransition' : 'theme'
      const selected = resolveThemeSlot(state.choice, [id], slot, key => availableSelection(key, state)) ?? resolveAreaTheme(assignments, id)
      return [id, catalog.themes.some(t => t.id === selected) ? selected : 'default']
    }))
  }, [state, assignments, catalog])
  useLayoutEffect(() => {
    applySpecialTheme(effective, catalog?.themes)
    return () => applySpecialTheme({})
  }, [effective, catalog])
  return <SpecialThemeContext.Provider value={effective}>{catalog && <style data-classic-appearance>{catalog.stylesheet}</style>}{children}</SpecialThemeContext.Provider>
}

export function useAreaTheme(area: SpecialAreaId): SpecialThemeId {
  return resolveAreaTheme(useContext(SpecialThemeContext), area)
}
