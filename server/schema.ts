import { isDeepStrictEqual } from 'node:util'
import Schemastery from 'schemastery'

type PathOptions = { filters?: string[]; allowCreate?: boolean }

const declaredDefault = Symbol.for('auto-mas.schema.declared-default')
if (Reflect.get(Schemastery.prototype.default, declaredDefault) !== true) {
  const originalDefault = Schemastery.prototype.default
  Schemastery.prototype.default = function (value) {
    const schema = originalDefault.call(this, value)
    Reflect.set(schema.meta, declaredDefault, true)
    return schema
  }
  Reflect.set(Schemastery.prototype.default, declaredDefault, true)
}

export const Schema = Object.assign(Schemastery, {
  path(options: PathOptions = {}) {
    return Schemastery.string().role('path', options)
  },
})
export type Schema<S = any, T = S> = Schemastery<S, T>

type SchemaId = number | string
type RecordValue = Record<string, unknown>
export type SchemaNode = {
  type: string
  meta?: RecordValue
  dict?: Record<string, SchemaNode>
  list?: SchemaNode[]
  inner?: SchemaNode
  key?: SchemaNode
  value?: unknown
  ref?: SchemaId
  id?: SchemaId
  bits?: Record<string, number>
  className?: string
  preserve?: boolean
}

function plain(value: unknown): value is RecordValue {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

function entries(value: RecordValue) {
  return Object.entries(value).filter(([key]) => key !== '__proto__')
}

function own(value: RecordValue, key: string) {
  return Object.hasOwn(value, key) ? value[key] : undefined
}

export function isSchema(value: unknown): value is Schemastery {
  if (typeof value !== 'function') return false
  const schema = value as unknown as Record<PropertyKey, unknown>
  return schema[Symbol.for('schemastery')] === true && typeof schema.type === 'string' && plain(schema.meta)
}

function encode(value: unknown, parents = new Set<object>()): unknown {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (value instanceof Date) return value.toJSON()
  if (value instanceof RegExp) return { source: value.source, flags: value.flags }
  if (!(Array.isArray(value) || plain(value)) || parents.has(value)) return undefined
  parents.add(value)
  const result = Array.isArray(value)
    ? value.map(item => encode(item, parents) ?? null)
    : Object.fromEntries(entries(value).flatMap(([key, item]) => {
      const encoded = encode(item, parents)
      return encoded === undefined ? [] : [[key, encoded]]
    }))
  parents.delete(value)
  return result
}

function copyInput(value: unknown, copies = new WeakMap<object, unknown>()): unknown {
  if (!(Array.isArray(value) || plain(value))) return value
  if (copies.has(value)) return copies.get(value)
  if (Array.isArray(value)) {
    const result: unknown[] = []
    copies.set(value, result)
    for (const item of value) result.push(copyInput(item, copies))
    return result
  }
  const result: RecordValue = {}
  copies.set(value, result)
  for (const [key, item] of entries(value)) result[key] = copyInput(item, copies)
  return result
}

function secret(meta?: RecordValue) {
  return meta?.role === 'secret' || meta?.role === 'password' || meta?.password === true || meta?.writeOnly === true
}

function privateValue(meta?: RecordValue) {
  return meta?.hidden === true || secret(meta)
}

function lazyTarget(schema: Schemastery): Schemastery {
  if (isSchema(schema.inner)) return schema.inner
  const target: unknown = schema.builder?.()
  if (!isSchema(target)) throw new TypeError('Schemastery lazy builder must return a schema')
  return new Schema({ ...target, meta: { ...schema.meta, ...target.meta } })
}

function hasDeclaredDefault(schema: Schemastery) {
  const value = schema.meta.default
  if (value == null) return false
  if (Reflect.get(schema.meta, declaredDefault) === true) return true
  // Schemastery creates these fallbacks even when the author omits .default().
  if (schema.type === 'array' || schema.type === 'tuple') return !Array.isArray(value) || value.length > 0
  if (schema.type === 'object' || schema.type === 'dict') return !plain(value) || Object.keys(value).length > 0
  return schema.type !== 'bitset' || value !== 0
}

const blankFieldType = 'auto-mas-config-field'
Schema.extend(blankFieldType, (value, schema, options, strict) => {
  const input = typeof value === 'string' && !value.trim() ? undefined : value
  return Schema.resolve(input, schema.inner!, options, strict)
})

function validationSchema(root: Schemastery): Schemastery {
  const copies = new WeakMap<Schemastery, Schemastery>()
  function copy(source: Schemastery): Schemastery {
    const previous = copies.get(source)
    if (previous) return previous

    const meta = { ...source.meta }
    const hasDefault = hasDeclaredDefault(source)
    if (meta.required && hasDefault) meta.required = false
    const target = new Schema({ ...source, meta })
    const acceptsBlankAsMissing = (source.type === 'string' || source.type === 'transform') && (meta.required || hasDefault)
    const result = acceptsBlankAsMissing ? new Schema({ type: blankFieldType, inner: target, meta }) : target
    copies.set(source, result)

    if (source.type === 'lazy') {
      target.inner = {} as Schemastery
      target.builder = () => copy(lazyTarget(source))
    } else if (isSchema(source.inner)) target.inner = copy(source.inner)
    if (source.sKey) target.sKey = copy(source.sKey)
    if (source.list) target.list = source.list.map(copy)
    if (source.dict) target.dict = Object.fromEntries(Object.entries(source.dict).map(([key, child]) => [key, copy(child)]))
    return result
  }
  return copy(root)
}

const validatedSchemas = new WeakMap<Schemastery, Schemastery>()

/** Use the same validator through Cordis without changing the exported component identity used by HMR. */
export function prepareConfigSchema(schema: Schemastery) {
  if (Object.hasOwn(schema, '~standard')) return schema
  Object.defineProperty(schema, '~standard', { configurable: true, value: {
    ...schema['~standard'], validate(value: unknown) {
      try { return { value: parseConfig(schema, value) } }
      catch (error) { return { issues: [{ message: error instanceof Error ? error.message : '插件配置无效' }] } }
    },
  } })
  return schema
}

export function describeSchema(schema: Schemastery): SchemaNode {
  const visible = new WeakMap<Schemastery, number>()
  const protectedNodes = new WeakMap<Schemastery, number>()
  const defaults: SchemaNode[] = []
  let nextId = 0

  function describe(source: Schemastery, inherited = false): SchemaNode {
    const isPrivate = inherited || privateValue(source.meta as RecordValue)
    const seen = isPrivate ? protectedNodes : visible
    const previous = seen.get(source)
    if (previous !== undefined) return { type: 'ref', ref: previous }

    const id = nextId++
    seen.set(source, id)
    const effective = source.type === 'lazy' ? lazyTarget(source) : source
    const meta = encode(effective.meta) as RecordValue
    if (meta.required === true) {
      if (hasDeclaredDefault(effective)) meta.required = false
      else delete meta.default
    }
    const protectsChildren = isPrivate || privateValue(meta)
    const node: SchemaNode = { type: effective.type, id }
    if (protectsChildren) {
      delete meta.default
      delete meta.extra
    }
    if (isPrivate && !privateValue(meta)) meta.hidden = true
    if (Object.keys(meta).length) node.meta = meta
    if (Object.hasOwn(meta, 'default')) defaults.push(node)
    if (effective.inner && isSchema(effective.inner)) node.inner = describe(effective.inner, protectsChildren)
    if (effective.sKey) node.key = describe(effective.sKey, protectsChildren)
    if (effective.list) node.list = effective.list.map(item => describe(item, protectsChildren))
    if (effective.dict) node.dict = Object.fromEntries(Object.entries(effective.dict)
      .filter(([key]) => key !== '__proto__').map(([key, item]) => [key, describe(item, protectsChildren)]))
    if (effective.bits) node.bits = Object.fromEntries(Object.entries(effective.bits).filter(([key]) => key !== '__proto__'))
    if (effective.type === 'is' && effective.constructor) node.className = typeof effective.constructor === 'string' ? effective.constructor : effective.constructor.name
    if (effective.type === 'transform' && effective.preserve !== undefined) node.preserve = effective.preserve
    const value = protectsChildren ? undefined : encode(effective.value)
    if (value !== undefined) node.value = value
    return node
  }

  const root = describe(schema)
  const refs = indexNodes(root)
  for (const node of defaults) {
    const value = expose([node], node.meta!.default, refs)
    if (value === undefined) delete node.meta!.default
    else node.meta!.default = value
  }
  return root
}

type References = Map<SchemaId, SchemaNode>

function indexNodes(root: SchemaNode) {
  const refs: References = new Map()
  const walk = (node?: SchemaNode) => {
    if (!node || node.type === 'ref') return
    if (node.id !== undefined) refs.set(node.id, node)
    walk(node.inner)
    walk(node.key)
    node.list?.forEach(walk)
    Object.values(node.dict ?? {}).forEach(walk)
  }
  walk(root)
  return refs
}

function fits(node: SchemaNode, value: unknown, refs: References, visited = new Set<SchemaNode>()): boolean {
  if (value == null || visited.has(node)) return true
  visited.add(node)
  if (node.type === 'ref' && node.ref !== undefined) {
    const target = refs.get(node.ref)
    return !target || fits(target, value, refs, visited)
  }
  if (node.type === 'const') return !Object.hasOwn(node, 'value') || isDeepStrictEqual(node.value, value)
  if (node.type === 'string' || node.type === 'number' || node.type === 'boolean') return typeof value === node.type
  if (node.type === 'array' || node.type === 'tuple') return Array.isArray(value)
  if (node.type === 'object' || node.type === 'dict') {
    if (!plain(value)) return false
    return Object.entries(node.dict ?? {}).every(([key, child]) => {
      const field = child.type === 'ref' && child.ref !== undefined ? refs.get(child.ref) : child
      return field?.type !== 'const' || fits(field, own(value, key), refs, new Set(visited))
    })
  }
  if (node.type === 'transform' && node.inner) return fits(node.inner, value, refs, visited)
  if (node.type === 'intersect') return node.list?.every(item => fits(item, value, refs, new Set(visited))) ?? true
  if (node.type === 'union') return node.list?.some(item => fits(item, value, refs, new Set(visited))) ?? true
  return true
}

function expand(input: SchemaNode[], value: unknown, refs: References): SchemaNode[] {
  const seen = new Set<SchemaNode>()
  function visit(node?: SchemaNode) {
    if (!node || seen.has(node)) return
    seen.add(node)
    if (node.type === 'ref') visit(node.ref === undefined ? undefined : refs.get(node.ref))
    if (node.type === 'transform') visit(node.inner)
    if (node.type === 'intersect') node.list?.forEach(visit)
    if (node.type === 'union' && node.list) {
      const matching = node.list.filter(branch => fits(branch, value, refs))
      const branches = matching.length ? matching : node.list
      branches.forEach(visit)
    }
  }
  input.forEach(visit)
  return [...seen]
}

function at(nodes: SchemaNode[], key: string | number) {
  return nodes.flatMap(node => {
    let child: SchemaNode | undefined
    if (typeof key === 'number') child = node.type === 'array' ? node.inner : node.type === 'tuple' ? node.list?.[key] : undefined
    else if (node.type === 'dict') child = node.inner
    else if (node.type === 'object' && Object.hasOwn(node.dict ?? {}, key)) child = node.dict?.[key]
    return child ? [child] : []
  })
}

function hidesKeys(node: SchemaNode, refs: References) {
  return node.type === 'dict' && node.key && expand([node.key], undefined, refs).some(key => privateValue(key.meta))
}

function locked(node: SchemaNode, refs: References) {
  return node.meta?.hidden === true || node.meta?.disabled === true || node.meta?.readonly === true || hidesKeys(node, refs)
}

function expose(input: SchemaNode[], value: unknown, refs: References): unknown {
  const nodes = expand(input, value, refs)
  if (nodes.some(node => privateValue(node.meta) || hidesKeys(node, refs))) return undefined
  if (Array.isArray(value)) return value.map((item, key) => expose(at(nodes, key), item, refs) ?? null)
  if (!plain(value)) return encode(value)
  const typed = nodes.some(node => node.type === 'object')
  return Object.fromEntries(entries(value).flatMap(([key, item]) => {
    const rules = at(nodes, key)
    if (typed && !rules.length) return []
    const visible = expose(rules, item, refs)
    return visible === undefined ? [] : [[key, visible]]
  }))
}

export function publicConfig(node: SchemaNode, value: unknown): unknown {
  return expose([node], value, indexNodes(node))
}

function rowSources(before: SchemaNode[], after: SchemaNode[], prior: unknown[], draft: unknown[], refs: References) {
  const oldRows = prior.map((value, index) => {
    const rules = at(before, index)
    return { value, visible: expose(rules, value, refs) }
  })
  if (oldRows.every(row => isDeepStrictEqual(row.visible, row.value))) return prior
  const visibleDraft = draft.map((item, index) => expose(at(after, index), item, refs))
  if (oldRows.length === draft.length && oldRows.every((row, index) => isDeepStrictEqual(row.visible, visibleDraft[index]))) return prior

  const signature = (value: unknown) => JSON.stringify(value, (_, item: unknown) => {
    if (!plain(item)) return item
    return Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]]))
  })
  const positions = new Map<string | undefined, number | null>()
  oldRows.forEach((row, index) => {
    const key = signature(row.visible)
    positions.set(key, positions.has(key) ? null : index)
  })
  const matched = new Set<number>()
  const sources = visibleDraft.map(value => {
    const index = positions.get(signature(value))
    if (typeof index === 'number' && !matched.has(index)) {
      matched.add(index)
      return oldRows[index].value
    }
    return undefined
  })
  if (sources.includes(undefined) && oldRows.some((row, index) => !matched.has(index) && !isDeepStrictEqual(row.visible, row.value))) {
    throw new TypeError('无法对应包含密钥或隐藏值的配置行。请分开保存删除和新增操作。')
  }
  return sources
}

function merge(previousSchemas: SchemaNode[], draftSchemas: SchemaNode[], prior: unknown, draft: unknown, refs: References): unknown {
  const before = expand(previousSchemas, prior, refs)
  let sample = draft ?? prior
  if (plain(draft)) {
    const previous = plain(prior) ? prior : {}
    const candidate = { ...previous, ...draft }
    for (const [key] of entries(draft)) {
      const value = own(previous, key)
      if (expand(at(before, key), value, refs).some(node => locked(node, refs))) {
        if (value === undefined) delete candidate[key]
        else candidate[key] = value
      }
    }
    sample = candidate
  }
  const after = expand(draftSchemas, sample, refs)
  if (after.some(node => locked(node, refs))) return copyInput(prior)
  if (after.some(node => secret(node.meta))) {
    return draft == null || typeof draft === 'string' && !draft.trim() ? copyInput(prior) : copyInput(draft)
  }
  if (typeof draft === 'string' && !draft.trim() && after.some(node =>
    (node.type === 'string' || node.type === 'transform') && node.meta?.default != null)) return undefined

  if (draft === undefined && before.some(node => privateValue(node.meta))) return undefined
  if (Array.isArray(draft)) {
    const previous = Array.isArray(prior) ? prior : []
    const sources = before.some(node => node.type === 'array') ? rowSources(before, after, previous, draft, refs) : previous
    return draft.map((item, key) => merge(at(before, key), at(after, key), sources[key], item, refs))
  }
  const previous = plain(prior) ? prior : {}
  if (plain(draft) || draft === undefined && plain(prior)) {
    const next = plain(draft) ? draft : {}
    const keys = new Set(entries(next).map(([key]) => key))
    for (const [key] of entries(previous)) {
      if (draft === undefined || after.some(node => node.type === 'object' && Object.hasOwn(node.dict ?? {}, key))) keys.add(key)
    }
    const result = Object.fromEntries([...keys].flatMap(key => {
      const value = merge(at(before, key), at(after, key), own(previous, key), own(next, key), refs)
      return value === undefined ? [] : [[key, value]]
    }))
    return draft === undefined && !Object.keys(result).length ? undefined : result
  }
  return copyInput(draft)
}

export function mergeConfig(node: SchemaNode, prior: unknown, draft: unknown): unknown {
  return merge([node], [node], prior, draft, indexNodes(node))
}

export function parseConfig<S, T>(schema: Schemastery<S, T>, value: unknown): T {
  if (!isSchema(schema)) throw new TypeError('Configuration schema must be a Schemastery schema')
  let normalized = validatedSchemas.get(schema)
  if (!normalized) {
    normalized = validationSchema(schema)
    validatedSchemas.set(schema, normalized)
  }
  const validate = normalized['~standard'].validate
  let result: ReturnType<typeof validate>
  try {
    result = validate(copyInput(value))
  } catch (error) {
    if ([...indexNodes(describeSchema(schema)).values()].some(node => privateValue(node.meta))) throw new TypeError('Invalid configuration value')
    throw error
  }
  if (result instanceof Promise) throw new TypeError('Schemastery configuration validation must be synchronous')
  if (!result.issues) return result.value as T

  // Upstream messages can quote the input or the contents of an entire union.
  const graph = indexNodes(describeSchema(schema))
  const nodes = [...graph.values()]
  const protectedSchema = nodes.some(node => privateValue(node.meta))
  const privateKeys = nodes.some(node => hidesKeys(node, graph))
  const messages = result.issues.map(issue => {
    if (/(^|\s)missing required value$/u.test(issue.message)) {
      const path = !privateKeys && issue.path?.map(segment => typeof segment === 'object' ? segment.key : segment).join('.')
      return path ? `${path} 为必填项` : '请填写必填项'
    }
    if (!protectedSchema) return issue.message
    const path = !privateKeys && issue.path?.map(segment => typeof segment === 'object' ? segment.key : segment).join('.')
    return path ? `${path}: invalid configuration value` : 'Invalid configuration value'
  })
  throw new TypeError(messages.join('\n'))
}
