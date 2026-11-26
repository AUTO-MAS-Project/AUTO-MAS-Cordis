import { onScopeDispose, ref, shallowRef, watch } from 'vue'
import { errorMessage, query } from '../api'

export function usePageList<T>(source: () => string | undefined, refresh: () => number, input: () => unknown = () => undefined) {
  const rows = shallowRef<T[]>([])
  const loading = ref(false)
  const error = ref('')
  let pending: AbortController | undefined
  let rerun = false

  async function load() {
    const id = source()
    if (!id) return
    if (pending) {
      rerun = true
      return
    }
    const request = new AbortController()
    pending = request
    loading.value = true
    try {
      const result = await query(id, input(), request.signal)
      if (request.signal.aborted) return
      rows.value = Array.isArray(result) ? result as T[] : []
      error.value = ''
    } catch (cause) {
      if (!request.signal.aborted) error.value = errorMessage(cause)
    } finally {
      if (pending === request) {
        pending = undefined
        loading.value = false
        if (rerun) {
          rerun = false
          void load()
        }
      }
    }
  }

  watch([source, input], () => {
    pending?.abort()
    pending = undefined
    rerun = false
    rows.value = []
    error.value = ''
    loading.value = false
    void load()
  }, { immediate: true })
  watch(refresh, load)
  onScopeDispose(() => {
    pending?.abort()
    pending = undefined
  })

  return { rows, loading, error, load }
}
