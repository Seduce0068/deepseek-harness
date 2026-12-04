/**
 * Four-segment switch probe: subscribes to public client services only and records
 * retain / fold / release boundaries on the page clock. The bench reads the result
 * through `globalThis.__dshSegmentProbe`.
 */
window.__ModuleLoader__.load({
  id: '@deepseek-ai/dsh-bench-session-switch-probe',
  factory() {
    /** Fixed Session ids of the benchmark lane (`benchmarks/session-switch-browser/history.ts`). */
    const IDS = ['benchmark-switch-a', 'benchmark-switch-b']
    const probe = { current: null }
    const now = () => performance.now()
    return {
      inject: ['sessions', 'uiConversation'],
      apply(ctx) {
        Reflect.set(globalThis, '__dshSegmentProbe', probe)

        // Subscribe at startup, before the first Conversation view exists, so this
        // listener runs before the binding's own retention listener on every change.
        ctx.effect(() => {
          const lastMainView = new Map()
          const stops = IDS.map((id) => {
            const info = ctx.sessions.retainInfo(id)
            return info.subscribe(() => {
              const snapshot = info.getSnapshot()
              const mainView = snapshot.retainedBy.mainView ?? 0
              const conversation = snapshot.retainedFacets?.conversation ?? 0
              const previous = lastMainView.get(id) ?? 0
              lastMainView.set(id, mainView)
              if (mainView > previous && conversation > 0) {
                const current = probe.current
                if (current?.id === id && current.retainAt === 0) current.retainAt = now()
              }
              if (mainView < previous) {
                const current = probe.current
                if (current?.from === id && current.releaseAt === 0) current.releaseAt = now()
              }
            })
          })
          return () => { for (const stop of stops) stop() }
        }, 'bench session-switch probe: retention')

        ctx.effect(() => () => {
          if (probe.current?.stopFold !== undefined) probe.current.stopFold()
          probe.current = null
          Reflect.deleteProperty(globalThis, '__dshSegmentProbe')
        }, 'bench session-switch probe: teardown')

        /**
         * Arm one switch: the target fold subscription must exist before the click.
         * @param id - Session the sidebar click opens.
         * @param from - Session currently holding the main view.
         */
        probe.arm = (id, from) => {
          if (probe.current?.stopFold !== undefined) probe.current.stopFold()
          probe.current = { id, from, retainAt: 0, releaseAt: 0, foldAt: 0, stopFold: undefined }
          try {
            const binding = ctx.uiConversation.binding(id)
            probe.current.stopFold = binding.snapshot.subscribe(() => {
              const current = probe.current
              if (current?.id !== id || current.foldAt !== 0 || current.retainAt === 0) return
              current.foldAt = now()
            })
          } catch (error) {
            // The binding is created when the retain lands; the fold marker stays 0.
            console.warn('bench session-switch probe: fold binding unavailable', error)
          }
        }

        /** @returns the armed switch sample, or null before the first arm. */
        probe.sample = () => {
          const current = probe.current
          if (current === null) return null
          return { id: current.id, from: current.from, retainAt: current.retainAt, releaseAt: current.releaseAt, foldAt: current.foldAt }
        }
      },
    }
  },
})
