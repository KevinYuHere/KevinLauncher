import { vi } from 'vitest'

/** Small deterministic hook harness for exercising async renderer lifecycles without a browser. */
const lifecycle = vi.hoisted(() => {
  type Effect = () => void | (() => void)
  interface Slot {
    value?: unknown
    deps?: readonly unknown[]
    cleanup?: void | (() => void)
  }
  function mount() {
    let index = 0
    const slots: Slot[] = []
    let effects: (() => void)[] = []
    return {
      slot: () => (slots[index++] ??= {}),
      defer: (effect: () => void) => effects.push(effect),
      unmount: () => { for (const slot of slots) slot.cleanup?.() },
      render<T>(component: () => T): T {
        index = 0
        effects = []
        current = this
        const tree = component()
        for (const run of effects) run()
        return tree
      }
    }
  }
  let current: ReturnType<typeof mount>
  const effect = (run: Effect, deps?: readonly unknown[]) => {
    const slot = current.slot()
    if (deps && slot.deps?.length === deps.length && deps.every((dep, i) => Object.is(dep, slot.deps?.[i]))) return
    slot.deps = deps
    current.defer(() => {
      slot.cleanup?.()
      slot.cleanup = run()
    })
  }
  return {
    mount,
    effect,
    memo: (fn: () => unknown, deps: readonly unknown[]) => {
      const slot = current.slot()
      if (!slot.deps || deps.length !== slot.deps.length || deps.some((dep, i) => !Object.is(dep, slot.deps![i]))) {
        slot.deps = deps
        slot.value = fn()
      }
      return slot.value
    },
    ref: (value: unknown) => (current.slot().value ??= { current: value }),
    state: (value: unknown) => {
      const slot = current.slot()
      if (!('value' in slot)) slot.value = typeof value === 'function' ? value() : value
      return [slot.value, (next: unknown) => {
        slot.value = typeof next === 'function' ? next(slot.value) : next
      }]
    }
  }
})

vi.mock('react', async (importOriginal) => ({
  ...await importOriginal<typeof import('react')>(),
  useCallback: (fn: unknown, deps: readonly unknown[]) => lifecycle.memo(() => fn, deps),
  useMemo: lifecycle.memo,
  useSyncExternalStore: (_subscribe: unknown, read: () => unknown) => read(),
  useEffect: lifecycle.effect,
  useLayoutEffect: lifecycle.effect,
  useRef: lifecycle.ref,
  useState: lifecycle.state
}))

export { lifecycle }
